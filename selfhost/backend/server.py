#!/usr/bin/env python3
"""Self-hosted PokéRogue account, cloud-save, and Web Admin backend (Python stdlib + SQLite WAL).

Game API (consumed by `src/api/*.ts`, served under `/api/*` or root):
  - GET  /health
  - GET  /game/titlestats
  - POST /coop/{state,create,join,ready,action,leave} (authenticated JSON)
  - POST /dream/preview             (JSON: {answers, clientSessionId, slot}) -> {dreamPartnerId}
  - POST /dream/confirm             (JSON: {dreamPartnerId, clientSessionId, slot}) -> {dreamPartnerId}
  - POST /dream/claim               (legacy first-slot claim: {answers, clientSessionId}) -> {dreamPartnerId}
  - GET  /daily/seed
  - POST /account/register          (form-urlencoded: username, password)
  - POST /account/login             (form-urlencoded: username, password) -> {token}
  - GET  /account/info              (Authorization: <token>) -> UserInfo
  - GET  /account/logout            (Authorization: <token>)
  - POST /account/changepw          (form-urlencoded: password) -> {success}
  - GET  /savedata/system/get       (?clientSessionId=...) -> SystemSaveData JSON | 404
  - GET  /savedata/system/verify    (?clientSessionId=...) -> {valid, systemData}
  - POST /savedata/system/update    (?clientSessionId=...) -> "" on success
  - GET  /savedata/session/get      (?slot=N&clientSessionId=...) -> SessionSaveData JSON | "save does not exist"
  - POST /savedata/session/update   (?slot=N&...) -> "" on success
  - GET  /savedata/session/delete   (?slot=N&clientSessionId=...) -> "" on success
  - POST /savedata/session/clear    (?slot=N&...) -> {success, error?}
  - GET  /savedata/session/newclear (?slot=N&isVictory=bool&clientSessionId=...) -> bool JSON
  - POST /savedata/updateall        (JSON: {system, session, sessionSlotId, clientSessionId}) -> "" on success
  - GET  /admin/account/adminSearch (?username=...) -> SearchAccountResponse (admin only)

Web Admin Console (served at `/admin/` and `/admin/api/*`):
  - GET  /admin/                       -> self-contained Admin HTML UI
  - POST /admin/api/login              -> sets HttpOnly SameSite=Strict cookie for admin users
  - POST /admin/api/logout             -> revokes admin session cookie
  - GET  /admin/api/overview           -> dashboard stats + user & save summary table
  - POST /admin/api/settings           -> toggle public registration
  - POST /admin/api/users              -> create user (optionally admin)
  - POST /admin/api/users/reset-password
  - POST /admin/api/users/toggle-admin
  - POST /admin/api/users/kick
  - POST /admin/api/users/delete
  - GET  /admin/api/users/saves        -> full system + slot JSON for one user
  - POST /admin/api/users/clear-slot   -> clear a single save slot
  - GET  /admin/api/backup             -> transactional SQLite backup download
"""

from __future__ import annotations

import argparse
import base64
import collections
import contextlib
import dataclasses
import datetime as dt
import hashlib
import hmac
import http.cookies
import json
import logging
import os
import re
import secrets
import signal
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import duo_rooms

LOG = logging.getLogger("pokerogue.backend")

MAX_BODY_BYTES = 10 * 1024 * 1024  # 10 MiB hard bound per request
SESSION_TTL_SECONDS = 90 * 24 * 3600  # 90 days (matches client COOKIE_EXPIRATION_BUFFER)
ADMIN_SESSION_TTL_SECONDS = 7 * 24 * 3600  # 7 days for admin panel cookies
ADMIN_COOKIE_NAME = "pokerogue_admin_token"
ADMIN_CSRF_HEADER = "X-Requested-With"
ADMIN_CSRF_VALUE = "pokerogue-admin"
MAX_SLOTS = 5
DAILY_GAME_MODE_ID = 3
DREAM_PARTNER_FIELDS = ("dreamPartnerId", "secondDreamPartnerId")

# Matches menu:invalidRegisterUsername ("letters, numbers, or underscores"), 2..32 chars.
USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{2,32}$")

SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32

ADMIN_LOGIN_WINDOW_SECONDS = 300
ADMIN_LOGIN_MAX_FAILURES = 10

REWARDS_TZ = dt.timezone(dt.timedelta(hours=8))
REWARDS_TZ_NAME = "Asia/Shanghai"

CHECKIN_SCHEDULE: tuple[dict[str, int], ...] = (
    {"day": 1, "voucherType": 0, "count": 2, "pulls": 2},
    {"day": 2, "voucherType": 0, "count": 3, "pulls": 3},
    {"day": 3, "voucherType": 1, "count": 1, "pulls": 5},
    {"day": 4, "voucherType": 0, "count": 4, "pulls": 4},
    {"day": 5, "voucherType": 1, "count": 2, "pulls": 10},
    {"day": 6, "voucherType": 2, "count": 1, "pulls": 10},
    {"day": 7, "voucherType": 3, "count": 1, "pulls": 25},
)
TAP_DAILY_LIMIT = 5
TAPS_PER_CLAIM = 10


def rewards_day_info(now: dt.datetime | None = None) -> tuple[str, str, int]:
    """Return (today_iso, yesterday_iso, next_midnight_epoch) in Asia/Shanghai (UTC+8)."""
    cur = (now or dt.datetime.now(dt.timezone.utc)).astimezone(REWARDS_TZ)
    today = cur.date()
    yesterday = today - dt.timedelta(days=1)
    next_midnight = dt.datetime.combine(today + dt.timedelta(days=1), dt.time.min, tzinfo=REWARDS_TZ)
    return today.isoformat(), yesterday.isoformat(), int(next_midnight.timestamp())


def tap_reward_for_claim(claim_number: int) -> dict[str, int]:
    """Claim 1..4 grants 1 Regular voucher (1 pull); 5th claim grants 1 Plus voucher (5 pulls)."""
    if claim_number >= TAP_DAILY_LIMIT:
        return {"voucherType": 1, "count": 1, "pulls": 5}
    return {"voucherType": 0, "count": 1, "pulls": 1}


@dataclasses.dataclass(frozen=True, slots=True)
class Account:
    id: int
    username: str
    discord_id: str
    google_id: str
    has_admin_role: bool
    last_session_slot: int
    client_session_id: str
    registered_at: str
    last_logged_in_at: str


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def daily_seed_for_date(now: dt.datetime | None = None) -> str:
    now_utc = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    date_str = now_utc.strftime("%Y-%m-%d")
    return base64.b64encode(date_str.encode("ascii")).decode("ascii")


def validate_username(raw: str) -> str | None:
    cleaned = raw.strip()
    if not cleaned or not USERNAME_RE.match(cleaned):
        return None
    return cleaned


def validate_password(raw: str) -> str | None:
    if not raw or len(raw) < 6 or len(raw) > 128:
        return None
    return raw


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n_s, r_s, p_s, salt_hex, dk_hex = stored.split("$")
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def generate_token() -> str:
    return secrets.token_hex(32)


def parse_slot(raw: str | int | None) -> int | None:
    if raw is None:
        return None
    try:
        slot = int(raw)
    except (TypeError, ValueError):
        return None
    if 0 <= slot < MAX_SLOTS:
        return slot
    return None


def parse_optional_int(raw: str | int | None, default: int = 0) -> int:
    if raw is None or raw == "":
        return default
    try:
        return int(raw)
    except (TypeError, ValueError):
        return default


def parse_bool_param(raw: str | None) -> bool:
    return str(raw or "").strip().lower() in {"1", "true", "yes"}


def is_session_stale(stored_csid: str, incoming_csid: str) -> bool:
    return bool(stored_csid and incoming_csid and stored_csid != incoming_csid)


def choose_dream_partner(answers: list[int], exclude: tuple[int | None, ...] = ()) -> int:
    """The offline client uses the same profiles: [species id, answer 1, answer 2, answer 3]."""
    pool = json.loads(Path(__file__).with_name("dream_pool.json").read_text(encoding="utf-8"))
    return secrets.choice([species for species, *profile in pool if profile == answers and species not in exclude])


