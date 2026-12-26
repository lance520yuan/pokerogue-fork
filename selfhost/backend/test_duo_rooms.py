"""HTTP integration coverage for private presets, durable turns, co-op runs and duels."""

from __future__ import annotations

import json
import secrets
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

import duel_battle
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

    def start_duel(self, host, guest):
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.ok("bravo", "join", code=code)
        for user, team in (("alpha", host), ("bravo", guest)):
            draft = self.ok(user, "ready", code=code, team=team)["draft"]
            room = self.ok(user, "equip", code=code, items=self.picks(draft))
        return room

    @staticmethod
    def picks(draft):
        return [next(item["id"] for item in choices if item["kind"] == "held") for choices in draft["offers"]]

    def test_private_team_presets_persist_independently(self):
        for op in ("teams", "save-team", "delete-team"):
            self.assertEqual(self.request(None, op)[0], 401)
        last = {"slot": 0, "name": "上次出战", "team": [4, 7, 1]}
        saved = {"slot": 7, "name": "我的小队", "team": [1, 4, 7, 152, 155, 158]}
        self.assertEqual(self.ok("alpha", "save-team", **saved), {"teams": [saved]})
        self.assertEqual(self.ok("alpha", "save-team", **last), {"teams": [last, saved]})
        self.assertEqual(self.ok("bravo", "teams", username="alpha"), {"teams": []})
        self.assertEqual(self.ok("bravo", "delete-team", slot=7), {"teams": []})
        self.stop()
        self.start()
        self.assertEqual(self.ok("alpha", "teams"), {"teams": [last, saved]})
        updated = {"slot": 0, "name": "上次出战", "team": [7]}
        self.assertEqual(self.ok("alpha", "save-team", **updated), {"teams": [updated, saved]})
        self.assertEqual(self.ok("alpha", "delete-team", slot=7), {"teams": [updated]})
        self.assertEqual(self.ok("alpha", "delete-team", slot=7), {"teams": [updated]})
        account = self.store.authenticate(self.sessions["alpha"])
        self.assertEqual(self.store.get_system_save(account.id, "")[0], 404)
        self.assertIsNone(self.ok("alpha", "state"))
        with self.store._connect() as conn:
            conn.execute("DELETE FROM accounts WHERE id = ?", (account.id,))
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM team_presets").fetchone()[0], 0)

    def test_team_validation_and_cloud_unlocks(self):
        for slot in (None, -1, 8, True, "2"):
            self.assertEqual(self.request("alpha", "delete-team", slot=slot), (400, {"error": "invalid_slot"}))
        for name in (None, "   ", "x" * 21, "a\nb"):
            response = self.request("alpha", "save-team", slot=1, name=name, team=[1])
            self.assertEqual(response, (400, {"error": "invalid_name"}))
        for team in (None, [], [True], [1, 1], [2], ["4"], [1, 4, 7, 152, 155, 158, 252]):
            response = self.request("alpha", "save-team", slot=1, name="test", team=team)
            self.assertEqual(response, (400, {"error": "invalid_team"}))

        preset = {"name": "伙伴", "slot": 2, "team": [133, 172, 214, 127]}
        locked = (403, {"error": "locked_starter"})
        self.assertEqual(self.request("alpha", "save-team", **preset), locked)
        account = self.store.authenticate(self.sessions["alpha"])
        system = {
            "dexData": {"133": {"caughtAttr": "4294967296"}, "172": {"caughtAttr": 255}},
            "dreamPartnerId": 214,
            "secondDreamPartnerId": 127,
        }
        with self.store._connect() as conn:
            conn.execute(
                "INSERT INTO system_saves (account_id, data, updated_at) VALUES (?, ?, 0)",
                (account.id, json.dumps(system)),
            )
        self.assertEqual(self.ok("alpha", "save-team", **preset), {"teams": [preset]})
        self.assertEqual(self.request("bravo", "save-team", **preset), locked)
        # Readiness checks current unlocks even when a previously legal team is still saved.
        code = self.ok("alpha", "create", mode="duel")["code"]
        system["dexData"]["133"]["caughtAttr"] = "0"
        self.assertEqual(self.store.update_system_save(account.id, "", json.dumps(system))[0], 200)
        self.assertEqual(self.request("alpha", "ready", code=code, team=preset["team"]), locked)
        self.assertEqual(self.ok("alpha", "teams"), {"teams": [preset]})
        self.assertFalse(self.ok("alpha", "state")["players"][0]["ready"])
        self.assertEqual(json.loads(self.store.get_system_save(account.id, "")[1]), system)

    def test_duel_hides_teams_and_pending_orders_across_restart(self):
        self.assertEqual(self.request("alpha", "create", mode="invalid"), (400, {"error": "invalid_mode"}))
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.assertEqual(self.request("alpha", "ready", code=code, starter=4)[0], 400)
        self.assertEqual(self.request("alpha", "equip", code=code, items=[])[1]["error"], "not_drafting")
        host = self.ok("alpha", "ready", code=code, team=[7, 4])
        self.assertFalse(host["players"][0]["ready"])
        self.assertEqual(host["draft"]["team"], [7, 4])
        self.assertEqual(len(host["draft"]["offers"]), 2)
        for choices in host["draft"]["offers"]:
            self.assertEqual(len({item["id"] for item in choices}), 3)
        self.stop()
        self.start()
        self.assertEqual(self.ok("alpha", "state"), host)
        self.assertEqual(self.request("alpha", "ready", code=code, team=[1])[1]["error"], "already_ready")
        items = self.picks(host["draft"])
        for bad in (None, [], items[:1], [None] * 2, [items[0], "unavailable"]):
            self.assertEqual(self.request("alpha", "equip", code=code, items=bad), (400, {"error": "invalid_items"}))
        self.assertEqual(self.ok("alpha", "state"), host)
        ready = self.ok("alpha", "equip", code=code, items=items)
        self.assertTrue(ready["players"][0]["ready"])
        self.assertIsNone(ready["battle"])
        self.assertEqual(self.request("alpha", "equip", code=code, items=items)[1]["error"], "already_ready")
        guest = self.ok("bravo", "join", code=code.lower())
        self.assertEqual(guest["mode"], "duel")
        self.assertIsNone(guest["battle"])
        self.assertIsNone(guest["draft"])
        self.assertEqual(
            guest["players"][0], {"starter": None, "username": "alpha", "submitted": False, "ready": True}
        )
        self.assertFalse(guest["players"][1]["ready"])
        self.assertNotIn("team", json.dumps(guest))
        self.assertEqual(self.request("bravo", "ready", code=code, team=[133])[1]["error"], "locked_starter")
        draft = self.ok("bravo", "ready", code=code, team=[1])["draft"]
        self.assertEqual(draft["team"], [1])
        self.assertEqual(self.ok("alpha", "state")["draft"], host["draft"])
        room = self.ok("bravo", "equip", code=code, items=self.picks(draft))
        self.assertIsNone(room["draft"])
        self.assertEqual([p["item"]["id"] for p in room["battle"]["teams"][0]], items)
        self.assertEqual([p["species"] for p in room["battle"]["teams"][0]], [7, 4])
        self.assertEqual(self.request("bravo", "action", code=code, round=1, action={"move": "aid"})[0], 400)
        switch = {"move": "switch", "index": 1}
        self.ok("alpha", "action", code=code, round=1, action=switch)
        self.stop()
        self.start()
        pending = self.ok("bravo", "state")
        self.assertEqual(pending["battle"], room["battle"])
        self.assertTrue(pending["players"][0]["submitted"])
        self.assertNotIn("pending", pending)
        duplicate = self.request("alpha", "action", code=code, round=1, action=switch)
        self.assertEqual(duplicate, (409, {"error": "already_submitted"}))
        result = self.ok("bravo", "action", code=code, round=1, action={"move": "attack"})
        self.assertEqual(result["battle"]["active"][0], 1)
        self.assertEqual(result["round"], 2)
        stale = self.request("alpha", "action", code=code, round=1, action=switch)
        self.assertEqual(stale, (409, {"error": "stale_round"}))

    def test_duel_forfeit_and_independent_exits(self):
        room = self.start_duel([1], [4])
        code = room["code"]
        self.ok("alpha", "action", code=code, round=1, action={"move": "attack"})
        self.assertIsNone(self.ok("bravo", "leave", code=code))
        self.assertIsNone(self.ok("bravo", "state"))
        self.ok("bravo", "create")
        result = self.ok("alpha", "state")
        self.assertEqual(result["battle"]["phase"], "won")
        self.assertEqual(result["battle"]["winner"], 0)
        self.assertFalse(any(player["submitted"] for player in result["players"]))
        self.assertEqual(self.request("charlie", "join", code=code)[0], 409)
        self.assertEqual(self.request("alpha", "action", code=code, round=2, action={"move": "guard"})[0], 409)
        self.assertIsNone(self.ok("alpha", "leave", code=code))
        self.assertEqual(self.request("charlie", "join", code=code)[0], 404)

    def test_transformation_limits_apply_to_each_team(self):
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.ok("bravo", "join", code=code)
        for user in ("alpha", "bravo"):
            draft = self.ok(user, "ready", code=code, team=[1, 4])["draft"]
            offers = [{item["kind"]: item["id"] for item in row} for row in draft["offers"]]
            for family in ("mega", "gigantamax"):
                picks = [row[family] for row in offers]
                result = self.request(user, "equip", code=code, items=picks)
                self.assertEqual(result, (400, {"error": "invalid_items"}))
            # Even an otherwise legal item must have appeared in that fighter's draw.
            missing = "band" if offers[0]["held"] != "band" else "vest"
            result = self.request(user, "equip", code=code, items=[missing, offers[1]["held"]])
            self.assertEqual(result, (400, {"error": "invalid_items"}))
            room = self.ok(user, "equip", code=code, items=[offers[0]["mega"], offers[1]["gigantamax"]])
        for team in room["battle"]["teams"]:
            self.assertEqual([unit["item"]["kind"] for unit in team], ["mega", "gigantamax"])

    def test_complete_duels_and_draw(self):
        for team, expected_phase in (([1], "draw"), ([1, 4], "won")):
            # Both leads must receive identical items to test simultaneous knockouts.
            offers = duel_battle.roll_items(team)
            with patch.object(duel_battle, "roll_items", side_effect=[offers, offers[:1]]):
                room = self.start_duel(team, [1])
            code = room["code"]
            for _ in range(32):
                if room["battle"]["phase"] != "battle":
                    break
                turn = room["round"]
                for user in ("alpha", "bravo"):
                    room = self.ok(user, "action", code=code, round=turn, action={"move": "attack"})
            self.assertEqual(room["battle"]["phase"], expected_phase)
            self.assertEqual(room["battle"]["winner"], None if expected_phase == "draw" else 0)
            self.ok("alpha", "leave", code=code)
            self.assertEqual(self.ok("bravo", "state")["battle"], room["battle"])
            self.ok("bravo", "leave", code=code)

    def test_public_lobbies_expiry_and_host_heartbeat(self):
        self.assertEqual(self.request(None, "lobbies")[0], 401)
        self.assertEqual(self.request("alpha", "create", public=True)[0], 400)
        self.assertEqual(self.request("alpha", "create", mode="duel", public="true")[0], 400)
        self.ok("charlie", "create")
        private = self.ok("bravo", "create", mode="duel")
        self.assertFalse(private["public"])
        self.assertEqual(self.ok("alpha", "lobbies"), {"lobbies": []})
        host = self.ok("alpha", "create", mode="duel", public=True)
        self.assertTrue(host["public"])
        code = host["code"]
        listed = {"lobbies": [{"host": "alpha", "code": code}]}
        self.assertEqual(self.ok("bravo", "lobbies"), listed)
        with self.store._connect() as conn:
            conn.execute("UPDATE duel_listings SET last_seen = 0")
        self.assertEqual(self.ok("bravo", "lobbies"), {"lobbies": []})
        self.assertEqual(self.ok("alpha", "state"), host)
        self.assertEqual(self.ok("bravo", "lobbies"), listed)
        with self.store._connect() as conn:
            conn.execute("UPDATE duo_rooms SET expires_at = 0 WHERE code = ?", (code,))
        self.assertEqual(self.ok("bravo", "lobbies"), {"lobbies": []})
        self.ok("alpha", "create", mode="duel")
        with self.store._connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM duel_listings").fetchone()[0], 0)

    def test_public_race_and_forfeit_never_relist(self):
        code = self.ok("alpha", "create", mode="duel", public=True)["code"]
        draft = self.ok("alpha", "ready", code=code, team=[1])["draft"]
        self.ok("alpha", "equip", code=code, items=self.picks(draft))
        self.assertEqual(self.ok("bravo", "lobbies"), {"lobbies": [{"host": "alpha", "code": code}]})
        with ThreadPoolExecutor(max_workers=2) as pool:
            joins = list(pool.map(lambda user: self.request(user, "join", code=code), ("bravo", "charlie")))
        self.assertCountEqual([status for status, _ in joins], [200, 409])
        self.assertEqual(self.ok("alpha", "lobbies"), {"lobbies": []})
        guest = self.ok("alpha", "state")["players"][1]["username"]
        draft = self.ok(guest, "ready", code=code, team=[7])["draft"]
        self.ok(guest, "equip", code=code, items=self.picks(draft))
        self.ok(guest, "leave", code=code)
        self.assertEqual(self.ok(guest, "lobbies"), {"lobbies": []})
        self.assertEqual(self.ok("alpha", "state")["battle"]["winner"], 0)
        self.assertEqual(self.request(guest, "join", code=code)[0], 409)

    def test_existing_coop_room_without_mode_remains_playable(self):
        room = self.start_battle()
        with self.store._connect() as conn:
            row = conn.execute("SELECT payload FROM duo_rooms").fetchone()
            payload = json.loads(row["payload"])
            payload.pop("mode")
            conn.execute("UPDATE duo_rooms SET payload = ?", (json.dumps(payload),))
        self.assertEqual(self.ok("alpha", "state")["mode"], "coop")
        for user in ("alpha", "bravo"):
            result = self.ok(user, "action", code=room["code"], round=1, action={"move": "guard"})
        self.assertEqual(result["round"], 2)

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
        self.assertEqual(self.request("alpha", "equip", code=code, items=[])[1]["error"], "not_drafting")
        for endpoint in ("ready", "equip", "action", "leave"):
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
