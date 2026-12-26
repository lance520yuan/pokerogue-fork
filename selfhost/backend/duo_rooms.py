"""Account team presets and two-seat rooms. Each mutation is one SQLite transaction."""

from __future__ import annotations

import json
import re
import secrets
import sqlite3
import time
from typing import Any

import duel_battle
import duo_battle

CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 6
TTL = 24 * 60 * 60
LISTING_TTL = 15 * 60
HEARTBEAT_INTERVAL = 60
TEAM_OPERATIONS = {"teams", "save-team", "delete-team"}
OPERATIONS = {"state", "create", "lobbies", "join", "ready", "equip", "action", "leave"} | TEAM_OPERATIONS
RESULTS = {"won", "lost", "draw"}
LEGACY_HELD_ITEMS = {
    "band": "kings_rock",
    "vest": "focus_band",
    "claw": "quick_claw",
    "orb": "shell_bell",
    "helmet": "leftovers",
    "berry": "sitrus",
}


class RoomError(Exception):
    def __init__(self, error: str, status: int = 409):
        super().__init__(error)
        self.status = status


def initialize(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS duo_rooms (
            code TEXT PRIMARY KEY,
            host INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
            guest INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL,
            payload TEXT NOT NULL,
            CHECK (host IS NOT NULL OR guest IS NOT NULL),
            CHECK (host IS NULL OR guest IS NULL OR host != guest)
        );
        CREATE INDEX IF NOT EXISTS duo_host ON duo_rooms(host);
        CREATE INDEX IF NOT EXISTS duo_guest ON duo_rooms(guest);
        CREATE INDEX IF NOT EXISTS duo_expiry ON duo_rooms(expires_at);
        CREATE TABLE IF NOT EXISTS duel_listings (
            code TEXT PRIMARY KEY REFERENCES duo_rooms(code) ON DELETE CASCADE,
            last_seen INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS team_presets (
            account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 7),
            name TEXT NOT NULL,
            team TEXT NOT NULL,
            duel TEXT,
            PRIMARY KEY (account_id, slot)
        );
        """
    )
    # Keep the solo starter list intact on upgrade. Serialize the check and ALTER
    # in case more than one server starts against the same database.
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        if not any(row[1] == "duel" for row in conn.execute("PRAGMA table_info(team_presets)")):
            conn.execute("ALTER TABLE team_presets ADD COLUMN duel TEXT")


def _unlocked(system: dict, species: int) -> bool:
    # A confirmed partner is usable before its dex entry is persisted by the next save.
    if species in (system.get("dreamPartnerId"), system.get("secondDreamPartnerId")):
        return True
    dex = system.get("dexData")
    key = str(species)
    if not isinstance(dex, dict) or key not in dex:
        return species in duel_battle.DEFAULT_STARTERS
    entry = dex[key]
    if not isinstance(entry, dict):
        return False
    # The client serializes large BigInt flags as decimal strings.
    attr = entry.get("caughtAttr")
    if isinstance(attr, str):
        return attr.isascii() and attr.isdecimal() and bool(attr.strip("0"))
    return type(attr) is int and attr > 0


def _check_team(conn: sqlite3.Connection, account_id: int, payload: dict, *, include_trainer: bool = False) -> dict:
    team = payload.get("team")
    options = {}
    try:
        duel_battle.validate_team(team)
        if "forms" in payload:
            duel_battle.validate_forms(team, payload["forms"])
            options["forms"] = payload["forms"]
        if "moves" in payload:
            if "forms" not in options:
                raise RoomError("invalid_team", 400)
            duel_battle.validate_moves(options["forms"], payload["moves"])
            options["moves"] = payload["moves"]
    except ValueError as exc:
        raise RoomError("invalid_team", 400) from exc
    row = conn.execute("SELECT data FROM system_saves WHERE account_id = ?", (account_id,)).fetchone()
    system = json.loads(row["data"]) if row else {}
    if not all(_unlocked(system, species) for species in team):
        raise RoomError("locked_starter", 403)
    if include_trainer:
        # A local trainer change can be newer than the last cloud save. Only accept
        # PlayerGender.MALE / FEMALE, never a client-supplied name or sprite key.
        for gender in (payload.get("gender"), system.get("gender")):
            if type(gender) is int and gender in (1, 2):
                options["gender"] = gender
                break
    return options


def _presets(conn: sqlite3.Connection, account_id: int, operation: str, payload: dict) -> dict:
    # Slot 0 holds the last solo lineup. Manual presets use slots 1 through 7.
    if operation != "teams":
        slot = payload.get("slot")
        if type(slot) is not int or not 0 <= slot <= 7:
            raise RoomError("invalid_slot", 400)
        if operation == "delete-team":
            conn.execute("DELETE FROM team_presets WHERE account_id = ? AND slot = ?", (account_id, slot))
        else:
            raw_name = payload.get("name")
            name = raw_name.strip() if isinstance(raw_name, str) else ""
            if not 1 <= len(name) <= 20 or not name.isprintable():
                raise RoomError("invalid_name", 400)
            options = _check_team(conn, account_id, payload)
            conn.execute(
                """INSERT INTO team_presets (account_id, slot, name, team, duel) VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(account_id, slot) DO UPDATE SET name = excluded.name,
                       team = excluded.team, duel = excluded.duel""",
                (account_id, slot, name, json.dumps(payload["team"]), json.dumps(options) if options else None),
            )
    rows = conn.execute(
        "SELECT slot, name, team, duel FROM team_presets WHERE account_id = ? ORDER BY slot", (account_id,)
    )
    teams = []
    for row in rows:
        preset = {"slot": row["slot"], "name": row["name"], "team": json.loads(row["team"])}
        if row["duel"]:
            preset.update(json.loads(row["duel"]))
        teams.append(preset)
    return {"teams": teams}


def _parse_code(raw: Any) -> str:
    if not isinstance(raw, str) or not raw.isascii():
        raise RoomError("invalid_code", 400)
    code = "".join(raw.upper().split())
    if len(code) != CODE_LENGTH or any(char not in CODE_CHARS for char in code):
        raise RoomError("invalid_code", 400)
    return code


def _generate_code(conn: sqlite3.Connection) -> str:
    while True:
        code = "".join(secrets.choice(CODE_CHARS) for _ in range(CODE_LENGTH))
        if not conn.execute("SELECT 1 FROM duo_rooms WHERE code = ?", (code,)).fetchone():
            return code


def _lobbies(conn: sqlite3.Connection, now: int) -> dict:
    # Only opt-in duel rooms enter this index. Joining removes them in the same transaction.
    rows = conn.execute(
        """SELECT r.code, a.username AS host
           FROM duel_listings l
           JOIN duo_rooms r ON r.code = l.code
           JOIN accounts a ON a.id = r.host
           WHERE l.last_seen > ? AND r.expires_at > ? AND r.guest IS NULL
           ORDER BY r.rowid DESC""",
        (now - LISTING_TTL, now),
    )
    return {"lobbies": [dict(row) for row in rows]}


def _view(code: str, seat: int, room: dict, expiry: int) -> dict:
    # Older co-op rooms have no mode. Never expose pending moves or a locked-in duel team.
    mode = room.get("mode", "coop")
    players = []
    draft = None
    for index, player in enumerate(room["players"]):
        if player is None:
            players.append(None)
            continue
        public = {
            "username": player["username"],
            "starter": player["starter"],
            "submitted": room["pending"][index] is not None,
        }
        if mode == "duel":
            public["ready"] = "items" in player
            if room["battle"] and "gender" in player:
                public["gender"] = player["gender"]
            if seat == index and "offers" in player:
                draft = {"team": player.get("forms", player["team"]), "offers": player["offers"]}
        players.append(public)
    return {
        "code": code,
        "mode": mode,
        "public": room.get("public", False),
        "draft": draft,
        "seat": seat,
        "players": players,
        "round": room["round"],
        "battle": room["battle"],
        "expiresAt": expiry,
    }


def _ready(conn: sqlite3.Connection, account_id: int, room: dict, seat: int, payload: dict) -> None:
    players = room["players"]
    if room.get("mode") == "duel":
        if "team" in players[seat]:
            raise RoomError("already_ready")
        options = _check_team(conn, account_id, payload, include_trainer=True)
        team = payload["team"]
        players[seat].update(options)
        players[seat]["team"] = team
        players[seat]["offers"] = duel_battle.roll_items(team, options.get("forms"))
        return
    starter = payload.get("starter")
    if type(starter) is not int or starter not in duo_battle.STARTERS:
        raise RoomError("invalid_starter", 400)
    if players[seat]["starter"] is not None:
        raise RoomError("already_ready")
    players[seat]["starter"] = starter
    if all(player and player["starter"] is not None for player in players):
        room["battle"] = duo_battle.new_battle([player["starter"] for player in players])


def _native_roster(player: dict) -> list[dict]:
    species_ids = player.get("forms", player["team"])
    roster = []
    for index, species in enumerate(species_ids):
        options = player["offers"][index]
        item = next(option for option in options if option["id"] == player["items"][index])
        if "forms" not in player:
            # A legacy draft can give a starter a descendant's stone or a held
            # item with different effects. Convert only when the match starts.
            if item["kind"] == "held":
                key = LEGACY_HELD_ITEMS[item["id"]]
                name, description = duel_battle._NATIVE_HELD[key]
                item = dict(id=key, kind="held", name=name, description=description)
            else:
                species = int(item["sprite"].split("-", 1)[0])
                item = dict(item, description=f"以{item['formName']}的形态出战")
        moves = player["moves"][index] if "moves" in player else []
        roster.append({"species": species, "item": item, "moves": moves})
    return roster


def _equip(room: dict, seat: int, items: Any) -> None:
    players = room["players"]
    player = players[seat]
    if "items" in player:
        raise RoomError("already_ready")
    if room.get("mode") != "duel" or "offers" not in player:
        raise RoomError("not_drafting")
    offers = player["offers"]
    if not isinstance(items, list) or len(items) != len(offers):
        raise RoomError("invalid_items", 400)
    for choice, options in zip(items, offers):
        if not isinstance(choice, str) or not any(item["id"] == choice for item in options):
            raise RoomError("invalid_items", 400)
    try:
        duel_battle.validate_items(player["team"], items, player.get("forms"))
    except ValueError as exc:
        raise RoomError("invalid_items", 400) from exc
    player["items"] = items
    if all(p and "items" in p for p in players):
        if any("forms" in p for p in players):
            room["battle"] = {
                "phase": "battle",
                "engine": "native",
                "seed": secrets.token_hex(12),
                "rosters": [_native_roster(p) for p in players],
                "turn": 1,
                "history": [],
                "winner": None,
            }
        else:
            room["battle"] = duel_battle.new_battle([p["team"] for p in players], [p["items"] for p in players])
        for p in players:
            del p["offers"]


def _check_native_action(action: dict) -> None:
    move = action.get("move")
    index = action.get("index")
    state = action.get("state")
    if (
        action.keys() != {"move", "index", "state"}
        or type(index) is not int
        or not isinstance(state, str)
        or not re.fullmatch(r"[0-9a-fA-F]{1,32}", state)
        or not (
            (move == "fight" and 0 <= index <= 3)
            or (move == "switch" and 1 <= index <= 5)
            or (move == "auto" and index == 0)
            or (move == "finish" and 0 <= index <= 2)
        )
    ):
        raise ValueError("invalid_action")


def _resolve_native(battle: dict, actions: list[dict]) -> None:
    # Append in seat order so both clients replay the same input stream.
    battle["history"].append(actions)
    battle["turn"] += 1
    host, guest = actions
    finishing = host["move"] == "finish" or guest["move"] == "finish"
    if host["state"] != guest["state"] or (finishing and host != guest):
        battle.update(phase="draw", desync=True)
    elif finishing:
        if host["index"] == 2:
            battle["phase"] = "draw"
        else:
            battle.update(phase="won", winner=host["index"])


def _submit(room: dict, seat: int, payload: dict) -> None:
    battle = room["battle"]
    if not battle or battle["phase"] in RESULTS:
        raise RoomError("not_in_battle")
    # The room round also covers reward selections and never resets at a wave boundary.
    if type(payload.get("round")) is not int or payload["round"] != room["round"]:
        raise RoomError("stale_round")
    pending = room["pending"]
    if pending[seat] is not None:
        raise RoomError("already_submitted")
    action = payload.get("action")
    if not isinstance(action, dict):
        raise RoomError("invalid_action", 400)
    rules = duel_battle if room.get("mode") == "duel" else duo_battle
    native = battle.get("engine") == "native"
    try:
        if native:
            _check_native_action(action)
        else:
            rules.validate_action(battle, seat, action)
    except ValueError as exc:
        raise RoomError("invalid_action", 400) from exc
    pending[seat] = action
    if pending[1 - seat] is not None:
        if native:
            _resolve_native(battle, pending)
        else:
            rules.resolve(battle, pending)
        room["pending"] = [None, None]
        room["round"] += 1


def _persist(conn: sqlite3.Connection, code: str, room: dict, expiry: int) -> None:
    conn.execute(
        "UPDATE duo_rooms SET payload = ?, expires_at = ? WHERE code = ?",
        (json.dumps(room, separators=(",", ":"), ensure_ascii=False), expiry, code),
    )


def _leave(conn: sqlite3.Connection, current: sqlite3.Row, room: dict, seat: int, expiry: int) -> None:
    battle = room["battle"]
    code = current["code"]
    if room.get("mode") == "duel" and battle and battle["phase"] == "battle":
        battle.update(phase="won", winner=1 - seat, log=[f"{seat + 1}P 认输，{2 - seat}P 获胜！"])
        room["pending"] = [None, None]
        room["round"] += 1
        _persist(conn, code, room, expiry)
    # Keep the result for a partner who has not yet seen the last turn.
    if battle and battle["phase"] in RESULTS and current["host"] and current["guest"]:
        column = "host" if seat == 0 else "guest"
        conn.execute(f"UPDATE duo_rooms SET {column} = NULL WHERE code = ?", (code,))
    else:
        conn.execute("DELETE FROM duo_rooms WHERE code = ?", (code,))


def dispatch(conn: sqlite3.Connection, account: Any, operation: str, payload: dict) -> dict | None:
    """Resolve the caller's seat from the authenticated account even after reconnects."""
    if operation not in OPERATIONS:
        raise RoomError("not_found", 404)
    if operation not in {"state", "teams", "lobbies"}:
        # Serialize read/modify/write across requests, including separate server processes.
        conn.execute("BEGIN IMMEDIATE")
    if operation in TEAM_OPERATIONS:
        return _presets(conn, account.id, operation, payload)
    now = int(time.time())
    if operation == "lobbies":
        return _lobbies(conn, now)
    current = conn.execute(
        """SELECT r.*, l.last_seen FROM duo_rooms r LEFT JOIN duel_listings l ON r.code = l.code
           WHERE (r.host = ? OR r.guest = ?) AND r.expires_at > ?""",
        (account.id, account.id, now),
    ).fetchone()
    if operation == "state":
        if current is None:
            return None
        seat = 0 if current["host"] == account.id else 1
        # Polling keeps a waiting host listed without extending room lifetime or writing every poll.
        if seat == 0 and current["last_seen"] is not None and now - current["last_seen"] >= HEARTBEAT_INTERVAL:
            conn.execute("UPDATE duel_listings SET last_seen = ? WHERE code = ?", (now, current["code"]))
        return _view(current["code"], seat, json.loads(current["payload"]), current["expires_at"])

    expiry = now + TTL
    if operation in {"create", "join"} and current is not None:
        raise RoomError("already_in_room")
    if operation == "create":
        mode = payload.get("mode", "coop")
        public = payload.get("public", False)
        if mode not in ("coop", "duel") or type(public) is not bool or (public and mode != "duel"):
            raise RoomError("invalid_mode", 400)
        conn.execute("DELETE FROM duo_rooms WHERE expires_at <= ?", (now,))
        code = _generate_code(conn)
        room = {
            "mode": mode,
            "public": public,
            "players": [{"username": account.username, "starter": None}, None],
            "round": 1,
            "pending": [None, None],
            "battle": None,
        }
        conn.execute(
            "INSERT INTO duo_rooms(code, host, expires_at, payload) VALUES (?, ?, ?, ?)",
            (code, account.id, expiry, json.dumps(room)),
        )
        if public:
            conn.execute("INSERT INTO duel_listings (code, last_seen) VALUES (?, ?)", (code, now))
        return _view(code, 0, room, expiry)

    code = _parse_code(payload.get("code"))
    if operation == "join":
        row = conn.execute(
            "SELECT * FROM duo_rooms WHERE code = ? AND expires_at > ?", (code, now)
        ).fetchone()
        if row is None:
            raise RoomError("room_not_found", 404)
        room = json.loads(row["payload"])
        if row["guest"] is not None or room["battle"] is not None:
            raise RoomError("room_full")
        seat = 1
        room["players"][seat] = {"username": account.username, "starter": None}
        conn.execute("UPDATE duo_rooms SET guest = ? WHERE code = ?", (account.id, code))
        if room.get("public"):
            conn.execute("DELETE FROM duel_listings WHERE code = ?", (code,))
    else:
        if current is None or current["code"] != code:
            raise RoomError("not_in_room", 403)
        room = json.loads(current["payload"])
        seat = 0 if current["host"] == account.id else 1
        if operation == "leave":
            _leave(conn, current, room, seat, expiry)
            return None
        if operation == "ready":
            _ready(conn, account.id, room, seat, payload)
        elif operation == "equip":
            _equip(room, seat, payload.get("items"))
        else:
            _submit(room, seat, payload)
        if current["last_seen"] is not None:
            conn.execute("UPDATE duel_listings SET last_seen = ? WHERE code = ?", (now, code))

    _persist(conn, code, room, expiry)
    return _view(code, seat, room, expiry)
