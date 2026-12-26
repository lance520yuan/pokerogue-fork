"""Deterministic, JSON-serializable two-player expedition rules."""

from __future__ import annotations

from typing import NamedTuple


class Partner(NamedTuple):
    forms: tuple[tuple[int, str], ...]
    hp: int
    power: int
    skill: str
    hint: str
    percent: int


PARTNERS = {
    1: Partner(((1, "妙蛙种子"), (2, "妙蛙草"), (3, "妙蛙花")),
               110, 21, "汲取", "造成 160% 伤害，回复自身 25% 生命", 160),
    4: Partner(((4, "小火龙"), (5, "火恐龙"), (6, "喷火龙")),
               100, 23, "烈焰溅射", "造成 175% 伤害，另一敌人受到 60% 伤害", 175),
    7: Partner(((7, "杰尼龟"), (8, "卡咪龟"), (9, "水箭龟")),
               125, 20, "潮汐护盾", "造成 160% 伤害，本回合全队减伤 35%", 160),
    25: Partner(((25, "皮卡丘"), (26, "雷丘")),
                90, 24, "雷霆突袭", "造成 225% 伤害", 225),
    133: Partner(((133, "伊布"), (197, "月亮伊布")),
                 105, 21, "鼓舞", "造成 165% 伤害，存活队员回复 15% 生命", 165),
    280: Partner(((280, "拉鲁拉丝"), (281, "奇鲁莉安"), (282, "沙奈朵")),
                 95, 22, "念力封锁", "造成 170% 伤害，目标本回合无法行动", 170),
}
STARTERS = tuple(PARTNERS)

# Each foe has a species, display name, maximum HP and base damage.
WAVES = (
    ("林间初试", (16, "波波", 58, 11), (19, "小拉达", 66, 12)),
    ("岩窟回声", (41, "超音蝠", 95, 17), (95, "大岩蛇", 115, 19)),
    ("深海潮汐", (130, "暴鲤龙", 150, 27), (350, "美纳斯", 160, 24)),
    ("双龙山巅", (445, "烈咬陆鲨", 202, 34), (373, "暴飞龙", 212, 34)),
    ("海陆终战", (383, "固拉多", 280, 46), (382, "盖欧卡", 290, 45)),
)

UPGRADES = {
    "power": ("强攻", "攻击力 +6"),
    "health": ("坚韧", "生命上限 +35，回复 35 点"),
    "regen": ("新芽", "每回合结束回复 6 点生命"),
    "armor": ("硬壳", "每次受击少受 5 点伤害"),
}


def _partner(starter: int) -> dict:
    spec = PARTNERS[starter]
    return dict(starter=starter, species=starter, name=spec.forms[0][1],
                hp=spec.hp, maxHp=spec.hp, power=spec.power, skill=spec.skill,
                skillHint=spec.hint, cooldown=0, armor=0, regen=0)


