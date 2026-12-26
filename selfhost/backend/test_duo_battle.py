"""Rules, progression and persistence tests for the shared double battle."""

import itertools
import json
import unittest

from duo_battle import STARTERS, new_battle, resolve, validate_action


def hit(index: int, move: str = "attack") -> dict:
    return {"move": move, "target": index}


def play_turn(battle: dict, use_skills: bool = True) -> None:
    if battle["phase"] == "reward":
        resolve(battle, [{"upgrade": "power"}] * 2)
        return
    target = next(i for i, enemy in enumerate(battle["enemies"]) if enemy["hp"])
    actions = []
    for ally in battle["allies"]:
        if not ally["hp"]:
            actions.append({"move": "cheer"})
        elif use_skills and not ally["cooldown"]:
            actions.append(hit(target, "skill"))
        else:
            actions.append(hit(target))
    resolve(battle, actions)


class DuoBattleTest(unittest.TestCase):
    def test_every_pair_can_finish_through_json_snapshots(self) -> None:
        for starters in itertools.product(STARTERS, repeat=2):
            with self.subTest(starters=starters):
                battle = new_battle(list(starters))
                rewards = []
                for _ in range(40):
                    if battle["phase"] in ("won", "lost"):
                        break
                    if battle["phase"] == "reward":
                        rewards.append(battle["wave"])
                        self.assertEqual(len(battle["upgrades"]), 3)
                    play_turn(battle)
                    battle = json.loads(json.dumps(battle))
                    for unit in battle["allies"] + battle["enemies"]:
                        self.assertTrue(0 <= unit["hp"] <= unit["maxHp"])
                self.assertEqual(rewards, [1, 2, 3, 4])
                self.assertEqual((battle["wave"], battle["phase"]), (5, "won"))
                with self.assertRaisesRegex(ValueError, "invalid_action"):
                    resolve(battle, [hit(0)] * 2)

    def test_basic_attacks_alone_can_lose(self) -> None:
        battle = new_battle([4, 25])
        for _ in range(40):
            if battle["phase"] in ("won", "lost"):
                break
            play_turn(battle, use_skills=False)
        self.assertEqual(battle["phase"], "lost")
        self.assertEqual([u["hp"] for u in battle["allies"]], [0, 0])
        with self.assertRaisesRegex(ValueError, "invalid_action"):
            resolve(battle, [{"move": "cheer"}] * 2)

    def test_invalid_second_action_never_applies_first(self) -> None:
        battle = new_battle([1, 7])
        before = json.loads(json.dumps(battle))
        for bad in (None, [], {}, {"move": "attack"}, hit(-1), hit(2), hit(True), hit(0.5),
                    {"move": "cheer"}, {"move": "guard", "power": 999}, {"upgrade": "health"}):
            with self.subTest(action=bad):
                with self.assertRaisesRegex(ValueError, "invalid_action"):
                    resolve(battle, [hit(0), bad])
                self.assertEqual(battle, before)
        for starters in ([True, 4], [1], [1, 4, 7], [25, 99]):
            with self.assertRaisesRegex(ValueError, "invalid_starter"):
                new_battle(starters)

    def test_retarget_if_teammate_defeated_selected_enemy(self) -> None:
        battle = new_battle([4, 25])
        left, right = battle["enemies"]
        left["hp"] = 1
        resolve(battle, [hit(0), hit(0)])
        self.assertEqual(left["hp"], 0)
        self.assertEqual(right["hp"], right["maxHp"] - battle["allies"][1]["power"])
        with self.assertRaisesRegex(ValueError, "invalid_action"):
            validate_action(battle, 0, hit(0))

    def test_telegraph_guard_stun_and_cooldown(self) -> None:
        battle = new_battle([280, 7])
        first, second = battle["allies"]
        self.assertEqual([e["target"] for e in battle["enemies"]], [0, 1])
        incoming = battle["enemies"][1]["power"]
        resolve(battle, [hit(0, "skill"), {"move": "guard"}])
        self.assertEqual(first["hp"], first["maxHp"])
        self.assertEqual(second["hp"], second["maxHp"] - incoming // 5)
        for remaining in (2, 1):
            self.assertEqual(first["cooldown"], remaining)
            with self.assertRaisesRegex(ValueError, "invalid_action"):
                validate_action(battle, 0, hit(0, "skill"))
            resolve(battle, [{"move": "guard"}] * 2)
        validate_action(battle, 0, hit(0, "skill"))

    def test_fainted_player_contributes_and_can_be_revived(self) -> None:
        for fainted in (0, 1):
            with self.subTest(fainted=fainted):
                battle = new_battle([4, 25])
                unit = battle["allies"][fainted]
                unit["hp"] = 1
                resolve(battle, [hit(0), hit(1)])
                self.assertEqual(unit["hp"], 0)
                self.assertEqual([e["target"] for e in battle["enemies"]], [1 - fainted] * 2)
                with self.assertRaisesRegex(ValueError, "invalid_action"):
                    validate_action(battle, fainted, hit(1))
                actions = [hit(0), hit(0)]
                actions[fainted] = {"move": "cheer"}
                before = battle["enemies"][0]["hp"]
                resolve(battle, actions)
                bonus_hit = battle["allies"][1 - fainted]["power"] * 3 // 2
                self.assertEqual(battle["enemies"][0]["hp"], max(0, before - bonus_hit))
                actions[1 - fainted] = {"move": "aid"}
                resolve(battle, actions)
                self.assertEqual(unit["hp"], unit["maxHp"] * 35 // 100)
                validate_action(battle, fainted, hit(1))

    def test_upgrades_are_individual_and_evolution_is_persistent(self) -> None:
        battle = new_battle([4, 7])
        first, second = battle["allies"]
        for _ in range(8):
            if battle["phase"] == "reward":
                break
            play_turn(battle)
        self.assertEqual(battle["phase"], "reward")
        for bad in (hit(0), {"upgrade": "armor"}, {"upgrade": "regen", "move": "attack"}):
            with self.assertRaisesRegex(ValueError, "invalid_action"):
                validate_action(battle, 1, bad)
        first["hp"] = 0
        resolve(battle, [{"upgrade": "regen"}, {"upgrade": "health"}])
        self.assertEqual((first["regen"], second["regen"]), (6, 0))
        self.assertEqual((first["species"], second["species"]), (5, 8))
        self.assertEqual((first["maxHp"], second["maxHp"]), (115, 175))
        self.assertEqual(first["hp"], 46)
        self.assertEqual((battle["wave"], battle["turn"]), (2, 1))
        for _ in range(20):
            if battle["wave"] == 4:
                break
            play_turn(battle)
        self.assertEqual((first["species"], second["species"]), (6, 9))
        self.assertEqual(first["regen"], 6)
