"""Private two-seat rooms. All membership and turn changes are one SQLite transaction."""

from __future__ import annotations

import json
import secrets
import sqlite3
import time
from typing import Any

import duo_battle

CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 6
TTL = 24 * 60 * 60
OPERATIONS = {"state", "create", "join", "ready", "action", "leave"}
RESULTS = {"won", "lost"}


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
        """
    )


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


def _view(code: str, seat: int, room: dict, expiry: int) -> dict:
    # The other client can see when to wait, but never receives an unresolved move.
    players = [
        {**player, "submitted": room["pending"][index] is not None} if player else None
        for index, player in enumerate(room["players"])
    ]
    return {
        "code": code,
        "seat": seat,
        "players": players,
        "round": room["round"],
        "battle": room["battle"],
        "expiresAt": expiry,
    }


def _ready(room: dict, seat: int, starter: Any) -> None:
    if type(starter) is not int or starter not in duo_battle.STARTERS:
        raise RoomError("invalid_starter", 400)
    players = room["players"]
    if players[seat]["starter"] is not None:
        raise RoomError("already_ready")
    players[seat]["starter"] = starter
    if all(player and player["starter"] is not None for player in players):
        room["battle"] = duo_battle.new_battle([player["starter"] for player in players])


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
    try:
        duo_battle.validate_action(battle, seat, action)
    except ValueError as exc:
        raise RoomError("invalid_action", 400) from exc
    pending[seat] = action
    if pending[1 - seat] is not None:
        duo_battle.resolve(battle, pending)
        room["pending"] = [None, None]
        room["round"] += 1


def dispatch(conn: sqlite3.Connection, account: Any, operation: str, payload: dict) -> dict | None:
    """Resolve the caller's seat from the authenticated account even after reconnects."""
    if operation not in OPERATIONS:
        raise RoomError("not_found", 404)
    if operation != "state":
        # Serialize read/modify/write across requests, including separate server processes.
        conn.execute("BEGIN IMMEDIATE")
    now = int(time.time())
    current = conn.execute(
        "SELECT * FROM duo_rooms WHERE (host = ? OR guest = ?) AND expires_at > ?",
        (account.id, account.id, now),
    ).fetchone()
    if operation == "state":
        if current is None:
            return None
        seat = 0 if current["host"] == account.id else 1
        return _view(current["code"], seat, json.loads(current["payload"]), current["expires_at"])

    expiry = now + TTL
    if operation in {"create", "join"} and current is not None:
        raise RoomError("already_in_room")
    if operation == "create":
        conn.execute("DELETE FROM duo_rooms WHERE expires_at <= ?", (now,))
        code = _generate_code(conn)
        room = {
            "players": [{"username": account.username, "starter": None}, None],
            "round": 1,
            "pending": [None, None],
            "battle": None,
        }
        conn.execute(
            "INSERT INTO duo_rooms(code, host, expires_at, payload) VALUES (?, ?, ?, ?)",
            (code, account.id, expiry, json.dumps(room)),
        )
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
    else:
        if current is None or current["code"] != code:
            raise RoomError("not_in_room", 403)
        room = json.loads(current["payload"])
        seat = 0 if current["host"] == account.id else 1
        if operation == "leave":
            # Keep the result for a partner who has not yet seen the last turn.
            if room["battle"] and room["battle"]["phase"] in RESULTS and current["host"] and current["guest"]:
                column = "host" if seat == 0 else "guest"
                conn.execute(f"UPDATE duo_rooms SET {column} = NULL WHERE code = ?", (code,))
            else:
                conn.execute("DELETE FROM duo_rooms WHERE code = ?", (code,))
            return None
        if operation == "ready":
            _ready(room, seat, payload.get("starter"))
        else:
            _submit(room, seat, payload)

    conn.execute(
        "UPDATE duo_rooms SET payload = ?, expires_at = ? WHERE code = ?",
        (json.dumps(room, separators=(",", ":"), ensure_ascii=False), expiry, code),
    )
    return _view(code, seat, room, expiry)
