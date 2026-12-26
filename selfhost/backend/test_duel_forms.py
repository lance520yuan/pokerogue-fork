"""HTTP compatibility between starter-only presets and per-member duel evolutions."""

import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import duel_battle
import test_duo_rooms


class DuelFormsTest(unittest.TestCase):
    # Share the isolated server and HTTP helpers without inheriting the co-op tests.
    setUp = test_duo_rooms.DuoRoomsTest.setUp
    start = test_duo_rooms.DuoRoomsTest.start
    stop = test_duo_rooms.DuoRoomsTest.stop
    request = test_duo_rooms.DuoRoomsTest.request
    ok = test_duo_rooms.DuoRoomsTest.ok

    def unlock(self, *species):
        account = self.store.authenticate(self.sessions["alpha"])
        data = {"dexData": {str(s): {"caughtAttr": 255} for s in species}}
        self.assertEqual(self.store.update_system_save(account.id, "", json.dumps(data))[0], 200)

    def start_native(self, *, host=None, guest=None):
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.ok("bravo", "join", code=code)
        for user, options in (("alpha", host), ("bravo", guest)):
            ready = self.ok(user, "ready", code=code, team=[1, 4], forms=[1, 6], **(options or {}))
            self.assertTrue(all("gender" not in player for player in ready["players"]))
            items = test_duo_rooms.DuoRoomsTest.picks(ready["draft"])
            room = self.ok(user, "equip", code=code, items=items)
        return room

    def test_duel_trainers_follow_the_authenticated_seats_on_reconnect(self):
        account = self.store.authenticate(self.sessions["alpha"])
        self.assertEqual(self.store.update_system_save(account.id, "", '{"gender":1}')[0], 200)
        room = self.start_native(host={"gender": 2, "username": "impostor"}, guest={"gender": 1})
        self.assertEqual(room["battle"]["engine"], "native")
        self.assertEqual([(p["username"], p["gender"]) for p in room["players"]], [("alpha", 2), ("bravo", 1)])
        self.stop()
        self.start()
        for user, opponent in (("alpha", ("bravo", 1)), ("bravo", ("alpha", 2))):
            restored = self.ok(user, "state")
            other = restored["players"][1 - restored["seat"]]
            self.assertEqual((other["username"], other["gender"]), opponent)

    def test_only_valid_duel_trainers_are_exposed_and_legacy_clients_use_their_save(self):
        account = self.store.authenticate(self.sessions["bravo"])
        self.assertEqual(self.store.update_system_save(account.id, "", '{"gender":2}')[0], 200)
        room = self.start_native(host={"gender": True, "sprite": "invalid"})
        host, guest = room["players"]
        self.assertNotIn("gender", host)
        self.assertNotIn("sprite", host)
        self.assertEqual(guest["gender"], 2)

    def test_presets_keep_starters_and_restore_duel_choices(self):
        solo = {"slot": 0, "name": "上次出战", "team": [1, 4, 7]}
        duel = {
            "slot": 1, "name": "混编", "team": [1, 4, 7], "forms": [1, 5, 9],
            "moves": [[45, 33, 22, 73], [], [430]],
        }
        self.ok("alpha", "save-team", **solo)
        # Simulate a pre-upgrade database containing the previous solo selection.
        self.stop()
        with self.store._connect() as conn:
            conn.execute("ALTER TABLE team_presets DROP COLUMN duel")
        self.start()
        self.assertEqual(self.ok("alpha", "teams"), {"teams": [solo]})
        self.assertEqual(self.ok("alpha", "save-team", **duel), {"teams": [solo, duel]})
        self.stop()
        self.start()
        self.assertEqual(self.ok("alpha", "teams"), {"teams": [solo, duel]})
        self.assertEqual(self.ok("bravo", "teams"), {"teams": []})
        # An older client replacing a roster must not inherit stale evolution choices.
        replacement = {"slot": 1, "name": "新阵容", "team": [7, 1]}
        self.assertEqual(self.ok("alpha", "save-team", **replacement), {"teams": [solo, replacement]})
        self.assertEqual(self.ok("alpha", "delete-team", slot=1), {"teams": [solo]})

    def test_invalid_choices_never_lock_or_replace_a_team(self):
        self.unlock(25, 172)
        saved = {"slot": 1, "name": "原队伍", "team": [1], "forms": [2]}
        self.ok("alpha", "save-team", **saved)
        code = self.ok("alpha", "create", mode="duel")["code"]
        for team, forms in (
            ([1], None), ([1], True), ([1], 2), ([1], []), ([1], [True]), ([1], ["2"]),
            ([1], [2.0]), ([1], [[2]]), ([1], [99999]), ([1, 4], [2]), ([1], [2, 3]),
            ([4, 7], [9, 6]), ([1, 1], [2, 3]), ([25, 172], [26, 26]), ([6], [6]),
        ):
            with self.subTest(team=team, forms=forms):
                invalid = (400, {"error": "invalid_team"})
                request = {"team": team, "forms": forms}
                self.assertEqual(self.request("alpha", "save-team", slot=1, name="覆盖", **request), invalid)
                self.assertEqual(self.request("alpha", "ready", code=code, **request), invalid)
        self.assertEqual(self.ok("alpha", "teams"), {"teams": [saved]})
        self.assertIsNone(self.ok("alpha", "state")["draft"])
        draft = self.ok("alpha", "ready", code=code, team=[25, 172], forms=[26, 2026])["draft"]
        self.assertEqual(draft["team"], [26, 2026])

    def test_moves_must_match_the_selected_species(self):
        code = self.ok("alpha", "create", mode="duel")["code"]
        bad = (400, {"error": "invalid_team"})
        for options in (
            {"moves": [[10]]},
            *({"forms": [4], "moves": moves} for moves in (
                None, [], [[], []], [10], [[True]], [["10"]], [[10, 10]], [[10, 45, 52, 99, 108]], [[403]],
            )),
        ):
            with self.subTest(options=options):
                saved = self.request("alpha", "save-team", slot=1, name="测试", team=[4], **options)
                self.assertEqual(saved, bad)
                self.assertEqual(self.request("alpha", "ready", code=code, team=[4], **options), bad)
        self.assertEqual(self.ok("alpha", "teams"), {"teams": []})
        # Air Slash is available to Charizard but not its unevolved starter.
        draft = self.ok("alpha", "ready", code=code, team=[4], forms=[6], moves=[[403]])["draft"]
        self.assertEqual(draft["team"], [6])

    def test_unlocks_check_the_starter_and_allow_every_eevee_branch(self):
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.unlock(700)
        locked = (403, {"error": "locked_starter"})
        picks = {"team": [133], "forms": [700]}
        self.assertEqual(self.request("alpha", "save-team", slot=1, name="伊布", **picks), locked)
        self.assertEqual(self.request("alpha", "ready", code=code, **picks), locked)
        self.unlock(133)
        for species in (133, 134, 135, 136, 196, 197, 470, 471, 700):
            with self.subTest(species=species):
                saved = {"team": [133], "forms": [species], "slot": 1, "name": "伊布"}
                self.assertEqual(self.ok("alpha", "save-team", **saved), {"teams": [saved]})
        draft = self.ok("alpha", "ready", code=code, **picks)["draft"]
        self.assertEqual(draft["team"], [700])
        self.assertEqual([item["kind"] for item in draft["offers"][0]], ["held"] * 3)

    def test_transformations_are_limited_to_the_selected_branch(self):
        self.unlock(280)
        code = self.ok("alpha", "create", mode="duel")["code"]
        draft = self.ok("alpha", "ready", code=code, team=[280], forms=[475])["draft"]
        stones = [item["id"] for item in draft["offers"][0] if item["kind"] == "mega"]
        self.assertEqual(stones, ["mega:475-mega"])
        invalid = self.request("alpha", "equip", code=code, items=["mega:282-mega"])
        self.assertEqual(invalid, (400, {"error": "invalid_items"}))
        self.ok("alpha", "equip", code=code, items=stones)
        self.ok("bravo", "join", code=code)
        draft = self.ok("bravo", "ready", code=code, team=[4], forms=[4])["draft"]
        self.assertEqual([item["kind"] for item in draft["offers"][0]], ["held"] * 3)
        room = self.ok("bravo", "equip", code=code, items=[draft["offers"][0][0]["id"]])
        self.assertIsNotNone(room["battle"])

    def test_alternate_branches_use_their_own_transformations_and_species_limit(self):
        self.unlock(891, 25, 172)
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.assertEqual(
            self.request("alpha", "ready", code=code, team=[25, 172], forms=[25, 1002501]),
            (400, {"error": "invalid_team"}),
        )
        draft = self.ok("alpha", "ready", code=code, team=[891], forms=[1089201])["draft"]
        self.assertEqual(draft["team"], [1089201])
        self.assertEqual([i["sprite"] for i in draft["offers"][0] if i["kind"] == "gigantamax"],
                         ["892-gigantamax-rapid"])
        wrong = self.request("alpha", "equip", code=code, items=["gigantamax:892-gigantamax-single"])
        self.assertEqual(wrong, (400, {"error": "invalid_items"}))

    def test_native_teams_each_get_one_mega_and_one_gigantamax(self):
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.ok("bravo", "join", code=code)
        for user in ("alpha", "bravo"):
            draft = self.ok(user, "ready", code=code, team=[1, 4], forms=[3, 6])["draft"]
            options = [{item["kind"]: item["id"] for item in row} for row in draft["offers"]]
            for kind in ("mega", "gigantamax"):
                invalid = self.request(user, "equip", code=code, items=[row[kind] for row in options])
                self.assertEqual(invalid, (400, {"error": "invalid_items"}))
            room = self.ok(user, "equip", code=code, items=[options[0]["mega"], options[1]["gigantamax"]])
        for roster in room["battle"]["rosters"]:
            self.assertEqual([unit["item"]["kind"] for unit in roster], ["mega", "gigantamax"])

    def test_legacy_draft_and_evolved_opponent_survive_restart_and_launch(self):
        code = self.ok("alpha", "create", mode="duel")["code"]
        legacy = self.ok("alpha", "ready", code=code, team=[4])["draft"]
        stone = next(item["id"] for item in legacy["offers"][0] if item["kind"] == "mega")
        self.assertTrue(stone.startswith("mega:6-"))
        self.assertIsNone(self.ok("bravo", "join", code=code)["draft"])
        choices = {"team": [1, 4, 7], "forms": [1, 5, 9], "moves": [[45, 33, 22, 73], [], [430]]}
        draft = self.ok("bravo", "ready", code=code, **choices)["draft"]
        self.assertEqual(draft["team"], [1, 5, 9])
        first, middle, last = draft["offers"]
        self.assertTrue(all(item["kind"] == "held" for item in first + middle))
        mushroom = next(item["id"] for item in last if item["kind"] == "gigantamax")
        self.assertEqual(mushroom, "gigantamax:9-gigantamax")
        self.stop()
        self.start()
        self.assertEqual(self.ok("alpha", "state")["draft"], legacy)
        self.assertEqual(self.ok("bravo", "state")["draft"], draft)
        self.ok("alpha", "equip", code=code, items=[stone])
        room = self.ok("bravo", "equip", code=code, items=[first[0]["id"], middle[0]["id"], mushroom])
        battle = room["battle"]
        self.assertEqual(battle["engine"], "native")
        self.assertEqual(len(battle["seed"]), 24)
        self.assertEqual((battle["turn"], battle["history"], battle["winner"]), (1, [], None))
        host, guest = battle["rosters"]
        self.assertEqual([entry["species"] for entry in host], [6])
        self.assertEqual(host[0]["item"]["id"], stone)
        self.assertEqual(host[0]["moves"], [])
        self.assertEqual([entry["species"] for entry in guest], choices["forms"])
        self.assertEqual([entry["moves"] for entry in guest], choices["moves"])
        self.assertEqual([entry["item"]["id"] for entry in guest], [first[0]["id"], middle[0]["id"], mushroom])
        self.assertEqual(self.ok("alpha", "state")["battle"], battle)

    def test_mixed_match_converts_each_legacy_held_item_on_launch_only(self):
        code = self.ok("alpha", "create", mode="duel")["code"]
        self.ok("bravo", "join", code=code)
        host = self.ok("alpha", "ready", code=code, team=[1], forms=[1])["draft"]
        team = [1, 4, 7, 152, 155, 158]
        legacy = ["band", "vest", "claw", "orb", "helmet", "berry"]
        targets = ["kings_rock", "focus_band", "quick_claw", "shell_bell", "leftovers", "sitrus"]
        offers = duel_battle.roll_items(team)
        for options, key in zip(offers, legacy):
            if not any(item["id"] == key for item in options):
                options[-1] = {"kind": "held", "id": key}
        with patch.object(duel_battle, "roll_items", return_value=offers):
            self.ok("bravo", "ready", code=code, team=team)
        waiting = self.ok("bravo", "equip", code=code, items=legacy)
        self.assertEqual(waiting["draft"]["offers"], offers)
        battle = self.ok("alpha", "equip", code=code, items=[host["offers"][0][0]["id"]])["battle"]
        items = [fighter["item"] for fighter in battle["rosters"][1]]
        self.assertEqual([item["id"] for item in items], targets)
        self.assertEqual([item["name"] for item in items], ["王者之证", "气势头带", "先制之爪", "贝壳之铃", "吃剩的东西", "文柚果"])

    def test_native_input_validation_pending_privacy_and_reconnect(self):
        room = self.start_native()
        code = room["code"]
        host = {"move": "switch", "index": 1, "state": "ab09dE"}
        guest = {"move": "fight", "index": 3, "state": "ab09dE"}
        invalid = (
            None, {}, {"move": "fight", "index": 1}, {**host, "extra": True},
            *({**host, "state": state} for state in (None, 1, "", "abc\n", "xyz", "a" * 33)),
            *({"move": move, "index": index, "state": "f"} for move, index in (
                ("fight", -1), ("fight", 4), ("fight", True), ("fight", 1.0), ("switch", 0),
                ("switch", 6), ("auto", 1), ("finish", 3), ("attack", 0), ([], 0),
            )),
        )
        for action in invalid:
            with self.subTest(action=action):
                result = self.request("alpha", "action", code=code, round=1, action=action)
                self.assertEqual(result, (400, {"error": "invalid_action"}))
        self.ok("bravo", "action", code=code, round=1, action=guest)
        self.stop()
        self.start()
        pending = self.ok("alpha", "state")
        self.assertEqual(pending["battle"], room["battle"])
        self.assertTrue(pending["players"][1]["submitted"])
        self.assertNotIn(guest["state"], json.dumps(pending))
        duplicate = self.request("bravo", "action", code=code, round=1, action=guest)
        self.assertEqual(duplicate, (409, {"error": "already_submitted"}))
        room = self.ok("alpha", "action", code=code, round=1, action=host)
        self.assertEqual(room["battle"]["history"], [[host, guest]])
        stale = self.request("alpha", "action", code=code, round=1, action=host)
        self.assertEqual(stale, (409, {"error": "stale_round"}))
        auto = {"move": "auto", "index": 0, "state": "f" * 32}
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(
                lambda user: self.ok(user, "action", code=code, round=2, action=auto), ("alpha", "bravo")
            ))
        self.assertCountEqual([result["round"] for result in results], [2, 3])
        self.stop()
        self.start()
        current = self.ok("bravo", "state")
        self.assertEqual(current["battle"]["history"], [[host, guest], [auto, auto]])
        self.assertEqual(current["battle"]["turn"], 3)
        self.assertEqual(current["battle"]["seed"], room["battle"]["seed"])
        self.assertFalse(any(player["submitted"] for player in current["players"]))
        self.assertEqual(self.ok("alpha", "state")["battle"], current["battle"])

    def test_native_finish_requires_matching_results_and_state(self):
        fight = {"move": "fight", "index": 0, "state": "abc"}
        win = {"move": "finish", "index": 1, "state": "abc"}
        lose = {**win, "index": 0}
        draw = {**win, "index": 2}
        for host, guest, winner, desync in (
            (win, win, 1, False), (lose, lose, 0, False), (draw, draw, None, False),
            (win, lose, None, True), (win, fight, None, True), (fight, win, None, True),
            (fight, {**fight, "state": "def"}, None, True), (win, {**win, "state": "def"}, None, True),
        ):
            with self.subTest(host=host, guest=guest):
                code = self.start_native()["code"]
                waiting = self.ok("alpha", "action", code=code, round=1, action=host)
                self.assertEqual(waiting["battle"]["phase"], "battle")
                self.assertEqual(waiting["battle"]["history"], [])
                room = self.ok("bravo", "action", code=code, round=1, action=guest)
                result = room["battle"]
                self.assertEqual(result["history"], [[host, guest]])
                self.assertEqual((room["round"], result["turn"]), (2, 2))
                self.assertEqual(result["phase"], "draw" if winner is None else "won")
                self.assertEqual(result["winner"], winner)
                self.assertEqual(result.get("desync", False), desync)
                self.assertEqual(self.request("alpha", "action", code=code, round=2, action=host)[0], 409)
                self.ok("bravo", "leave", code=code)
                self.assertEqual(self.ok("alpha", "state")["battle"], result)
                self.ok("alpha", "leave", code=code)

    def test_native_forfeit_does_not_disclose_the_pending_command(self):
        code = self.start_native()["code"]
        action = {"move": "fight", "index": 2, "state": "abc"}
        self.ok("alpha", "action", code=code, round=1, action=action)
        self.ok("bravo", "leave", code=code)
        room = self.ok("alpha", "state")
        self.assertEqual((room["battle"]["phase"], room["battle"]["winner"]), ("won", 0))
        self.assertEqual(room["battle"]["history"], [])
        self.assertFalse(any(player["submitted"] for player in room["players"]))