class LoginRateLimiter:
    """In-memory per-IP sliding-window failure limiter for /admin/api/login."""

    def __init__(self, max_failures: int = ADMIN_LOGIN_MAX_FAILURES, window_s: int = ADMIN_LOGIN_WINDOW_SECONDS) -> None:
        self._max = max_failures
        self._window = window_s
        self._lock = threading.Lock()
        self._failures: dict[str, collections.deque[float]] = {}

    def is_blocked(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            dq = self._failures.get(key)
            if not dq:
                return False
            while dq and now - dq[0] > self._window:
                dq.popleft()
            return len(dq) >= self._max

    def record_failure(self, key: str) -> None:
        now = time.monotonic()
        with self._lock:
            dq = self._failures.setdefault(key, collections.deque())
            while dq and now - dq[0] > self._window:
                dq.popleft()
            dq.append(now)

    def clear(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)


class PokerogueStore:
    """Thread-safe SQLite WAL repository for accounts, auth tokens, settings, and save data."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_db()

    @contextlib.contextmanager
    def _connect(self):
        conn = sqlite3.connect(str(self.db_path), timeout=10.0)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA busy_timeout=5000")
            with conn:
                yield conn
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS accounts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    discord_id TEXT NOT NULL DEFAULT '',
                    google_id TEXT NOT NULL DEFAULT '',
                    has_admin_role INTEGER NOT NULL DEFAULT 0,
                    last_session_slot INTEGER NOT NULL DEFAULT -1,
                    client_session_id TEXT NOT NULL DEFAULT '',
                    registered_at TEXT NOT NULL,
                    last_logged_in_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_account_id ON sessions(account_id);
                CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

                CREATE TABLE IF NOT EXISTS system_saves (
                    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
                    data TEXT NOT NULL,
                    trainer_id INTEGER NOT NULL DEFAULT 0,
                    secret_id INTEGER NOT NULL DEFAULT 0,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS dream_previews (
                    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
                    client_session_id TEXT NOT NULL,
                    slot INTEGER NOT NULL CHECK(slot IN (1, 2)),
                    species INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS session_saves (
                    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    slot INTEGER NOT NULL CHECK(slot >= 0 AND slot < 5),
                    data TEXT NOT NULL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (account_id, slot)
                );

                CREATE TABLE IF NOT EXISTS daily_clears (
                    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    seed TEXT NOT NULL,
                    cleared_at INTEGER NOT NULL,
                    PRIMARY KEY (account_id, seed)
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS voucher_rewards (
                    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
                    last_checkin_date TEXT NOT NULL DEFAULT '',
                    checkin_streak INTEGER NOT NULL DEFAULT 0,
                    total_checkins INTEGER NOT NULL DEFAULT 0,
                    tap_date TEXT NOT NULL DEFAULT '',
                    tap_claims_today INTEGER NOT NULL DEFAULT 0,
                    total_tap_claims INTEGER NOT NULL DEFAULT 0,
                    updated_at INTEGER NOT NULL DEFAULT 0
                );
                """
            )
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES ('registration_enabled', '1')"
            )
            duo_rooms.initialize(conn)

    @staticmethod
    def _row_to_account(row: sqlite3.Row) -> Account:
        return Account(
            id=int(row["id"]),
            username=str(row["username"]),
            discord_id=str(row["discord_id"]),
            google_id=str(row["google_id"]),
            has_admin_role=bool(row["has_admin_role"]),
            last_session_slot=int(row["last_session_slot"]),
            client_session_id=str(row["client_session_id"]),
            registered_at=str(row["registered_at"]),
            last_logged_in_at=str(row["last_logged_in_at"]),
        )

    def health_check(self) -> bool:
        with self._connect() as conn:
            row = conn.execute("SELECT 1").fetchone()
            return row is not None and row[0] == 1

    def is_registration_enabled(self) -> bool:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key = 'registration_enabled'"
            ).fetchone()
            return row is None or str(row["value"]) == "1"

    def set_registration_enabled(self, enabled: bool) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value) VALUES ('registration_enabled', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                ("1" if enabled else "0",),
            )

    def register(
        self,
        raw_username: str,
        raw_password: str,
        *,
        is_admin: bool = False,
        bypass_registration_toggle: bool = False,
    ) -> tuple[bool, str]:
        if not bypass_registration_toggle and not self.is_registration_enabled():
            return False, "registration is currently closed by administrator"
        username = validate_username(raw_username)
        if not username:
            return False, "invalid username"
        password = validate_password(raw_password)
        if not password:
            return False, "invalid password"
        pw_hash = hash_password(password)
        now_iso = utc_now_iso()
        with self._lock, self._connect() as conn:
            try:
                conn.execute(
                    """
                    INSERT INTO accounts (username, password_hash, has_admin_role, registered_at, last_logged_in_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (username, pw_hash, 1 if is_admin else 0, now_iso, now_iso),
                )
            except sqlite3.IntegrityError:
                return False, "failed to add account record"
        return True, ""

    def login(
        self,
        raw_username: str,
        raw_password: str,
        *,
        ttl_seconds: int = SESSION_TTL_SECONDS,
        require_admin: bool = False,
    ) -> tuple[str | None, str]:
        username = raw_username.strip()
        if not username:
            return None, "invalid username"
        if not raw_password:
            return None, "invalid password"
        now_epoch = int(time.time())
        now_iso = utc_now_iso()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, password_hash, has_admin_role FROM accounts WHERE username = ? COLLATE NOCASE",
                (username,),
            ).fetchone()
            if row is None:
                return None, "account doesn't exist"
            if not verify_password(raw_password, str(row["password_hash"])):
                return None, "password doesn't match"
            if require_admin and not bool(row["has_admin_role"]):
                return None, "admin role required"
            token = generate_token()
            conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_epoch,))
            conn.execute(
                "INSERT INTO sessions (token, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token, int(row["id"]), now_epoch, now_epoch + ttl_seconds),
            )
            conn.execute(
                "UPDATE accounts SET last_logged_in_at = ? WHERE id = ?",
                (now_iso, int(row["id"])),
            )
        return token, ""

    def authenticate(self, token: str) -> Account | None:
        if not token:
            return None
        now_epoch = int(time.time())
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT a.*
                FROM sessions s
                JOIN accounts a ON a.id = s.account_id
                WHERE s.token = ? AND s.expires_at > ?
                """,
                (token, now_epoch),
            ).fetchone()
            return self._row_to_account(row) if row is not None else None

    def logout(self, token: str) -> None:
        if not token:
            return
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))

    def change_password(self, account_id: int, raw_password: str, keep_token: str) -> tuple[bool, str]:
        password = validate_password(raw_password)
        if not password:
            return False, "invalid password"
        pw_hash = hash_password(password)
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "UPDATE accounts SET password_hash = ? WHERE id = ?",
                (pw_hash, account_id),
            )
            if cur.rowcount == 0:
                return False, "account doesn't exist"
            conn.execute(
                "DELETE FROM sessions WHERE account_id = ? AND token != ?",
                (account_id, keep_token),
            )
        return True, ""

    def get_account_info(self, account: Account) -> dict[str, Any]:
        last_slot = account.last_session_slot
        with self._connect() as conn:
            if last_slot >= 0:
                exists = conn.execute(
                    "SELECT 1 FROM session_saves WHERE account_id = ? AND slot = ?",
                    (account.id, last_slot),
                ).fetchone()
                if exists is None:
                    last_slot = -1
            if last_slot < 0:
                row = conn.execute(
                    "SELECT slot FROM session_saves WHERE account_id = ? ORDER BY updated_at DESC LIMIT 1",
                    (account.id,),
                ).fetchone()
                if row is not None:
                    last_slot = int(row["slot"])
        return {
            "username": account.username,
            "lastSessionSlot": last_slot,
            "discordId": account.discord_id,
            "googleId": account.google_id,
            "hasAdminRole": account.has_admin_role,
            "supportsDuo": True,
            "supportsDuel": True,
            "supportsDreamPartner": True,
        }

    @staticmethod
    def _system_for_update(conn: sqlite3.Connection, account_id: int) -> sqlite3.Row | None:
        """Lock before reading so neither save endpoint can race or undo a partner claim."""
        conn.execute("BEGIN IMMEDIATE")
        return conn.execute(
            """SELECT client_session_id, data FROM accounts
               LEFT JOIN system_saves ON account_id = accounts.id WHERE accounts.id = ?""",
            (account_id,),
        ).fetchone()

    def dream_partner(
        self, account_id: int, operation: str, payload: dict[str, Any]
    ) -> tuple[int, dict[str, Any]]:
        # Older clients can only claim their original first slot.
        slot = 1 if operation == "claim" else payload.get("slot")
        if type(slot) is not int or slot not in (1, 2):
            return HTTPStatus.BAD_REQUEST, {"error": "invalid partner slot"}
        field = DREAM_PARTNER_FIELDS[slot - 1]
        candidate = payload.get("dreamPartnerId")
        answers = payload.get("answers")
        if operation == "confirm":
            if type(candidate) is not int or candidate <= 0:
                return HTTPStatus.BAD_REQUEST, {"error": "invalid partner"}
        elif (
            not isinstance(answers, list)
            or len(answers) != 3
            or any(type(a) is not int or not 0 <= a <= 3 for a in answers)
        ):
            return HTTPStatus.BAD_REQUEST, {"error": "invalid answers"}
        client_session_id = payload.get("clientSessionId")
        with self._lock, self._connect() as conn:
            row = self._system_for_update(conn, account_id)
            if row is None or row["data"] is None:
                return HTTPStatus.CONFLICT, {"error": "save does not exist"}
            if not client_session_id or row["client_session_id"] != client_session_id:
                return HTTPStatus.CONFLICT, {"error": "session out of date"}
            system = json.loads(row["data"])
            existing = system.get(field)
            if existing is not None:
                # A retry after a lost response must never fill the next slot.
                if operation == "claim" or (operation == "confirm" and candidate == existing):
                    return HTTPStatus.OK, {"dreamPartnerId": existing}
                return HTTPStatus.CONFLICT, {"error": "partner slot already filled"}
            first = system.get("dreamPartnerId")
            if slot == 2 and first is None:
                return HTTPStatus.CONFLICT, {"error": "first partner required"}

            # Keep one pending choice outside the save. Re-rolling invalidates earlier previews.
            preview = conn.execute(
                "SELECT client_session_id, slot, species FROM dream_previews WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            if operation == "preview":
                previous = preview["species"] if preview is not None else None
                candidate = choose_dream_partner(answers, (first, previous))
                conn.execute(
                    """INSERT OR REPLACE INTO dream_previews (account_id, client_session_id, slot, species)
                       VALUES (?, ?, ?, ?)""",
                    (account_id, client_session_id, slot, candidate),
                )
                return HTTPStatus.OK, {"dreamPartnerId": candidate}
            if operation == "claim":
                candidate = choose_dream_partner(answers)
            elif preview is None or tuple(preview) != (client_session_id, slot, candidate) or candidate == first:
                return HTTPStatus.CONFLICT, {"error": "preview out of date"}

            system[field] = candidate
            now = time.time()
            system["timestamp"] = max(int(now * 1000), parse_optional_int(system.get("timestamp")) + 1)
            conn.execute(
                "UPDATE system_saves SET data = ?, updated_at = ? WHERE account_id = ?",
                (json.dumps(system, separators=(",", ":"), ensure_ascii=False), int(now), account_id),
            )
            conn.execute("DELETE FROM dream_previews WHERE account_id = ?", (account_id,))
            return HTTPStatus.OK, {"dreamPartnerId": candidate}

    def _can_update_system(
        self, conn: sqlite3.Connection, account_id: int, client_session_id: str, incoming: dict[str, Any]
    ) -> bool:
        row = self._system_for_update(conn, account_id)
        if row is None or is_session_stale(row["client_session_id"], client_session_id):
            return False
        stored = json.loads(row["data"]) if row["data"] is not None else {}
        for field in DREAM_PARTNER_FIELDS:
            requested = incoming.get(field)
            if (requested is not None and type(requested) is not int) or requested != stored.get(field):
                return False
        return True

    def get_system_save(self, account_id: int, client_session_id: str) -> tuple[int, str]:
        with self._lock, self._connect() as conn:
            if client_session_id:
                conn.execute(
                    "UPDATE accounts SET client_session_id = ? WHERE id = ?",
                    (client_session_id, account_id),
                )
            row = conn.execute(
                "SELECT data FROM system_saves WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            if row is None:
                return HTTPStatus.NOT_FOUND, "save does not exist"
            return HTTPStatus.OK, str(row["data"])

    def verify_system_save(self, account_id: int, client_session_id: str) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            acc = conn.execute(
                "SELECT client_session_id FROM accounts WHERE id = ?",
                (account_id,),
            ).fetchone()
            stored_csid = str(acc["client_session_id"]) if acc else ""
            if not stored_csid and client_session_id:
                conn.execute(
                    "UPDATE accounts SET client_session_id = ? WHERE id = ?",
                    (client_session_id, account_id),
                )
                return {"valid": True, "systemData": None}
            if is_session_stale(stored_csid, client_session_id):
                row = conn.execute(
                    "SELECT data FROM system_saves WHERE account_id = ?",
                    (account_id,),
                ).fetchone()
                if row is not None:
                    return {"valid": False, "systemData": json.loads(str(row["data"]))}
            return {"valid": True, "systemData": None}

    def update_system_save(
        self,
        account_id: int,
        client_session_id: str,
        raw_json: str,
        trainer_id: int | None = None,
        secret_id: int | None = None,
    ) -> tuple[int, str]:
        try:
            parsed = json.loads(raw_json)
        except json.JSONDecodeError:
            return HTTPStatus.BAD_REQUEST, "invalid system save json"
        if not isinstance(parsed, dict):
            return HTTPStatus.BAD_REQUEST, "invalid system save payload"

        t_id = trainer_id if trainer_id is not None else parse_optional_int(parsed.get("trainerId"), 0)
        s_id = secret_id if secret_id is not None else parse_optional_int(parsed.get("secretId"), 0)
        now_epoch = int(time.time())

        with self._lock, self._connect() as conn:
            if not self._can_update_system(conn, account_id, client_session_id, parsed):
                return HTTPStatus.BAD_REQUEST, "session out of date"
            conn.execute(
                """
                INSERT INTO system_saves (account_id, data, trainer_id, secret_id, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(account_id) DO UPDATE SET
                    data = excluded.data,
                    trainer_id = excluded.trainer_id,
                    secret_id = excluded.secret_id,
                    updated_at = excluded.updated_at
                """,
                (account_id, raw_json, t_id, s_id, now_epoch),
            )
            if client_session_id:
                conn.execute(
                    "UPDATE accounts SET client_session_id = ? WHERE id = ?",
                    (client_session_id, account_id),
                )
        return HTTPStatus.OK, ""

    def get_session_save(self, account_id: int, slot: int) -> tuple[int, str]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT data FROM session_saves WHERE account_id = ? AND slot = ?",
                (account_id, slot),
            ).fetchone()
            if row is None:
                return HTTPStatus.NOT_FOUND, "save does not exist"
            return HTTPStatus.OK, str(row["data"])

    def update_session_save(
        self,
        account_id: int,
        slot: int,
        client_session_id: str,
        raw_json: str,
    ) -> tuple[int, str]:
        try:
            parsed = json.loads(raw_json)
        except json.JSONDecodeError:
            return HTTPStatus.BAD_REQUEST, "invalid session save json"
        if not isinstance(parsed, dict):
            return HTTPStatus.BAD_REQUEST, "invalid session save payload"

        now_epoch = int(time.time())
        with self._lock, self._connect() as conn:
            acc = conn.execute(
                "SELECT client_session_id FROM accounts WHERE id = ?",
                (account_id,),
            ).fetchone()
            stored_csid = str(acc["client_session_id"]) if acc else ""
            if is_session_stale(stored_csid, client_session_id):
                return HTTPStatus.BAD_REQUEST, "session out of date"
            conn.execute(
                """
                INSERT INTO session_saves (account_id, slot, data, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(account_id, slot) DO UPDATE SET
                    data = excluded.data,
                    updated_at = excluded.updated_at
                """,
                (account_id, slot, raw_json, now_epoch),
            )
            if client_session_id:
                conn.execute(
                    "UPDATE accounts SET last_session_slot = ?, client_session_id = ? WHERE id = ?",
                    (slot, client_session_id, account_id),
                )
            else:
                conn.execute(
                    "UPDATE accounts SET last_session_slot = ? WHERE id = ?",
                    (slot, account_id),
                )
        return HTTPStatus.OK, ""

    def update_all(self, account_id: int, payload: dict[str, Any]) -> tuple[int, str]:
        system_obj = payload.get("system")
        session_obj = payload.get("session")
        slot = parse_slot(payload.get("sessionSlotId"))
        client_session_id = str(payload.get("clientSessionId") or "")

        if not isinstance(system_obj, dict) or not isinstance(session_obj, dict) or slot is None:
            return HTTPStatus.BAD_REQUEST, "invalid updateall payload"

        system_json = json.dumps(system_obj, separators=(",", ":"), ensure_ascii=False)
        session_json = json.dumps(session_obj, separators=(",", ":"), ensure_ascii=False)
        t_id = parse_optional_int(system_obj.get("trainerId"), 0)
        s_id = parse_optional_int(system_obj.get("secretId"), 0)
        now_epoch = int(time.time())

        with self._lock, self._connect() as conn:
            if not self._can_update_system(conn, account_id, client_session_id, system_obj):
                return HTTPStatus.BAD_REQUEST, "session out of date"
            conn.execute(
                """
                INSERT INTO system_saves (account_id, data, trainer_id, secret_id, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(account_id) DO UPDATE SET
                    data = excluded.data,
                    trainer_id = excluded.trainer_id,
                    secret_id = excluded.secret_id,
                    updated_at = excluded.updated_at
                """,
                (account_id, system_json, t_id, s_id, now_epoch),
            )
            conn.execute(
                """
                INSERT INTO session_saves (account_id, slot, data, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(account_id, slot) DO UPDATE SET
                    data = excluded.data,
                    updated_at = excluded.updated_at
                """,
                (account_id, slot, session_json, now_epoch),
            )
            if client_session_id:
                conn.execute(
                    "UPDATE accounts SET last_session_slot = ?, client_session_id = ? WHERE id = ?",
                    (slot, client_session_id, account_id),
                )
            else:
                conn.execute(
                    "UPDATE accounts SET last_session_slot = ? WHERE id = ?",
                    (slot, account_id),
                )
        return HTTPStatus.OK, ""

    def delete_session_save(self, account_id: int, slot: int, client_session_id: str) -> tuple[int, str]:
        with self._lock, self._connect() as conn:
            acc = conn.execute(
                "SELECT client_session_id, last_session_slot FROM accounts WHERE id = ?",
                (account_id,),
            ).fetchone()
            stored_csid = str(acc["client_session_id"]) if acc else ""
            if is_session_stale(stored_csid, client_session_id):
                return HTTPStatus.BAD_REQUEST, "session out of date"
            conn.execute(
                "DELETE FROM session_saves WHERE account_id = ? AND slot = ?",
                (account_id, slot),
            )
            if acc and int(acc["last_session_slot"]) == slot:
                conn.execute(
                    "UPDATE accounts SET last_session_slot = -1 WHERE id = ?",
                    (account_id,),
                )
        return HTTPStatus.OK, ""

    def clear_session_save(
        self,
        account_id: int,
        slot: int,
        client_session_id: str,
        session_obj: dict[str, Any] | None = None,
    ) -> tuple[int, dict[str, Any]]:
        now_epoch = int(time.time())
        with self._lock, self._connect() as conn:
            acc = conn.execute(
                "SELECT client_session_id, last_session_slot FROM accounts WHERE id = ?",
                (account_id,),
            ).fetchone()
            stored_csid = str(acc["client_session_id"]) if acc else ""
            if is_session_stale(stored_csid, client_session_id):
                return HTTPStatus.BAD_REQUEST, {"error": "session out of date", "success": False}

            new_clear = True
            if isinstance(session_obj, dict) and parse_optional_int(session_obj.get("gameMode"), -1) == DAILY_GAME_MODE_ID:
                seed = str(session_obj.get("seed") or daily_seed_for_date())
                existing = conn.execute(
                    "SELECT 1 FROM daily_clears WHERE account_id = ? AND seed = ?",
                    (account_id, seed),
                ).fetchone()
                if existing is not None:
                    new_clear = False
                else:
                    conn.execute(
                        "INSERT OR IGNORE INTO daily_clears (account_id, seed, cleared_at) VALUES (?, ?, ?)",
                        (account_id, seed, now_epoch),
                    )

            conn.execute(
                "DELETE FROM session_saves WHERE account_id = ? AND slot = ?",
                (account_id, slot),
            )
            if acc and int(acc["last_session_slot"]) == slot:
                conn.execute(
                    "UPDATE accounts SET last_session_slot = -1 WHERE id = ?",
                    (account_id,),
                )
        return HTTPStatus.OK, {"success": new_clear}

    def newclear_session(
        self,
        account_id: int,
        slot: int,
        is_victory: bool,
        client_session_id: str,
    ) -> tuple[int, bool]:
        now_epoch = int(time.time())
        with self._lock, self._connect() as conn:
            acc = conn.execute(
                "SELECT client_session_id FROM accounts WHERE id = ?",
                (account_id,),
            ).fetchone()
            stored_csid = str(acc["client_session_id"]) if acc else ""
            if is_session_stale(stored_csid, client_session_id):
                return HTTPStatus.BAD_REQUEST, False

            if not is_victory:
                return HTTPStatus.OK, False

            row = conn.execute(
                "SELECT data FROM session_saves WHERE account_id = ? AND slot = ?",
                (account_id, slot),
            ).fetchone()
            if row is None:
                return HTTPStatus.OK, True
            try:
                sess = json.loads(str(row["data"]))
            except json.JSONDecodeError:
                return HTTPStatus.OK, True
            if parse_optional_int(sess.get("gameMode"), -1) == DAILY_GAME_MODE_ID:
                seed = str(sess.get("seed") or daily_seed_for_date())
                existing = conn.execute(
                    "SELECT 1 FROM daily_clears WHERE account_id = ? AND seed = ?",
                    (account_id, seed),
                ).fetchone()
                if existing is not None:
                    return HTTPStatus.OK, False
                conn.execute(
                    "INSERT OR IGNORE INTO daily_clears (account_id, seed, cleared_at) VALUES (?, ?, ?)",
                    (account_id, seed, now_epoch),
                )
            return HTTPStatus.OK, True

    def _grant_vouchers_in_tx(
        self,
        conn: sqlite3.Connection,
        account_id: int,
        voucher_type: int,
        count: int,
        *,
        bump_client_session: bool = False,
    ) -> None:
        """Increment voucherCounts inside system_saves if present so cloud state stays authoritative."""
        sys_row = conn.execute(
            "SELECT data FROM system_saves WHERE account_id = ?",
            (account_id,),
        ).fetchone()
        if sys_row is None:
            return
        try:
            parsed = json.loads(str(sys_row["data"]))
        except json.JSONDecodeError:
            return
        if not isinstance(parsed, dict):
            return
        vc = parsed.get("voucherCounts")
        if not isinstance(vc, dict):
            vc = {"0": 0, "1": 0, "2": 0, "3": 0}
            parsed["voucherCounts"] = vc
        key = str(voucher_type)
        vc[key] = max(0, parse_optional_int(vc.get(key), 0) + count)
        now_ms = int(time.time() * 1000)
        prev_ts = parse_optional_int(parsed.get("timestamp"), 0)
        parsed["timestamp"] = max(now_ms, prev_ts + 1)
        now_epoch = int(time.time())
        conn.execute(
            "UPDATE system_saves SET data = ?, updated_at = ? WHERE account_id = ?",
            (json.dumps(parsed, separators=(",", ":"), ensure_ascii=False), now_epoch, account_id),
        )
        if bump_client_session:
            conn.execute(
                "UPDATE accounts SET client_session_id = ? WHERE id = ?",
                (f"admin_grant_{now_epoch}", account_id),
            )

    def _build_rewards_status(
        self,
        row: sqlite3.Row | None,
        now: dt.datetime | None = None,
    ) -> dict[str, Any]:
        today, yesterday, next_reset = rewards_day_info(now)
        last_checkin = str(row["last_checkin_date"]) if row is not None else ""
        stored_streak = int(row["checkin_streak"]) if row is not None else 0
        total_checkins = int(row["total_checkins"]) if row is not None else 0
        tap_date = str(row["tap_date"]) if row is not None else ""
        tap_claims_today = int(row["tap_claims_today"]) if (row is not None and tap_date == today) else 0
        total_tap_claims = int(row["total_tap_claims"]) if row is not None else 0

        claimed_today = last_checkin == today
        if claimed_today:
            effective_streak = max(1, min(stored_streak, len(CHECKIN_SCHEDULE)))
            next_day = (effective_streak % len(CHECKIN_SCHEDULE)) + 1
        elif last_checkin == yesterday and 1 <= stored_streak < len(CHECKIN_SCHEDULE):
            effective_streak = stored_streak
            next_day = stored_streak + 1
        else:
            effective_streak = 0
            next_day = 1

        next_tap_reward = (
            tap_reward_for_claim(tap_claims_today + 1) if tap_claims_today < TAP_DAILY_LIMIT else None
        )

        return {
            "today": today,
            "timezone": REWARDS_TZ_NAME,
            "nextResetEpoch": next_reset,
            "checkin": {
                "claimedToday": claimed_today,
                "streak": effective_streak,
                "nextDay": next_day,
                "totalCheckins": total_checkins,
                "schedule": list(CHECKIN_SCHEDULE),
            },
            "tap": {
                "claimsToday": tap_claims_today,
                "dailyLimit": TAP_DAILY_LIMIT,
                "tapsPerClaim": TAPS_PER_CLAIM,
                "totalClaims": total_tap_claims,
                "nextReward": next_tap_reward,
            },
        }

    def get_rewards_status(self, account_id: int, now: dt.datetime | None = None) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM voucher_rewards WHERE account_id = ?",
                (account_id,),
            ).fetchone()
        return self._build_rewards_status(row, now)

    def claim_daily_checkin(
        self,
        account_id: int,
        now: dt.datetime | None = None,
    ) -> tuple[bool, dict[str, Any]]:
        today, yesterday, _ = rewards_day_info(now)
        now_epoch = int(time.time())
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM voucher_rewards WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            if row is not None and str(row["last_checkin_date"]) == today:
                return False, {
                    "ok": False,
                    "error": "already checked in today",
                    "status": self._build_rewards_status(row, now),
                }

            prev_date = str(row["last_checkin_date"]) if row is not None else ""
            prev_streak = int(row["checkin_streak"]) if row is not None else 0
            total_checkins = (int(row["total_checkins"]) if row is not None else 0) + 1
            if prev_date == yesterday and 1 <= prev_streak < len(CHECKIN_SCHEDULE):
                day = prev_streak + 1
            else:
                day = 1

            reward = dict(CHECKIN_SCHEDULE[day - 1])
            conn.execute(
                """
                INSERT INTO voucher_rewards (
                    account_id, last_checkin_date, checkin_streak, total_checkins, updated_at
                )
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(account_id) DO UPDATE SET
                    last_checkin_date = excluded.last_checkin_date,
                    checkin_streak = excluded.checkin_streak,
                    total_checkins = excluded.total_checkins,
                    updated_at = excluded.updated_at
                """,
                (account_id, today, day, total_checkins, now_epoch),
            )
            self._grant_vouchers_in_tx(conn, account_id, reward["voucherType"], reward["count"])
            updated_row = conn.execute(
                "SELECT * FROM voucher_rewards WHERE account_id = ?",
                (account_id,),
            ).fetchone()
        return True, {
            "ok": True,
            "day": day,
            "granted": reward,
            "status": self._build_rewards_status(updated_row, now),
        }

    def claim_tap_reward(
        self,
        account_id: int,
        now: dt.datetime | None = None,
    ) -> tuple[bool, dict[str, Any]]:
        today, _, _ = rewards_day_info(now)
        now_epoch = int(time.time())
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM voucher_rewards WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            tap_date = str(row["tap_date"]) if row is not None else ""
            claims_today = int(row["tap_claims_today"]) if (row is not None and tap_date == today) else 0
            if claims_today >= TAP_DAILY_LIMIT:
                return False, {
                    "ok": False,
                    "error": "daily tap limit reached",
                    "status": self._build_rewards_status(row, now),
                }

            next_claim = claims_today + 1
            total_tap_claims = (int(row["total_tap_claims"]) if row is not None else 0) + 1
            reward = tap_reward_for_claim(next_claim)
            conn.execute(
                """
                INSERT INTO voucher_rewards (
                    account_id, tap_date, tap_claims_today, total_tap_claims, updated_at
                )
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(account_id) DO UPDATE SET
                    tap_date = excluded.tap_date,
                    tap_claims_today = excluded.tap_claims_today,
                    total_tap_claims = excluded.total_tap_claims,
                    updated_at = excluded.updated_at
                """,
                (account_id, today, next_claim, total_tap_claims, now_epoch),
            )
            self._grant_vouchers_in_tx(conn, account_id, reward["voucherType"], reward["count"])
            updated_row = conn.execute(
                "SELECT * FROM voucher_rewards WHERE account_id = ?",
                (account_id,),
            ).fetchone()
        return True, {
            "ok": True,
            "claimNumber": next_claim,
            "granted": reward,
            "status": self._build_rewards_status(updated_row, now),
        }

    def admin_grant_vouchers(self, username: str, voucher_type: int, count: int) -> tuple[bool, str]:
        if voucher_type not in (0, 1, 2, 3):
            return False, "invalid voucherType (expected 0..3)"
        if count <= 0 or count > 999:
            return False, "count must be between 1 and 999"
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, "account doesn't exist"
            aid = int(row["id"])
            sys_row = conn.execute("SELECT 1 FROM system_saves WHERE account_id = ?", (aid,)).fetchone()
            if sys_row is None:
                return False, "player has not initialized save data yet (log into game once first)"
            self._grant_vouchers_in_tx(conn, aid, voucher_type, count, bump_client_session=True)
        return True, ""

    @staticmethod
    def _load_species_catalog() -> dict[int, dict[str, Any]]:
        cat_path = Path(__file__).resolve().parent / "species_catalog.json"
        if not cat_path.exists():
            return {}
        raw = json.loads(cat_path.read_text(encoding="utf-8"))
        return {int(item["id"]): item for item in raw.get("species", [])}

    @staticmethod
    def _serialize_attr_int(val: int) -> int | str:
        return val if val <= 0x80000000 else str(val)

    def admin_configure_pokemon(self, username: str, payload: dict[str, Any]) -> tuple[bool, dict[str, Any] | str]:
        catalog = self._load_species_catalog()
        if not catalog:
            return False, "species_catalog.json not found on server"

        species_id = parse_optional_int(payload.get("speciesId"), -1)
        spec = catalog.get(species_id)
        if spec is None:
            return False, f"unknown speciesId: {species_id}"

        unlocked = bool(payload.get("unlocked", True))
        shiny_tier = max(0, min(3, parse_optional_int(payload.get("shinyTier"), 0)))
        all_forms = bool(payload.get("allForms", True))
        all_genders = bool(payload.get("allGenders", True))
        all_natures = bool(payload.get("allNatures", True))

        raw_ivs = payload.get("ivs")
        if isinstance(raw_ivs, list) and len(raw_ivs) == 6:
            ivs = [max(0, min(31, parse_optional_int(v, 31))) for v in raw_ivs]
        else:
            ivs = [31, 31, 31, 31, 31, 31]

        sid_key = str(species_id)
        all_natures_mask = 0x3FFFFFE

        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, "account doesn't exist"
            aid = int(row["id"])
            sys_row = conn.execute("SELECT data FROM system_saves WHERE account_id = ?", (aid,)).fetchone()
            if sys_row is None:
                return False, "player has not initialized save data yet (log into game once first)"

            parsed = json.loads(str(sys_row["data"]))
            dex_data = parsed.setdefault("dexData", {})
            starter_data = parsed.setdefault("starterData", {})

            existing_dex = dex_data.get(sid_key) or {
                "seenAttr": 0,
                "caughtAttr": 0,
                "natureAttr": 0,
                "seenCount": 0,
                "caughtCount": 0,
                "hatchedCount": 0,
                "ivs": [0, 0, 0, 0, 0, 0],
                "ribbons": "0",
            }
            existing_starter = starter_data.get(sid_key)

            if not unlocked:
                dex_entry = {
                    "seenAttr": 0,
                    "caughtAttr": 0,
                    "natureAttr": 0,
                    "seenCount": 0,
                    "caughtCount": 0,
                    "hatchedCount": 0,
                    "ivs": [0, 0, 0, 0, 0, 0],
                    "ribbons": "0",
                }
                dex_data[sid_key] = dex_entry
                starter_entry = None
                if spec.get("isStarter"):
                    starter_entry = {
                        "moveset": None,
                        "eggMoves": 0,
                        "candyCount": 0,
                        "friendship": 0,
                        "abilityAttr": 0,
                        "passiveAttr": 0,
                        "valueReduction": 0,
                        "classicWinCount": 0,
                        "pity": [0, 0],
                    }
                    starter_data[sid_key] = starter_entry
            else:
                full_attr = int(spec["fullAttr"])
                gender_mask = int(spec["genderMask"])
                default_gender = int(spec["defaultGenderBit"])
                forms_mask = int(spec["formsMask"])

                attr = 1 | 16  # NON_SHINY | DEFAULT_VARIANT
                if shiny_tier >= 1:
                    attr |= 2  # SHINY
                if shiny_tier >= 2:
                    attr |= 32  # VARIANT_2
                if shiny_tier >= 3:
                    attr |= 64  # VARIANT_3
                attr |= gender_mask if all_genders else default_gender
                if all_forms:
                    attr |= forms_mask
                else:
                    first_form = 128 if (forms_mask & 128) else (forms_mask & -forms_mask)
                    attr |= first_form
                attr &= full_attr
                if attr == 0:
                    attr = full_attr

                prev_nature = parse_optional_int(existing_dex.get("natureAttr"), 0)
                nature_attr = all_natures_mask if all_natures else (prev_nature if prev_nature > 0 else 2)
                dex_entry = {
                    **existing_dex,
                    "seenAttr": self._serialize_attr_int(attr),
                    "caughtAttr": self._serialize_attr_int(attr),
                    "natureAttr": nature_attr,
                    "seenCount": max(parse_optional_int(existing_dex.get("seenCount"), 0), 1),
                    "caughtCount": max(parse_optional_int(existing_dex.get("caughtCount"), 0), 1),
                    "hatchedCount": max(parse_optional_int(existing_dex.get("hatchedCount"), 0), 1),
                    "ivs": ivs,
                    "ribbons": existing_dex.get("ribbons", "0"),
                }
                dex_data[sid_key] = dex_entry

                starter_entry = None
                if spec.get("isStarter"):
                    base_st = existing_starter or {
                        "moveset": None,
                        "eggMoves": 0,
                        "candyCount": 0,
                        "friendship": 0,
                        "abilityAttr": 1,
                        "passiveAttr": 0,
                        "valueReduction": 0,
                        "classicWinCount": 0,
                        "pity": [0, 0],
                    }
                    abilities_meta = spec.get("abilities", [])
                    valid_ab_mask = sum(int(a["bit"]) for a in abilities_meta) or 1
                    first_ab_bit = int(abilities_meta[0]["bit"]) if abilities_meta else 1
                    req_ab = parse_optional_int(payload.get("abilityAttr"), valid_ab_mask)
                    ability_attr = (req_ab & valid_ab_mask) or first_ab_bit

                    egg_meta = spec.get("eggMoves", [])
                    valid_em_mask = sum(int(m["bit"]) for m in egg_meta)
                    req_em = parse_optional_int(payload.get("eggMoves"), valid_em_mask)
                    egg_moves = req_em & valid_em_mask

                    req_passive = parse_optional_int(payload.get("passiveAttr"), 3)
                    passive_attr = req_passive if req_passive in (0, 1, 3) else 3
                    value_reduction = max(0, min(2, parse_optional_int(payload.get("valueReduction"), 2)))
                    candy_count = max(0, min(9999, parse_optional_int(payload.get("candyCount"), 999)))
                    classic_wins = max(0, min(9999, parse_optional_int(payload.get("classicWinCount"), parse_optional_int(base_st.get("classicWinCount"), 0))))

                    starter_entry = {
                        **base_st,
                        "abilityAttr": ability_attr,
                        "eggMoves": egg_moves,
                        "passiveAttr": passive_attr,
                        "valueReduction": value_reduction,
                        "candyCount": candy_count,
                        "friendship": max(parse_optional_int(base_st.get("friendship"), 0), 255),
                        "classicWinCount": classic_wins,
                    }
                    starter_data[sid_key] = starter_entry

            now_ms = int(time.time() * 1000)
            prev_ts = parse_optional_int(parsed.get("timestamp"), 0)
            parsed["timestamp"] = max(now_ms, prev_ts + 60_000)
            now_epoch = int(time.time())
            conn.execute(
                "UPDATE system_saves SET data = ?, updated_at = ? WHERE account_id = ?",
                (json.dumps(parsed, separators=(",", ":"), ensure_ascii=False), now_epoch, aid),
            )
            conn.execute(
                "UPDATE accounts SET client_session_id = ? WHERE id = ?",
                (f"admin_poke_{now_epoch}", aid),
            )

        return True, {"ok": True, "speciesId": species_id, "dexEntry": dex_entry, "starterEntry": starter_entry}

    def admin_unlock_all_pokemon(self, username: str) -> tuple[bool, dict[str, Any] | str]:
        catalog = self._load_species_catalog()
        if not catalog:
            return False, "species_catalog.json not found on server"
        all_natures_mask = 0x3FFFFFE
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, "account doesn't exist"
            aid = int(row["id"])
            sys_row = conn.execute("SELECT data FROM system_saves WHERE account_id = ?", (aid,)).fetchone()
            if sys_row is None:
                return False, "player has not initialized save data yet (log into game once first)"

            parsed = json.loads(str(sys_row["data"]))
            dex_data = parsed.setdefault("dexData", {})
            starter_data = parsed.setdefault("starterData", {})

            dex_cnt = 0
            starter_cnt = 0
            for sid, spec in catalog.items():
                key = str(sid)
                full_attr = int(spec["fullAttr"])
                existing_dex = dex_data.get(key) or {"ribbons": "0"}
                dex_data[key] = {
                    **existing_dex,
                    "seenAttr": self._serialize_attr_int(full_attr),
                    "caughtAttr": self._serialize_attr_int(full_attr),
                    "natureAttr": all_natures_mask,
                    "seenCount": max(parse_optional_int(existing_dex.get("seenCount"), 0), 1),
                    "caughtCount": max(parse_optional_int(existing_dex.get("caughtCount"), 0), 1),
                    "hatchedCount": max(parse_optional_int(existing_dex.get("hatchedCount"), 0), 1),
                    "ivs": [31, 31, 31, 31, 31, 31],
                    "ribbons": existing_dex.get("ribbons", "0"),
                }
                dex_cnt += 1
                if spec.get("isStarter"):
                    existing_st = starter_data.get(key) or {"moveset": None, "classicWinCount": 0, "pity": [0, 0]}
                    ab_mask = sum(int(a["bit"]) for a in spec.get("abilities", [])) or 1
                    em_mask = sum(int(m["bit"]) for m in spec.get("eggMoves", []))
                    starter_data[key] = {
                        **existing_st,
                        "abilityAttr": ab_mask,
                        "eggMoves": em_mask,
                        "passiveAttr": 3,
                        "valueReduction": 2,
                        "candyCount": max(parse_optional_int(existing_st.get("candyCount"), 0), 9999),
                        "friendship": max(parse_optional_int(existing_st.get("friendship"), 0), 255),
                    }
                    starter_cnt += 1

            parsed["unlocks"] = {"0": True, "1": True, "2": True, "3": True}
            now_ms = int(time.time() * 1000)
            prev_ts = parse_optional_int(parsed.get("timestamp"), 0)
            parsed["timestamp"] = max(now_ms, prev_ts + 60_000)
            now_epoch = int(time.time())
            conn.execute(
                "UPDATE system_saves SET data = ?, updated_at = ? WHERE account_id = ?",
                (json.dumps(parsed, separators=(",", ":"), ensure_ascii=False), now_epoch, aid),
            )
            conn.execute(
                "UPDATE accounts SET client_session_id = ? WHERE id = ?",
                (f"admin_unlock_{now_epoch}", aid),
            )
        return True, {"ok": True, "dexUnlocked": dex_cnt, "starterUnlocked": starter_cnt}

    def get_title_stats(self) -> dict[str, int]:
        now_epoch = int(time.time())
        with self._connect() as conn:
            active_players = int(
                conn.execute(
                    "SELECT COUNT(DISTINCT account_id) FROM sessions WHERE expires_at > ?",
                    (now_epoch,),
                ).fetchone()[0]
            )
            total_accounts = int(conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0])
            active_battles = int(conn.execute("SELECT COUNT(*) FROM session_saves").fetchone()[0])
        return {
            "playerCount": max(active_players, total_accounts),
            "battleCount": active_battles,
        }

    def admin_search(self, username: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return None
            sys_row = conn.execute(
                "SELECT data FROM system_saves WHERE account_id = ?",
                (int(row["id"]),),
            ).fetchone()
            res: dict[str, Any] = {
                "username": str(row["username"]),
                "discordId": str(row["discord_id"]),
                "googleId": str(row["google_id"]),
                "lastLoggedIn": str(row["last_logged_in_at"]),
                "registered": str(row["registered_at"]),
            }
            if sys_row is not None:
                res["systemData"] = json.loads(str(sys_row["data"]))
            return res

    def admin_overview(self, current_admin: Account) -> dict[str, Any]:
        now_epoch = int(time.time())
        with self._connect() as conn:
            total_users = int(conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0])
            admin_users = int(conn.execute("SELECT COUNT(*) FROM accounts WHERE has_admin_role = 1").fetchone()[0])
            active_sessions = int(
                conn.execute("SELECT COUNT(*) FROM sessions WHERE expires_at > ?", (now_epoch,)).fetchone()[0]
            )
            system_saves = int(conn.execute("SELECT COUNT(*) FROM system_saves").fetchone()[0])
            session_saves = int(conn.execute("SELECT COUNT(*) FROM session_saves").fetchone()[0])
            daily_clears = int(conn.execute("SELECT COUNT(*) FROM daily_clears").fetchone()[0])
            reg_row = conn.execute("SELECT value FROM settings WHERE key = 'registration_enabled'").fetchone()
            reg_enabled = reg_row is None or str(reg_row["value"]) == "1"

            acc_rows = conn.execute(
                """
                SELECT a.id, a.username, a.has_admin_role, a.registered_at, a.last_logged_in_at,
                       a.last_session_slot,
                       (SELECT COUNT(*) FROM sessions s WHERE s.account_id = a.id AND s.expires_at > ?) AS active_sessions,
                       sy.trainer_id AS trainer_id,
                       sy.updated_at AS system_updated_at,
                       LENGTH(sy.data) AS system_size_bytes
                FROM accounts a
                LEFT JOIN system_saves sy ON sy.account_id = a.id
                ORDER BY a.id ASC
                """,
                (now_epoch,),
            ).fetchall()

            slot_rows = conn.execute(
                "SELECT account_id, slot, data, updated_at FROM session_saves ORDER BY account_id ASC, slot ASC"
            ).fetchall()

        slots_by_acc: dict[int, list[dict[str, Any]]] = {}
        for sr in slot_rows:
            aid = int(sr["account_id"])
            wave_idx = None
            game_mode = None
            money = None
            score = None
            name = ""
            try:
                parsed = json.loads(str(sr["data"]))
                if isinstance(parsed, dict):
                    wave_idx = parsed.get("waveIndex")
                    game_mode = parsed.get("gameMode")
                    money = parsed.get("money")
                    score = parsed.get("score")
                    name = str(parsed.get("name") or "")
            except json.JSONDecodeError:
                pass
            slots_by_acc.setdefault(aid, []).append(
                {
                    "slot": int(sr["slot"]),
                    "name": name,
                    "waveIndex": wave_idx,
                    "gameMode": game_mode,
                    "money": money,
                    "score": score,
                    "sizeBytes": len(str(sr["data"]).encode("utf-8")),
                    "updatedAt": int(sr["updated_at"]),
                }
            )

        users: list[dict[str, Any]] = []
        for r in acc_rows:
            aid = int(r["id"])
            user_slots = slots_by_acc.get(aid, [])
            users.append(
                {
                    "id": aid,
                    "username": str(r["username"]),
                    "hasAdminRole": bool(r["has_admin_role"]),
                    "isSelf": aid == current_admin.id,
                    "registeredAt": str(r["registered_at"]),
                    "lastLoggedInAt": str(r["last_logged_in_at"]),
                    "activeSessions": int(r["active_sessions"]),
                    "hasSystemSave": r["system_updated_at"] is not None,
                    "trainerId": int(r["trainer_id"]) if r["trainer_id"] is not None else None,
                    "systemUpdatedAt": int(r["system_updated_at"]) if r["system_updated_at"] is not None else None,
                    "systemSizeBytes": int(r["system_size_bytes"]) if r["system_size_bytes"] is not None else 0,
                    "slots": user_slots,
                }
            )

        db_size = self.db_path.stat().st_size if self.db_path.exists() else 0
        wal_path = Path(f"{self.db_path}-wal")
        if wal_path.exists():
            db_size += wal_path.stat().st_size

        return {
            "adminUsername": current_admin.username,
            "stats": {
                "totalUsers": total_users,
                "adminUsers": admin_users,
                "activeSessions": active_sessions,
                "systemSaves": system_saves,
                "sessionSaves": session_saves,
                "dailyClears": daily_clears,
                "dbSizeBytes": db_size,
                "serverTimeUtc": utc_now_iso(),
                "registrationEnabled": reg_enabled,
            },
            "users": users,
        }

    def admin_get_user_saves(self, username: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, username FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return None
            aid = int(row["id"])
            sys_row = conn.execute(
                "SELECT data, updated_at FROM system_saves WHERE account_id = ?",
                (aid,),
            ).fetchone()
            slot_rows = conn.execute(
                "SELECT slot, data, updated_at FROM session_saves WHERE account_id = ? ORDER BY slot ASC",
                (aid,),
            ).fetchall()
        return {
            "username": str(row["username"]),
            "exportedAt": utc_now_iso(),
            "systemSave": json.loads(str(sys_row["data"])) if sys_row is not None else None,
            "systemUpdatedAt": int(sys_row["updated_at"]) if sys_row is not None else None,
            "sessionSaves": {
                str(int(r["slot"])): {
                    "updatedAt": int(r["updated_at"]),
                    "data": json.loads(str(r["data"])),
                }
                for r in slot_rows
            },
        }

    def admin_clear_slot(self, username: str, slot: int) -> tuple[bool, str]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, last_session_slot FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, "account doesn't exist"
            aid = int(row["id"])
            conn.execute("DELETE FROM session_saves WHERE account_id = ? AND slot = ?", (aid, slot))
            if int(row["last_session_slot"]) == slot:
                conn.execute("UPDATE accounts SET last_session_slot = -1 WHERE id = ?", (aid,))
        return True, ""

    def kick_user(self, username: str) -> tuple[bool, int]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, 0
            cur = conn.execute("DELETE FROM sessions WHERE account_id = ?", (int(row["id"]),))
            return True, cur.rowcount

    def delete_user(self, username: str, *, actor_id: int | None = None) -> tuple[bool, str]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, has_admin_role FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, "account doesn't exist"
            target_id = int(row["id"])
            if actor_id is not None and target_id == actor_id:
                return False, "cannot delete currently signed-in admin"
            if bool(row["has_admin_role"]):
                admin_cnt = int(
                    conn.execute("SELECT COUNT(*) FROM accounts WHERE has_admin_role = 1").fetchone()[0]
                )
                if admin_cnt <= 1:
                    return False, "cannot delete the last remaining admin"
            conn.execute("DELETE FROM accounts WHERE id = ?", (target_id,))
        return True, ""

    def list_users(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT a.id, a.username, a.has_admin_role, a.registered_at, a.last_logged_in_at,
                       (SELECT COUNT(*) FROM session_saves s WHERE s.account_id = a.id) AS slot_count,
                       EXISTS(SELECT 1 FROM system_saves sy WHERE sy.account_id = a.id) AS has_system_save
                FROM accounts a
                ORDER BY a.id ASC
                """
            ).fetchall()
        return [dict(r) for r in rows]

    def set_admin(self, username: str, is_admin: bool, *, actor_id: int | None = None) -> tuple[bool, str]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, has_admin_role FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, "account doesn't exist"
            target_id = int(row["id"])
            if not is_admin and bool(row["has_admin_role"]):
                if actor_id is not None and target_id == actor_id:
                    return False, "cannot revoke your own admin role"
                admin_cnt = int(
                    conn.execute("SELECT COUNT(*) FROM accounts WHERE has_admin_role = 1").fetchone()[0]
                )
                if admin_cnt <= 1:
                    return False, "cannot revoke the last remaining admin"
            conn.execute(
                "UPDATE accounts SET has_admin_role = ? WHERE id = ?",
                (1 if is_admin else 0, target_id),
            )
            return True, ""

    def reset_password(self, username: str, new_password: str) -> tuple[bool, str]:
        password = validate_password(new_password)
        if not password:
            return False, "invalid password"
        pw_hash = hash_password(password)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id FROM accounts WHERE username = ? COLLATE NOCASE",
                (username.strip(),),
            ).fetchone()
            if row is None:
                return False, "account doesn't exist"
            conn.execute("UPDATE accounts SET password_hash = ? WHERE id = ?", (pw_hash, int(row["id"])))
            conn.execute("DELETE FROM sessions WHERE account_id = ?", (int(row["id"]),))
        return True, ""

    def create_backup_bytes(self) -> bytes:
        with self._lock, tempfile.TemporaryDirectory() as td:
            backup_path = Path(td) / "backup.db"
            src = sqlite3.connect(str(self.db_path), timeout=10.0)
            dst = sqlite3.connect(str(backup_path))
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            return backup_path.read_bytes()


class PokerogueHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address: tuple[str, int], store: PokerogueStore) -> None:
        self.store = store
        self.admin_limiter = LoginRateLimiter()
        self.coop_limiter = LoginRateLimiter(max_failures=12, window_s=60)
        self.admin_html_path = Path(__file__).resolve().parent / "admin.html"
        super().__init__(server_address, PokerogueRequestHandler)


class PokerogueRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        LOG.info("%s - %s", self.address_string(), fmt % args)

    @property
    def store(self) -> PokerogueStore:
        assert isinstance(self.server, PokerogueHTTPServer)
        return self.server.store

    @property
    def admin_limiter(self) -> LoginRateLimiter:
        assert isinstance(self.server, PokerogueHTTPServer)
        return self.server.admin_limiter

    def _raw_path_and_query(self) -> tuple[str, dict[str, str]]:
        parsed = urllib.parse.urlsplit(self.path)
        qs_raw = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        qs = {k: v[-1] for k, v in qs_raw.items() if v}
        return parsed.path, qs

    def _normalized_game_path(self, raw_path: str) -> str:
        if raw_path == "/api":
            return "/"
        if raw_path.startswith("/api/"):
            return raw_path[4:]
        return raw_path

    def _client_ip(self) -> str:
        fwd = (self.headers.get("X-Real-IP") or "").strip()
        if fwd:
            return fwd
        return self.client_address[0]

    def _is_https_request(self) -> bool:
        return (self.headers.get("X-Forwarded-Proto") or "").strip().lower() == "https"

    def _cors_headers(self, *, allow_cors: bool = True) -> list[tuple[str, str]]:
        headers = [("Cache-Control", "no-store")]
        if not allow_cors:
            return headers
        origin = self.headers.get("Origin")
        headers.extend(
            [
                ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
                ("Access-Control-Allow-Headers", "Authorization, Content-Type, PKR-Client-Version"),
                ("Access-Control-Max-Age", "86400"),
            ]
        )
        if origin:
            headers.append(("Access-Control-Allow-Origin", origin))
            headers.append(("Vary", "Origin"))
        else:
            headers.append(("Access-Control-Allow-Origin", "*"))
        return headers

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        *,
        extra_headers: list[tuple[str, str]] | None = None,
        allow_cors: bool = True,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for k, v in self._cors_headers(allow_cors=allow_cors):
            self.send_header(k, v)
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _send_text(
        self,
        status: int,
        text: str,
        *,
        extra_headers: list[tuple[str, str]] | None = None,
        allow_cors: bool = True,
    ) -> None:
        self._send_bytes(
            status,
            text.encode("utf-8"),
            "text/plain; charset=utf-8",
            extra_headers=extra_headers,
            allow_cors=allow_cors,
        )

    def _send_json(
        self,
        status: int,
        data: Any,
        *,
        extra_headers: list[tuple[str, str]] | None = None,
        allow_cors: bool = True,
    ) -> None:
        body = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        self._send_bytes(
            status,
            body,
            "application/json; charset=utf-8",
            extra_headers=extra_headers,
            allow_cors=allow_cors,
        )

    def _send_raw_json(self, status: int, raw_json: str) -> None:
        self._send_bytes(status, raw_json.encode("utf-8"), "application/json; charset=utf-8")

    def _read_body(self) -> bytes | None:
        length_hdr = self.headers.get("Content-Length")
        if not length_hdr:
            return b""
        try:
            length = int(length_hdr)
        except ValueError:
            self._send_text(HTTPStatus.BAD_REQUEST, "invalid content-length")
            return None
        if length < 0 or length > MAX_BODY_BYTES:
            self._send_text(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "payload too large")
            return None
        return self.rfile.read(length) if length > 0 else b""

    def _read_json_dict(self, *, allow_cors: bool = True) -> dict[str, Any] | None:
        raw = self._read_body()
        if raw is None:
            return None
        try:
            parsed = json.loads(raw.decode("utf-8", errors="replace"))
        except json.JSONDecodeError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid json"}, allow_cors=allow_cors)
            return None
        if not isinstance(parsed, dict):
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid payload"}, allow_cors=allow_cors)
            return None
        return parsed

    def _read_form(self) -> dict[str, str] | None:
        raw = self._read_body()
        if raw is None:
            return None
        parsed = urllib.parse.parse_qs(raw.decode("utf-8", errors="replace"), keep_blank_values=True)
        return {k: v[-1] for k, v in parsed.items() if v}

    def _extract_token(self) -> str:
        raw = (self.headers.get("Authorization") or "").strip()
        if raw.lower().startswith("bearer "):
            return raw[7:].strip()
        return raw

    def _extract_admin_token(self) -> str:
        hdr = self._extract_token()
        if hdr:
            return hdr
        cookie_hdr = self.headers.get("Cookie") or ""
        if not cookie_hdr:
            return ""
        jar = http.cookies.SimpleCookie()
        try:
            jar.load(cookie_hdr)
        except http.cookies.CookieError:
            return ""
        morsel = jar.get(ADMIN_COOKIE_NAME)
        return morsel.value.strip() if morsel else ""

    def _require_account(self, missing_status: int = HTTPStatus.UNAUTHORIZED) -> tuple[Account | None, str]:
        token = self._extract_token()
        if not token:
            self._send_text(missing_status, "missing session token")
            return None, ""
        account = self.store.authenticate(token)
        if account is None:
            self._send_text(HTTPStatus.UNAUTHORIZED, "invalid session token")
            return None, ""
        return account, token

    def _require_admin_web(self, *, require_csrf: bool = False) -> tuple[Account | None, str]:
        if require_csrf and self.headers.get(ADMIN_CSRF_HEADER) != ADMIN_CSRF_VALUE:
            self._send_json(
                HTTPStatus.FORBIDDEN,
                {"error": "missing admin csrf header"},
                allow_cors=False,
            )
            return None, ""
        token = self._extract_admin_token()
        if not token:
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "not signed in"}, allow_cors=False)
            return None, ""
        account = self.store.authenticate(token)
        if account is None:
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "session expired"}, allow_cors=False)
            return None, ""
        if not account.has_admin_role:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "admin role required"}, allow_cors=False)
            return None, ""
        return account, token

    def _build_admin_cookie(self, token: str, *, max_age: int) -> str:
        parts = [
            f"{ADMIN_COOKIE_NAME}={token}",
            "Path=/admin",
            "HttpOnly",
            "SameSite=Strict",
            f"Max-Age={max_age}",
        ]
        if self._is_https_request():
            parts.append("Secure")
        return "; ".join(parts)

    def do_OPTIONS(self) -> None:
        raw_path, _ = self._raw_path_and_query()
        if raw_path.startswith("/admin/api/"):
            self._send_bytes(HTTPStatus.NO_CONTENT, b"", "text/plain; charset=utf-8", allow_cors=False)
            return
        self._send_bytes(HTTPStatus.NO_CONTENT, b"", "text/plain; charset=utf-8")

    def do_GET(self) -> None:
        try:
            self._handle_get()
        except Exception:
            LOG.exception("Unhandled GET error on %s", self.path)
            self._send_text(HTTPStatus.INTERNAL_SERVER_ERROR, "internal server error")

    def do_POST(self) -> None:
        try:
            self._handle_post()
        except Exception:
            LOG.exception("Unhandled POST error on %s", self.path)
            self._send_text(HTTPStatus.INTERNAL_SERVER_ERROR, "internal server error")

    def _handle_admin_get(self, raw_path: str, qs: dict[str, str]) -> bool:
        if raw_path in {"/admin", "/admin/"}:
            assert isinstance(self.server, PokerogueHTTPServer)
            if not self.server.admin_html_path.exists():
                self._send_text(HTTPStatus.NOT_FOUND, "admin.html missing", allow_cors=False)
                return True
            html_bytes = self.server.admin_html_path.read_bytes()
            self._send_bytes(
                HTTPStatus.OK,
                html_bytes,
                "text/html; charset=utf-8",
                extra_headers=[("X-Frame-Options", "DENY"), ("X-Content-Type-Options", "nosniff")],
                allow_cors=False,
            )
            return True

        if raw_path == "/admin/api/overview":
            admin, _ = self._require_admin_web()
            if admin is None:
                return True
            self._send_json(HTTPStatus.OK, self.store.admin_overview(admin), allow_cors=False)
            return True

        if raw_path == "/admin/api/species-catalog":
            admin, _ = self._require_admin_web()
            if admin is None:
                return True
            cat_path = Path(__file__).resolve().parent / "species_catalog.json"
            if not cat_path.exists():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "species catalog missing"}, allow_cors=False)
                return True
            self._send_bytes(
                HTTPStatus.OK,
                cat_path.read_bytes(),
                "application/json; charset=utf-8",
                extra_headers=[("Cache-Control", "private, max-age=3600")],
                allow_cors=False,
            )
            return True

        if raw_path == "/admin/api/users/saves":
            admin, _ = self._require_admin_web()
            if admin is None:
                return True
            username = qs.get("username", "").strip()
            saves = self.store.admin_get_user_saves(username)
            if saves is None:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "account doesn't exist"}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, saves, allow_cors=False)
            return True

        if raw_path == "/admin/api/backup":
            admin, _ = self._require_admin_web()
            if admin is None:
                return True
            data = self.store.create_backup_bytes()
            stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d-%H%M%S")
            self._send_bytes(
                HTTPStatus.OK,
                data,
                "application/x-sqlite3",
                extra_headers=[
                    ("Content-Disposition", f'attachment; filename="pokerogue-backup-{stamp}.db"'),
                ],
                allow_cors=False,
            )
            return True

        return False

    def _handle_admin_post(self, raw_path: str) -> bool:
        if raw_path == "/admin/api/login":
            if self.headers.get(ADMIN_CSRF_HEADER) != ADMIN_CSRF_VALUE:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "missing admin csrf header"}, allow_cors=False)
                return True
            client_ip = self._client_ip()
            if self.admin_limiter.is_blocked(client_ip):
                self._send_json(
                    HTTPStatus.TOO_MANY_REQUESTS,
                    {"error": "too many failed attempts, try again in 5 minutes"},
                    allow_cors=False,
                )
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            username = str(body.get("username") or "")
            password = str(body.get("password") or "")
            token, err = self.store.login(
                username,
                password,
                ttl_seconds=ADMIN_SESSION_TTL_SECONDS,
                require_admin=True,
            )
            if token is None:
                self.admin_limiter.record_failure(client_ip)
                status = HTTPStatus.FORBIDDEN if err == "admin role required" else HTTPStatus.UNAUTHORIZED
                self._send_json(status, {"error": err}, allow_cors=False)
                return True
            self.admin_limiter.clear(client_ip)
            cookie = self._build_admin_cookie(token, max_age=ADMIN_SESSION_TTL_SECONDS)
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "username": username.strip()},
                extra_headers=[("Set-Cookie", cookie)],
                allow_cors=False,
            )
            return True

        if raw_path == "/admin/api/logout":
            if self.headers.get(ADMIN_CSRF_HEADER) != ADMIN_CSRF_VALUE:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "missing admin csrf header"}, allow_cors=False)
                return True
            token = self._extract_admin_token()
            if token:
                self.store.logout(token)
            cookie = self._build_admin_cookie("", max_age=0)
            self._send_json(
                HTTPStatus.OK,
                {"ok": True},
                extra_headers=[("Set-Cookie", cookie)],
                allow_cors=False,
            )
            return True

        if raw_path == "/admin/api/settings":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            if "registrationEnabled" in body:
                self.store.set_registration_enabled(bool(body["registrationEnabled"]))
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "registrationEnabled": self.store.is_registration_enabled()},
                allow_cors=False,
            )
            return True

        if raw_path == "/admin/api/users":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            ok, err = self.store.register(
                str(body.get("username") or ""),
                str(body.get("password") or ""),
                is_admin=bool(body.get("hasAdminRole", False)),
                bypass_registration_toggle=True,
            )
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, {"ok": True}, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/reset-password":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            ok, err = self.store.reset_password(
                str(body.get("username") or ""),
                str(body.get("password") or ""),
            )
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, {"ok": True}, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/toggle-admin":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            ok, err = self.store.set_admin(
                str(body.get("username") or ""),
                bool(body.get("hasAdminRole", False)),
                actor_id=admin.id,
            )
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, {"ok": True}, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/kick":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            ok, kicked = self.store.kick_user(str(body.get("username") or ""))
            if not ok:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "account doesn't exist"}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, {"ok": True, "kickedSessions": kicked}, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/delete":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            ok, err = self.store.delete_user(str(body.get("username") or ""), actor_id=admin.id)
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, {"ok": True}, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/clear-slot":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            slot = parse_slot(body.get("slot"))
            if slot is None:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid slot"}, allow_cors=False)
                return True
            ok, err = self.store.admin_clear_slot(str(body.get("username") or ""), slot)
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, {"ok": True}, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/grant-vouchers":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            vtype = parse_optional_int(body.get("voucherType"), -1)
            count = parse_optional_int(body.get("count"), 0)
            ok, err = self.store.admin_grant_vouchers(str(body.get("username") or ""), vtype, count)
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, {"ok": True}, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/configure-pokemon":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            ok, res = self.store.admin_configure_pokemon(str(body.get("username") or ""), body)
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": res}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, res, allow_cors=False)
            return True

        if raw_path == "/admin/api/users/unlock-all-pokemon":
            admin, _ = self._require_admin_web(require_csrf=True)
            if admin is None:
                return True
            body = self._read_json_dict(allow_cors=False)
            if body is None:
                return True
            ok, res = self.store.admin_unlock_all_pokemon(str(body.get("username") or ""))
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": res}, allow_cors=False)
                return True
            self._send_json(HTTPStatus.OK, res, allow_cors=False)
            return True

        return False

    def _handle_get(self) -> None:
        raw_path, qs = self._raw_path_and_query()
        if self._handle_admin_get(raw_path, qs):
            return

        path = self._normalized_game_path(raw_path)

        if path == "/health":
            ok = self.store.health_check()
            self._send_json(
                HTTPStatus.OK if ok else HTTPStatus.SERVICE_UNAVAILABLE,
                {"ok": ok, "db": "ok" if ok else "error"},
            )
            return

        if path == "/game/titlestats":
            self._send_json(HTTPStatus.OK, self.store.get_title_stats())
            return

        if path == "/daily/seed":
            self._send_text(HTTPStatus.OK, daily_seed_for_date())
            return

        if path == "/rewards/status":
            account, _ = self._require_account()
            if account is None:
                return
            self._send_json(HTTPStatus.OK, self.store.get_rewards_status(account.id))
            return

        if path == "/account/info":
            account, _ = self._require_account(missing_status=HTTPStatus.BAD_REQUEST)
            if account is None:
                return
            self._send_json(HTTPStatus.OK, self.store.get_account_info(account))
            return

        if path == "/account/logout":
            token = self._extract_token()
            if token:
                self.store.logout(token)
            self._send_text(HTTPStatus.OK, "")
            return

        if path == "/savedata/system/get":
            account, _ = self._require_account()
            if account is None:
                return
            status, payload = self.store.get_system_save(account.id, qs.get("clientSessionId", ""))
            if status == HTTPStatus.OK:
                self._send_raw_json(status, payload)
            else:
                self._send_text(status, payload)
            return

        if path == "/savedata/system/verify":
            account, _ = self._require_account()
            if account is None:
                return
            result = self.store.verify_system_save(account.id, qs.get("clientSessionId", ""))
            self._send_json(HTTPStatus.OK, result)
            return

        if path == "/savedata/session/get":
            account, _ = self._require_account()
            if account is None:
                return
            slot = parse_slot(qs.get("slot"))
            if slot is None:
                self._send_text(HTTPStatus.BAD_REQUEST, "invalid slot")
                return
            status, payload = self.store.get_session_save(account.id, slot)
            if status == HTTPStatus.OK:
                self._send_raw_json(status, payload)
            else:
                self._send_text(status, payload)
            return

        if path == "/savedata/session/delete":
            account, _ = self._require_account()
            if account is None:
                return
            slot = parse_slot(qs.get("slot"))
            if slot is None:
                self._send_text(HTTPStatus.BAD_REQUEST, "invalid slot")
                return
            status, msg = self.store.delete_session_save(account.id, slot, qs.get("clientSessionId", ""))
            self._send_text(status, msg)
            return

        if path == "/savedata/session/newclear":
            account, _ = self._require_account()
            if account is None:
                return
            slot = parse_slot(qs.get("slot"))
            if slot is None:
                self._send_json(HTTPStatus.BAD_REQUEST, False)
                return
            is_victory = parse_bool_param(qs.get("isVictory"))
            status, result = self.store.newclear_session(
                account.id, slot, is_victory, qs.get("clientSessionId", "")
            )
            self._send_json(status, result)
            return

        if path == "/admin/account/adminSearch":
            account, _ = self._require_account()
            if account is None:
                return
            if not account.has_admin_role:
                self._send_text(HTTPStatus.FORBIDDEN, "forbidden")
                return
            target = self.store.admin_search(qs.get("username", ""))
            if target is None:
                self._send_text(HTTPStatus.NOT_FOUND, "account doesn't exist")
                return
            self._send_json(HTTPStatus.OK, target)
            return

        self._send_text(HTTPStatus.NOT_FOUND, "not found")

    def _handle_coop(self, operation: str) -> None:
        if parse_optional_int(self.headers.get("Content-Length")) > 2048:
            self.close_connection = True
            self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "invalid_payload"})
            return
        payload = self._read_json_dict()
        if payload is None:
            return
        account, _ = self._require_account()
        if account is None:
            return
        assert isinstance(self.server, PokerogueHTTPServer)
        limiter = self.server.coop_limiter
        key = str(account.id)
        if operation == "join" and limiter.is_blocked(key):
            self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "rate_limited"})
            return
        try:
            with self.store._connect() as conn:
                room = duo_rooms.dispatch(conn, account, operation, payload)
        except duo_rooms.RoomError as exc:
            if operation == "join" and str(exc) != "already_in_room":
                limiter.record_failure(key)
            self._send_json(exc.status, {"error": str(exc)})
            return
        if operation == "join":
            limiter.clear(key)
        self._send_json(HTTPStatus.OK, {"room": room})

    def _handle_post(self) -> None:
        raw_path, qs = self._raw_path_and_query()
        if self._handle_admin_post(raw_path):
            return

        path = self._normalized_game_path(raw_path)

        if path.startswith("/coop/"):
            self._handle_coop(path.removeprefix("/coop/"))
            return

        if path in ("/dream/preview", "/dream/confirm", "/dream/claim"):
            account, _ = self._require_account()
            if account is None:
                return
            payload = self._read_json_dict()
            if payload is None:
                return
            status, result = self.store.dream_partner(account.id, path.removeprefix("/dream/"), payload)
            self._send_json(status, result)
            return

        if path == "/account/register":
            form = self._read_form()
            if form is None:
                return
            ok, err = self.store.register(form.get("username", ""), form.get("password", ""))
            if ok:
                self._send_text(HTTPStatus.OK, "")
            else:
                self._send_text(HTTPStatus.BAD_REQUEST, err)
            return

        if path == "/account/login":
            form = self._read_form()
            if form is None:
                return
            token, err = self.store.login(form.get("username", ""), form.get("password", ""))
            if token is not None:
                self._send_json(HTTPStatus.OK, {"token": token})
            else:
                self._send_text(HTTPStatus.BAD_REQUEST, err)
            return

        if path == "/account/changepw":
            account, token = self._require_account()
            if account is None:
                return
            form = self._read_form()
            if form is None:
                return
            ok, err = self.store.change_password(account.id, form.get("password", ""), token)
            if ok:
                self._send_json(HTTPStatus.OK, {"success": True})
            else:
                self._send_text(HTTPStatus.BAD_REQUEST, err)
            return

        if path == "/savedata/system/update":
            account, _ = self._require_account()
            if account is None:
                return
            raw = self._read_body()
            if raw is None:
                return
            t_id = parse_optional_int(qs.get("trainerId")) if "trainerId" in qs else None
            s_id = parse_optional_int(qs.get("secretId")) if "secretId" in qs else None
            status, msg = self.store.update_system_save(
                account.id,
                qs.get("clientSessionId", ""),
                raw.decode("utf-8", errors="replace"),
                trainer_id=t_id,
                secret_id=s_id,
            )
            self._send_text(status, msg)
            return

        if path == "/savedata/session/update":
            account, _ = self._require_account()
            if account is None:
                return
            slot = parse_slot(qs.get("slot"))
            if slot is None:
                self._send_text(HTTPStatus.BAD_REQUEST, "invalid slot")
                return
            raw = self._read_body()
            if raw is None:
                return
            status, msg = self.store.update_session_save(
                account.id,
                slot,
                qs.get("clientSessionId", ""),
                raw.decode("utf-8", errors="replace"),
            )
            self._send_text(status, msg)
            return

        if path == "/savedata/session/clear":
            account, _ = self._require_account()
            if account is None:
                return
            slot = parse_slot(qs.get("slot"))
            if slot is None:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid slot", "success": False})
                return
            raw = self._read_body()
            if raw is None:
                return
            session_obj = None
            if raw.strip():
                try:
                    parsed = json.loads(raw.decode("utf-8", errors="replace"))
                    if isinstance(parsed, dict):
                        session_obj = parsed
                except json.JSONDecodeError:
                    pass
            status, resp = self.store.clear_session_save(
                account.id, slot, qs.get("clientSessionId", ""), session_obj
            )
            self._send_json(status, resp)
            return

        if path == "/savedata/updateall":
            account, _ = self._require_account()
            if account is None:
                return
            raw = self._read_body()
            if raw is None:
                return
            try:
                payload = json.loads(raw.decode("utf-8", errors="replace"))
            except json.JSONDecodeError:
                self._send_text(HTTPStatus.BAD_REQUEST, "invalid json")
                return
            if not isinstance(payload, dict):
                self._send_text(HTTPStatus.BAD_REQUEST, "invalid payload")
                return
            status, msg = self.store.update_all(account.id, payload)
            self._send_text(status, msg)
            return

        if path in {"/auth/discord/logout", "/auth/google/logout"}:
            account, _ = self._require_account()
            if account is None:
                return
            self._send_text(HTTPStatus.OK, "")
            return

        if path == "/rewards/checkin":
            account, _ = self._require_account()
            if account is None:
                return
            ok, payload = self.store.claim_daily_checkin(account.id)
            self._send_json(HTTPStatus.OK if ok else HTTPStatus.CONFLICT, payload)
            return

        if path == "/rewards/tap":
            account, _ = self._require_account()
            if account is None:
                return
            ok, payload = self.store.claim_tap_reward(account.id)
            self._send_json(HTTPStatus.OK if ok else HTTPStatus.CONFLICT, payload)
            return

        self._send_text(HTTPStatus.NOT_FOUND, "not found")


def run_server(host: str, port: int, db_path: str) -> None:
    store = PokerogueStore(db_path)
    httpd = PokerogueHTTPServer((host, port), store)

    def _shutdown(signum: int, _frame: Any) -> None:
        LOG.info("Received signal %d, shutting down...", signum)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)

    LOG.info("PokéRogue backend listening on http://%s:%d (db=%s)", host, port, db_path)
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    parser = argparse.ArgumentParser(description="Self-hosted PokéRogue login, save, and admin backend")
    parser.add_argument(
        "--db",
        default=os.environ.get("POKEROGUE_DB_PATH", "/var/lib/pokerogue/pokerogue.db"),
        help="Path to SQLite database file",
    )
    sub = parser.add_subparsers(dest="cmd")

    p_serve = sub.add_parser("serve", help="Run HTTP API server")
    p_serve.add_argument("--host", default=os.environ.get("POKEROGUE_HOST", "127.0.0.1"))
    p_serve.add_argument("--port", type=int, default=int(os.environ.get("POKEROGUE_PORT", "8001")))

    sub.add_parser("list-users", help="List registered accounts")

    p_create = sub.add_parser("create-user", help="Create a user account (idempotent optional password reset)")
    p_create.add_argument("username")
    p_create.add_argument("password")
    p_create.add_argument("--admin", action="store_true", help="Grant admin role")

    p_admin = sub.add_parser("set-admin", help="Grant or revoke admin role")
    p_admin.add_argument("username")
    p_admin.add_argument("flag", choices=["0", "1"])

    p_reset = sub.add_parser("reset-password", help="Reset a user's password")
    p_reset.add_argument("username")
    p_reset.add_argument("password")

    args = parser.parse_args(argv)
    cmd = args.cmd or "serve"

    if cmd == "serve":
        host = getattr(args, "host", os.environ.get("POKEROGUE_HOST", "127.0.0.1"))
        port = getattr(args, "port", int(os.environ.get("POKEROGUE_PORT", "8001")))
        run_server(host, port, args.db)
        return 0

    store = PokerogueStore(args.db)
    if cmd == "list-users":
        print(json.dumps(store.list_users(), indent=2, ensure_ascii=False))
        return 0
    if cmd == "create-user":
        ok, err = store.register(
            args.username,
            args.password,
            is_admin=bool(args.admin),
            bypass_registration_toggle=True,
        )
        if not ok:
            print(f"Create failed: {err}", file=sys.stderr)
            return 1
        print(f"Created user {args.username} (admin={bool(args.admin)})")
        return 0
    if cmd == "set-admin":
        ok, err = store.set_admin(args.username, args.flag == "1")
        if not ok:
            print(f"Update failed: {err}", file=sys.stderr)
            return 1
        print(f"Updated admin={args.flag} for {args.username}")
        return 0
    if cmd == "reset-password":
        ok, err = store.reset_password(args.username, args.password)
        if not ok:
            print(f"Reset failed: {err}", file=sys.stderr)
            return 1
        print(f"Password reset for {args.username}")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