def _intent(battle: dict) -> None:
    """Alternate split attacks and focus fire. Telegraph the final damage before commands."""
    turn = battle["turn"]
    for index, enemy in enumerate(battle["enemies"]):
        target = ((turn - 1) // 2 + (index if turn % 2 else 0)) % 2
        if battle["allies"][target]["hp"] == 0:
            target = 1 - target
        enemy["target"] = target
        base = WAVES[battle["wave"] - 1][index + 1][3]
        enemy["power"] = max(1, base + (turn - 1) * 2 - battle["allies"][target]["armor"])


def _start_wave(battle: dict) -> None:
    name, *foes = WAVES[battle["wave"] - 1]
    enemies = [dict(species=species, name=label, hp=hp, maxHp=hp) for species, label, hp, _ in foes]
    battle.update(phase="battle", turn=1, waveName=name, enemies=enemies, upgrades=[])
    _intent(battle)
    battle["log"].append(f"第 {battle['wave']} 关 · {name}")


def new_battle(starters: list[int]) -> dict:
    if len(starters) != 2 or any(type(s) is not int or s not in PARTNERS for s in starters):
        raise ValueError("invalid_starter")
    battle = dict(wave=1, allies=[_partner(s) for s in starters], log=[])
    _start_wave(battle)
    return battle


def validate_action(battle: dict, seat: int, action: dict) -> None:
    """Validate against the same snapshot for both seats, including duplicate submissions."""
    if type(seat) is not int or seat not in (0, 1) or not isinstance(action, dict):
        raise ValueError("invalid_action")
    if battle["phase"] == "reward":
        if set(action) == {"upgrade"} and any(item["id"] == action["upgrade"] for item in battle["upgrades"]):
            return
        raise ValueError("invalid_action")

    if battle["phase"] != "battle" or action.keys() - {"move", "target"}:
        raise ValueError("invalid_action")
    unit = battle["allies"][seat]
    move = action.get("move")
    target = action.get("target")
    if "target" in action and (type(target) is not int or target not in (0, 1)):
        raise ValueError("invalid_action")
    if unit["hp"] == 0:
        if move != "cheer":
            raise ValueError("invalid_action")
    elif move in ("attack", "skill"):
        if target is None or battle["enemies"][target]["hp"] == 0 or (move == "skill" and unit["cooldown"]):
            raise ValueError("invalid_action")
    elif move not in ("guard", "aid"):
        raise ValueError("invalid_action")


def _upgrade(battle: dict, actions: list[dict]) -> None:
    battle["wave"] += 1
    for seat, (unit, action) in enumerate(zip(battle["allies"], actions)):
        choice = action["upgrade"]
        if choice == "power":
            unit["power"] += 6
        elif choice == "health":
            unit["maxHp"] += 35
            unit["hp"] += 35
        elif choice == "regen":
            unit["regen"] += 6
        elif choice == "armor":
            unit["armor"] += 5
        forms = PARTNERS[unit["starter"]].forms
        species, name = forms[min(battle["wave"] // 2, len(forms) - 1)]
        message = f"{seat + 1}P 获得{UPGRADES[choice][0]}"
        if species != unit["species"]:
            message += f"，进化为{name}"
        unit.update(species=species, name=name, cooldown=0)
        unit["power"] += 4
        unit["maxHp"] += 15
        unit["hp"] = min(unit["maxHp"], unit["hp"] + unit["maxHp"] * 40 // 100)
        battle["log"].append(message)
    _start_wave(battle)


def _heal(unit: dict, amount: int) -> int:
    healed = min(amount, unit["maxHp"] - unit["hp"])
    unit["hp"] += healed
    return healed


def _fight(battle: dict, actions: list[dict]) -> None:
    allies, enemies, log = battle["allies"], battle["enemies"], battle["log"]
    moves = [action["move"] for action in actions]
    shield = False
    stunned = set()
    for seat, (unit, action) in enumerate(zip(allies, actions)):
        unit["cooldown"] = max(0, unit["cooldown"] - 1)
        move = action["move"]
        actor = f"{seat + 1}P {unit['name']}"
        if move == "guard":
            log.append(f"{actor} 守住！")
            continue
        if move == "aid":
            partner = allies[1 - seat]
            amount = _heal(partner, partner["maxHp"] * 35 // 100)
            log.append(f"{actor} 支援队友 +{amount}")
            continue
        if move == "cheer":
            log.append(f"{actor} 助威，队友伤害 +50%")
            continue

        target = action["target"]
        if enemies[target]["hp"] == 0:
            target = 1 - target
        foe = enemies[target]
        if not foe["hp"]:
            continue
        power = unit["power"] * 3 // 2 if moves[1 - seat] == "cheer" else unit["power"]
        damage = power
        extra = ""
        if move == "skill":
            unit["cooldown"] = 2
            starter = unit["starter"]
            damage = power * PARTNERS[starter].percent // 100
            if starter == 1:
                extra = f"，回复 +{_heal(unit, unit['maxHp'] // 4)}"
            elif starter == 4:
                other = enemies[1 - target]
                if other["hp"]:
                    splash = min(other["hp"], power * 60 // 100)
                    other["hp"] -= splash
                    extra = f"，溅射 -{splash}"
            elif starter == 7:
                shield = True
            elif starter == 133:
                for ally in allies:
                    if ally["hp"]:
                        _heal(ally, ally["maxHp"] * 15 // 100)
            elif starter == 280:
                stunned.add(target)
        damage = min(foe["hp"], damage)
        foe["hp"] -= damage
        label = unit["skill"] if move == "skill" else "攻击"
        log.append(f"{actor} {label} → {foe['name']} -{damage}{extra}")

    # Enemies keep the announced target even if the first hit knocked that player out.
    for index, enemy in enumerate(enemies):
        target = enemy["target"]
        victim = allies[target]
        if not enemy["hp"] or not victim["hp"] or index in stunned:
            continue
        damage = enemy["power"]
        if moves[target] == "guard":
            damage //= 5
        if shield:
            damage = damage * 65 // 100
        damage = min(victim["hp"], max(1, damage))
        victim["hp"] -= damage
        log.append(f"{enemy['name']} → {target + 1}P -{damage}" + ("，倒下了！" if not victim["hp"] else ""))
    for ally in allies:
        if ally["hp"]:
            _heal(ally, ally["regen"])

    if not any(ally["hp"] for ally in allies):
        battle["phase"] = "lost"
        log.append("队伍全员倒下，挑战结束。")
    elif not any(foe["hp"] for foe in enemies):
        if battle["wave"] == len(WAVES):
            battle["phase"] = "won"
            log.append("五关全胜，双打通关！")
        else:
            battle["phase"] = "reward"
            choices = ("power", "health", "regen" if battle["wave"] % 2 else "armor")
            battle["upgrades"] = [dict(id=k, name=UPGRADES[k][0], description=UPGRADES[k][1]) for k in choices]
            log.append("选择强化，下一关全队回复 40% 生命。")
    else:
        battle["turn"] += 1
        _intent(battle)


def resolve(battle: dict, actions: list[dict]) -> None:
    """Commit one complete round, never partially applying an invalid pair of commands."""
    if len(actions) != 2:
        raise ValueError("invalid_action")
    for seat, action in enumerate(actions):
        validate_action(battle, seat, action)
    battle["log"] = []
    if battle["phase"] == "reward":
        _upgrade(battle, actions)
    else:
        _fight(battle, actions)
