"""Player-versus-player rules, draft, simultaneous outcomes and JSON recovery."""

import json
import unittest
from unittest.mock import patch

from duel_battle import (
    DEFAULT_STARTERS, SPECIES, new_battle, resolve, roll_items, validate_action, validate_items, validate_team,
)

ATTACK = {"move": "attack"}
SKILL = {"move": "skill"}
GUARD = {"move": "guard"}


class DuelBattleTest(unittest.TestCase):
    def test_starter_validation(self):
        for bad in ([], [True], [4.0], ["4"], [None], [1, 1], [3], [99999], [[1]], list(DEFAULT_STARTERS)[:7]):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "invalid_team"):
                validate_team(bad)
        validate_team([1, 4, 7, 25, 133, 2037])
        self.assertTrue(DEFAULT_STARTERS.issubset(SPECIES))

    @patch("duel_battle.secrets.choice", side_effect=lambda choices: choices[0])
    def test_all_starters_roll_three_unique_items_and_always_offer_general_item(self, _choice):
        for species in SPECIES:
            with self.subTest(species=species):
                choices, = roll_items([species])
                self.assertEqual(len(choices), 3)
                self.assertEqual(len({item["id"] for item in choices}), 3)
                self.assertEqual(choices[-1]["kind"], "held")
                for item in choices:
                    battle = new_battle([[species], [4]], [[item["id"]], ["band"]])
                    unit = battle["teams"][0][0]
                    self.assertEqual(unit["item"], item)
                    self.assertTrue(unit["sprite"])
                    self.assertTrue(unit["element"])
                    self.assertTrue(84 <= unit["hp"] <= 142)

    @patch("duel_battle.secrets.choice", side_effect=lambda choices: choices[-1])
    def test_evolved_forms_change_stats_and_matchups(self, _choice):
        for choices in roll_items([4, 7, 1]):
            self.assertEqual([item["kind"] for item in choices], ["mega", "gigantamax", "held"])
        teams = [[4, 7], [7, 4]]
        battle = new_battle(teams, [
            ["mega:6-mega-x", "gigantamax:9-gigantamax"],
            ["gigantamax:9-gigantamax", "mega:6-mega-y"],
        ])
        first, second = battle["teams"]
        self.assertEqual(first[0]["sprite"], "6-mega-x")
        self.assertEqual(first[0]["element"], "火/龙")
        self.assertEqual(second[1]["element"], "火/飞行")
        self.assertEqual(first[1]["name"], "超极巨水箭龟")
        self.assertGreater(first[1]["hp"], 116)
        self.assertEqual(second[0]["skillDamage"], int(second[0]["power"] * 1.5))
        resolve(battle, [SKILL, {"move": "switch", "index": 1}])
        self.assertEqual(second[0]["hp"], second[0]["maxHp"])
        self.assertLess(second[1]["hp"], second[1]["maxHp"])

    def test_item_compatibility_count_and_budget(self):
        for picks in (["mega:6-mega-y", "mega:9-mega"], ["gigantamax:6-gigantamax", "gigantamax:9-gigantamax"],
                      ["band", "mega:6-mega-x"], ["band"], ["unknown", "band"], ["", []], None):
            with self.subTest(picks=picks), self.assertRaisesRegex(ValueError, "invalid_item"):
                validate_items([4, 7], picks)
        with self.assertRaises(ValueError):
            new_battle([[4, 7], [1]], [["mega:6-mega-x", "mega:9-mega"], ["vest"]])

    def test_held_item_effects_and_one_use_berry(self):
        battle = new_battle([[4, 1, 7], [7, 4, 1]], [["orb", "claw", "band"], ["helmet", "vest", "berry"]])
        first, second = battle["teams"]
        base = new_battle([[4, 1, 7], [7, 4, 1]])["teams"]
        self.assertEqual(first[0]["skillDamage"], base[0][0]["skillDamage"] * 14 // 10 - 6)
        self.assertEqual(first[1]["attackDamage"], first[1]["power"] + 10 - 6)
        self.assertEqual(first[2]["power"], base[0][2]["power"] + 5)
        self.assertEqual(second[1]["maxHp"], base[1][1]["maxHp"] + 25)
        target = second[2]
        target["hp"] = 40
        resolve(battle, [ATTACK, {"move": "switch", "index": 2}])
        self.assertEqual(target["hp"], 40 - first[0]["power"] + 30)
        resolve(battle, [ATTACK, GUARD])
        self.assertEqual(target["hp"], 40 - first[0]["power"] + 30 - first[0]["power"] // 4)

    def test_priority_switch_immunity_and_cooldown(self):
        battle = new_battle([[25, 4], [7, 74]])
        pikachu = battle["teams"][0][0]
        self.assertGreater(pikachu["skillDamage"], pikachu["power"])
        resolve(battle, [SKILL, {"move": "switch", "index": 1}])
        geodude = battle["teams"][1][1]
        self.assertEqual(geodude["hp"], geodude["maxHp"])
        self.assertEqual(pikachu["cooldown"], 2)
        with self.assertRaises(ValueError):
            validate_action(battle, 0, SKILL)
        resolve(battle, [{"move": "switch", "index": 1}, GUARD])
        resolve(battle, [{"move": "switch", "index": 0}, GUARD])
        self.assertEqual(pikachu["cooldown"], 0)
        validate_action(battle, 0, SKILL)

    def test_invalid_pair_does_not_advance_either_player(self):
        battle = new_battle([[1, 4], [1, 4]])
        battle["teams"][1][1]["hp"] = 0
        before = json.dumps(battle)
        for index in (-1, 0, True, 1, 1.0, 2, None):
            with self.subTest(index=index), self.assertRaises(ValueError):
                resolve(battle, [SKILL, {"move": "switch", "index": index}])
        for bad in ({"move": "attack", "power": 999}, {"move": []}, {}, None, {"move": "aid"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                resolve(battle, [SKILL, bad])
        self.assertEqual(json.dumps(battle), before)

    def test_simultaneous_knockout_auto_replacement_and_winner(self):
        battle = new_battle([[4, 1], [7, 25]])
        for team in battle["teams"]:
            team[0]["hp"] = 1
        resolve(battle, [ATTACK, ATTACK])
        self.assertEqual(battle["active"], [1, 1])
        battle = json.loads(json.dumps(battle))
        battle["teams"][1][1]["hp"] = 1
        resolve(battle, [ATTACK, ATTACK])
        self.assertEqual((battle["phase"], battle["winner"]), ("won", 0))
        with self.assertRaises(ValueError):
            resolve(battle, [ATTACK, ATTACK])

    def test_six_member_guard_stall_ends_in_draw(self):
        team = [1, 4, 7, 25, 133, 280]
        battle = new_battle([team, team])
        for _ in range(40):
            resolve(battle, [GUARD, GUARD])
            if battle["phase"] != "battle":
                break
        self.assertEqual((battle["phase"], battle["winner"]), ("draw", None))
        self.assertTrue(all(unit["hp"] == 0 for side in battle["teams"] for unit in side))
