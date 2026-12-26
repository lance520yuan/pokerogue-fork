"""HTTP integration coverage for room isolation, durable turns and a complete co-op run."""

from __future__ import annotations

import json
import secrets
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path

from server import PokerogueHTTPServer, PokerogueStore


class DuoRoomsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "test.db"
        self.start()
        self.addCleanup(self.stop)
        self.sessions = {}
        for username in ("alpha", "bravo", "charlie"):
            password = secrets.token_hex(12)
            self.assertTrue(self.store.register(username, password)[0])
            token, error = self.store.login(username, password)
            self.assertFalse(error)
            self.sessions[username] = token

    def start(self):
        self.store = PokerogueStore(self.db)
        self.server = PokerogueHTTPServer(("127.0.0.1", 0), self.store)
        self.thread = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, user, endpoint, **data):
        conn = HTTPConnection(*self.server.server_address, timeout=5)
        try:
            prefix = "/api" if user == "alpha" else ""
            headers = {"Content-Type": "application/json", "Authorization": self.sessions.get(user, "")}
            conn.request("POST", f"{prefix}/coop/{endpoint}", json.dumps(data), headers)
            response = conn.getresponse()
            body = response.read()
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            return response.status, json.loads(body) if response.status != 401 else {}
        finally:
            conn.close()

    def ok(self, user, endpoint, **data):
        status, payload = self.request(user, endpoint, **data)
        self.assertEqual(status, 200, payload)
        return payload["room"]

    def start_battle(self):
        code = self.ok("alpha", "create")["code"]
        self.ok("alpha", "ready", code=code, starter=4)
        self.ok("bravo", "join", code=code)
        return self.ok("bravo", "ready", code=code, starter=25)

    def test_lobby_validation_and_membership(self):
        self.assertEqual(self.request(None, "create")[0], 401)
        self.assertIsNone(self.ok("alpha", "state"))
        code = self.ok("alpha", "create")["code"]
        self.assertRegex(code, r"^[A-HJ-NP-Z2-9]{6}$")
        self.assertEqual(self.request("alpha", "create"), (409, {"error": "already_in_room"}))
        self.assertEqual(self.request("alpha", "join", code=code)[0], 409)
        self.assertEqual(self.request("bravo", "join", code=None)[0], 400)
        self.assertEqual(self.request("alpha", "ready", code=code, starter=True)[0], 400)
        self.assertEqual(self.request("alpha", "ready", code=code, starter=999)[0], 400)
        self.assertEqual(self.request("alpha", "ready", code=code, starter="x" * 2049)[0], 413)
        self.assertEqual(self.request("alpha", "action", code=code)[1]["error"], "not_in_battle")
        self.ok("alpha", "ready", code=code, starter=1)
        self.assertEqual(self.request("alpha", "ready", code=code, starter=7)[1]["error"], "already_ready")
        guest = self.ok("bravo", "join", code=f" {code.lower()} ")
        self.assertEqual(guest["seat"], 1)
        self.assertEqual(guest["players"][0], {"starter": 1, "username": "alpha", "submitted": False})
        self.assertEqual(self.request("charlie", "join", code=code), (409, {"error": "room_full"}))
        self.assertIsNone(self.ok("charlie", "state", code=code))
        for endpoint in ("ready", "action", "leave"):
            self.assertEqual(self.request("charlie", endpoint, code=code)[0], 403)
        self.assertIsNone(self.ok("bravo", "leave", code=code))
        self.assertIsNone(self.ok("alpha", "state"))
        self.assertEqual(self.request("charlie", "join", code=code)[0], 404)

    def test_concurrent_joins_and_actions(self):
        code = self.ok("alpha", "create")["code"]
        with ThreadPoolExecutor(max_workers=2) as executor:
            joins = list(executor.map(lambda who: self.request(who, "join", code=code), ("bravo", "charlie")))
            self.assertCountEqual([item[0] for item in joins], [200, 409])
            partner = self.ok("alpha", "state")["players"][1]["username"]
            self.ok("alpha", "ready", code=code, starter=4)
            self.ok(partner, "ready", code=code, starter=25)
            def guard(who):
                return self.request(who, "action", code=code, round=1, action={"move": "guard"})

            responses = list(executor.map(guard, ("alpha", partner)))
            self.assertCountEqual([item[1]["room"]["round"] for item in responses], [1, 2])
            self.assertEqual(guard("alpha"), (409, {"error": "stale_round"}))
            final = self.ok("alpha", "state")
            self.assertEqual(final["battle"]["turn"], 2)
            self.assertFalse(any(player["submitted"] for player in final["players"]))

    def test_resume_after_restart_and_reject_duplicate_input(self):
        room = self.start_battle()
        code = room["code"]
        action = {"move": "skill", "target": 0}
        self.assertEqual(self.request("alpha", "action", code=code, round=True, action=action)[0], 409)
        for bad in (None, {"move": "skill", "target": 99}, {"move": "cheer"}, {"upgrade": "power"}):
            self.assertEqual(self.request("alpha", "action", code=code, round=1, action=bad)[0], 400)
        pending = self.ok("alpha", "action", code=code, round=1, action=action, seat=1)
        self.assertTrue(pending["players"][0]["submitted"])
        self.assertFalse(pending["players"][1]["submitted"])
        self.assertEqual(pending["battle"], room["battle"])
        self.assertNotIn("pending", pending)
        self.stop()
        self.start()
        self.assertEqual(self.ok("alpha", "state"), pending)
        duplicate = self.request("alpha", "action", code=code, round=1, action=action)
        self.assertEqual(duplicate, (409, {"error": "already_submitted"}))
        result = self.ok("bravo", "action", code=code, round=1, action=action)
        self.assertEqual(result["round"], 2)
        self.assertEqual(result["battle"], self.ok("alpha", "state")["battle"])
        self.assertIsNone(self.ok("alpha", "leave", code=code))
        self.assertIsNone(self.ok("bravo", "state"))

    def test_expiry_and_join_limiter(self):
        code = self.ok("alpha", "create")["code"]
        with self.store._connect() as conn:
            conn.execute("UPDATE duo_rooms SET expires_at=0")
        self.assertIsNone(self.ok("alpha", "state"))
        self.assertEqual(self.request("bravo", "join", code=code)[1]["error"], "room_not_found")
        for _ in range(11):
            self.request("bravo", "join", code="bad")
        fresh = self.ok("alpha", "create")["code"]
        self.assertEqual(self.request("bravo", "join", code=fresh)[0], 429)
        self.ok("charlie", "join", code=fresh)
        with self.store._connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM duo_rooms").fetchone()[0], 1)

    def test_complete_run_does_not_replace_solo_save(self):
        account = self.store.authenticate(self.sessions["alpha"])
        saved = {"system": {"trainerId": 25}, "session": {"waveIndex": 78}, "sessionSlotId": 2}
        self.assertEqual(self.store.update_all(account.id, saved)[0], 200)
        room = self.start_battle()
        code = room["code"]
        waves = set()
        for _ in range(80):
            battle = room["battle"]
            waves.add(battle["wave"])
            if battle["phase"] in ("won", "lost"):
                break
            turn = room["round"]
            for seat, user in enumerate(("alpha", "bravo")):
                unit = battle["allies"][seat]
                if battle["phase"] == "reward":
                    action = {"upgrade": "power"}
                elif not unit["hp"]:
                    action = {"move": "cheer"}
                else:
                    action = {
                        "move": "attack" if unit["cooldown"] else "skill",
                        "target": 0 if battle["enemies"][0]["hp"] else 1,
                    }
                room = self.ok(user, "action", code=code, round=turn, action=action)
        self.assertEqual(waves, {1, 2, 3, 4, 5})
        self.assertEqual(room["battle"]["phase"], "won")
        self.ok("bravo", "leave", code=code)
        self.ok("bravo", "create")
        self.assertEqual(self.ok("alpha", "state")["battle"], room["battle"])
        self.assertEqual(self.request("charlie", "join", code=code)[0], 409)
        self.ok("alpha", "leave", code=code)
        self.assertIsNone(self.ok("alpha", "state"))
        self.assertEqual(json.loads(self.store.get_session_save(account.id, 2)[1]), saved["session"])
        self.assertEqual(json.loads(self.store.get_system_save(account.id, "")[1]), saved["system"])
