import type { DuoAction, DuoBattle, DuoRequest, DuoRoom, Fighter } from "#api/duo-api";
import { loggedInUser } from "#app/account";
import { openTeamPicker } from "#ui/team-picker";
import { DuelView } from "./duel-view";
import { backdrop, button, el } from "./elements";
import { DuoSprites } from "./sprites";

const starters = [
  [1, "妙蛙种子", "汲取", "吸收生命"],
  [4, "小火龙", "烈焰溅射", "同时打击两处"],
  [7, "杰尼龟", "潮汐护盾", "全队减伤"],
  [25, "皮卡丘", "雷霆突袭", "单体爆发"],
  [133, "伊布", "鼓舞", "全队恢复"],
  [280, "拉鲁拉丝", "念力封锁", "封锁敌人行动"],
] as const;
const arenas = ["plains", "cave", "seabed", "mountain", "end"];

export class DuoView {
  private readonly dialog: HTMLDialogElement;
  private readonly send: (request: DuoRequest) => void;
  private readonly close: () => void;
  private readonly sprites = new DuoSprites();
  private readonly board = el("section", "board");
  private readonly alert = el("div", "notice");
  private readonly prompt = el("div", "popup");
  private target = 0;
  private starter = 0;
  private readonly duel: DuelView;
  private versus = false;

  constructor(dialog: HTMLDialogElement, send: (request: DuoRequest) => void, close: () => void) {
    this.dialog = dialog;
    this.send = send;
    this.close = close;
    this.duel = new DuelView(this.sprites, send, (title, lines) => this.popup(title, lines));
    this.alert.setAttribute("role", "status");
    this.dialog.style.setProperty("--sky", backdrop("space"));
    this.dialog.append(this.board, this.alert, this.prompt);
    this.board.append(this.header(null), el("p", "center", "正在同步房间…"));
  }

  public destroy(): void {
    this.duel.detach();
    this.sprites.destroy();
  }

  public notice(message: string): void {
    this.alert.textContent = message;
  }

  public back(): void {
    if (this.prompt.childElementCount) {
      this.prompt.replaceChildren();
      this.board.inert = false;
    } else {
      this.close();
    }
  }

  public onKey(event: KeyboardEvent): void {
    if (event.target instanceof HTMLInputElement || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const root = this.prompt.childElementCount ? this.prompt : this.board;
    const items = Array.from(root.querySelectorAll<HTMLElement>("button:not(:disabled), input"));
    const selected = document.activeElement instanceof HTMLElement ? items.indexOf(document.activeElement) : -1;
    if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      const step = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1;
      items.at((selected + step) % items.length)?.focus();
    } else if (!event.repeat && event.key.toLowerCase() === "z") {
      items[selected]?.click();
    } else if (!event.repeat && event.key.toLowerCase() === "x") {
      this.back();
    }
  }

  public render(room: DuoRoom | null, previous?: DuoRoom | null): void {
    this.duel.detach();
    const battle = room?.battle;
    const last = previous?.battle;
    if (room) {
      this.versus = room.mode === "duel";
    }
    if (room?.code !== previous?.code) {
      this.starter = 0;
      this.duel.reset();
    }
    if (!room || battle?.phase !== last?.phase) {
      this.prompt.replaceChildren();
      this.board.inert = false;
    }
    this.board.dataset.phase = battle?.phase ?? (room ? "lobby" : "entry");
    this.board.dataset.mode = this.versus ? "duel" : "coop";
    if (battle?.phase !== last?.phase || !room) {
      this.sprites.clear();
    }
    this.board.replaceChildren(this.header(room));
    if (!room) {
      this.entry();
    } else if (!room.battle) {
      this.lobby(room);
    } else if (room.mode === "duel") {
      this.board.append(this.duel.battle(room, room.battle, previous?.mode === "duel" ? previous.battle : null));
    } else if (room.battle.phase === "battle") {
      this.fight(room, room.battle, previous?.mode === "duel" ? null : previous?.battle);
    } else {
      this.intermission(room, room.battle);
    }
  }

  private popup(title: string, lines: string[], confirm?: HTMLButtonElement): void {
    const cancel = button("soft", () => this.back(), confirm ? "取消" : "返回");
    const box = el(
      "section",
      "box",
      el("h2", "", title),
      ...lines.map(text => el("p", "", text)),
      el("div", "actions", cancel),
    );
    if (confirm) {
      box.lastElementChild?.append(confirm);
    }
    this.board.inert = true;
    this.prompt.replaceChildren(box);
    cancel.focus();
  }

  private header(room: DuoRoom | null) {
    const header = el("header", "mast", el("strong", "brand", this.versus ? "双人对战" : "双人闯关"));
    if (!room && loggedInUser?.supportsDuel) {
      const toggle = (versus: boolean) => {
        this.versus = versus;
        this.notice("");
        this.render(null);
      };
      const tabs = el("div", "mode-tabs");
      for (const [versus, label] of [
        [false, "双人闯关"],
        [true, "双人对战"],
      ] as const) {
        const tab = button(versus ? "tab-duel" : "tab-coop", () => toggle(versus), label);
        tab.setAttribute("aria-pressed", String(versus === this.versus));
        tabs.append(tab);
      }
      header.replaceChildren(
        tabs,
        button("soft manage", () => openTeamPicker({ current: [], duel: true }), "常用队伍"),
      );
    }
    if (room) {
      if (room.mode === "duel") {
        header.append(el("span", "progress", room.public ? "公开房间" : "私人房间"));
      } else if (room.battle) {
        header.append(el("span", "progress", `${room.battle.wave} / 5　${room.battle.waveName}`));
      }
      if (!room.battle || ["battle", "reward"].includes(room.battle.phase)) {
        header.append(this.leaveButton(room));
      }
    }
    header.append(button("soft close", this.close, room ? "暂离" : "主菜单"));
    return header;
  }

  private leaveButton(room: DuoRoom): HTMLButtonElement {
    const forfeit = room.mode === "duel" && !!room.battle;
    const label = forfeit ? "认输" : "解散";
    const text = forfeit ? "认输后对方立即获胜。" : "解散后双方都将离开此房间。";
    const confirm = button("hot", () => this.send({ type: "leave", code: room.code }), "确认" + label);
    return button(
      "plain",
      () => this.popup(label + "？", [text, "暂离可保留进度，24 小时内可从主菜单继续。"], confirm),
      label,
    );
  }

  private entry(): void {
    const code = el("input", "invite");
    code.placeholder = "6 位邀请码";
    code.maxLength = 8;
    code.autocomplete = "off";
    code.spellcheck = false;
    code.setAttribute("aria-label", "邀请码");
    const join = () => {
      const value = code.value.replaceAll(/\s/g, "").toUpperCase();
      if (!/^[A-HJ-NP-Z2-9]{6}$/.test(value)) {
        this.notice("请填写完整的 6 位邀请码");
        code.focus();
        return;
      }
      this.send({ type: "join", code: value });
    };
    code.onkeydown = event => {
      if (event.key === "Enter") {
        join();
      }
    };
    const joinRow = el("div", "join", code, button("gold", join, "加入"));
    if (this.versus) {
      const intro = el(
        "div",
        "banner",
        el("div", "rally", this.sprites.add(6), el("b", "plus", "VS"), this.sprites.add(9)),
        el("h1", "", "好友对战"),
        el("p", "", "自由组队 · 抽选道具 · 轮换出战"),
        joinRow,
      );
      this.board.append(el("div", "entry duel-entry", intro, this.duel.directory()));
      return;
    }
    const create = button("hot create", () => this.send({ type: "create" }), "创建房间");
    const banner = el(
      "div",
      "banner",
      el("div", "rally", this.sprites.add(4), el("b", "plus", "+"), this.sprites.add(25)),
      el("h1", "", "并肩出战"),
      el("p", "", "两位训练家 · 五场双打 · 共同通关"),
    );
    const connect = el(
      "section",
      "connect",
      create,
      el("div", "divider", "或加入好友"),
      joinRow,
      el("p", "note", "各选一只搭档，双方出招后结算。", el("br", ""), "进度独立保存，24 小时未操作后过期。"),
    );
    this.board.append(el("div", "entry", banner, connect));
    create.focus({ preventScroll: true });
  }

  private lobby(room: DuoRoom): void {
    const ready = room.players[room.seat]?.starter;
    const copy = button(
      "soft copy",
      async () => {
        try {
          await navigator.clipboard.writeText(room.code);
          copy.textContent = "已复制";
        } catch {
          this.popup("长按复制邀请码", [room.code]);
        }
      },
      "复制",
    );
    const invite = el("div", "room-code", "邀请码", el("strong", "code", room.code), copy);
    if (room.mode === "duel") {
      const players = room.players.map((player, seat) =>
        el(
          "div",
          "person",
          el("b", "", seat === room.seat ? "我" : "对手"),
          el("span", "", player?.username ?? "等待加入"),
          el("small", "", player?.ready ? "已就绪" : ""),
        ),
      );
      this.board.append(this.duel.lobby(room, el("div", "lineup", invite, ...players)));
      return;
    }
    const people = room.players.map((player, seat) =>
      el(
        "div",
        `person ${seat === room.seat ? "mine" : ""}`,
        el("b", "", `${seat + 1}P`),
        el("span", "", player ? player.username + (seat === room.seat ? " · 我" : "") : "等待好友加入"),
        el("small", "", player ? (starters.find(s => s[0] === player.starter)?.[1] ?? "选择中") : ""),
      ),
    );
    const choices = el("div", "starters");
    const description = el("span", "pick-hint");
    const go = button(
      "hot ready",
      () => this.send({ type: "ready", code: room.code, starter: this.starter }),
      "确认出战",
    );
    const select = (id: number) => {
      this.starter = id;
      const chosen = starters.find(item => item[0] === id);
      description.textContent = chosen ? `${chosen[1]} · ${chosen[2]}　${chosen[3]}` : "请选择你的搭档";
      go.disabled = !chosen || !!ready;
      for (const item of choices.querySelectorAll("button")) {
        item.setAttribute("aria-pressed", String(item.dataset.starter === String(id)));
      }
    };
    for (const [id, name, , trait] of starters) {
      const pick = button("starter", () => select(id), this.sprites.add(id), el("b", "", name), el("small", "", trait));
      pick.dataset.starter = String(id);
      pick.disabled = !!ready;
      choices.append(pick);
    }
    select(ready ?? this.starter);
    const footer = el("footer", "pick", description);
    footer.append(ready ? el("b", "wait", "已就绪 · 等待队友") : go);
    this.board.append(el("div", "lobby", el("div", "lineup", invite, ...people), choices, footer));
  }

  private log(battle: DuoBattle): HTMLButtonElement {
    return button("soft log", () => this.popup("上回合战报", battle.log), "战报");
  }

  private fight(room: DuoRoom, battle: DuoBattle, last?: DuoBattle | null): void {
    if (battle.wave !== last?.wave || !battle.enemies[this.target].hp) {
      this.target = battle.enemies[0].hp ? 0 : 1;
    }
    const mine = battle.allies[room.seat];
    const submitted = room.players[room.seat]?.submitted;
    const field = el("div", "field");
    field.style.backgroundImage = backdrop(arenas[battle.wave - 1]);
    const delta = (unit: Fighter, prev?: Fighter) => (last?.wave === battle.wave && prev ? unit.hp - prev.hp : 0);
    for (const [seat, unit] of battle.allies.entries()) {
      const tag = seat === room.seat ? "我" : "队友";
      const label = `${seat + 1}P ${tag}${room.players[seat]?.submitted ? " ✓" : ""}`;
      const ally = el("div", `fighter ally ${seat === room.seat ? "mine" : ""}`);
      this.actor(ally, unit, label, delta(unit, last?.allies[seat]));
      field.append(ally);
    }
    const target = el("strong", "target");
    const focus = (index: number) => {
      this.target = index;
      target.textContent = `目标　${battle.enemies[index].name}`;
      for (const item of field.querySelectorAll("button")) {
        item.setAttribute("aria-pressed", String(item.dataset.target === String(index)));
      }
    };
    for (const [index, unit] of battle.enemies.entries()) {
      const enemy = button("fighter enemy", () => focus(index));
      enemy.dataset.target = String(index);
      enemy.disabled = !unit.hp || !!submitted || !mine.hp;
      this.actor(
        enemy,
        unit,
        unit.hp ? `→ ${unit.target + 1}P　${unit.power} 伤害` : "已击败",
        delta(unit, last?.enemies[index]),
      );
      field.append(enemy);
    }
    focus(this.target);
    const status = el("div", "status", el("b", "turn", `回合 ${battle.turn}`), target, this.log(battle));
    this.board.append(field, status);
    this.commands(room, battle);
  }

  private commands(room: DuoRoom, battle: DuoBattle): void {
    const mine = battle.allies[room.seat];
    const partner = battle.allies[1 - room.seat];
    const controls = el("section", "commands");
    const play = (action: DuoAction) => this.send({ type: "action", code: room.code, round: room.round, action });
    const command = (name: string, title: string, detail: string, click: () => void) => {
      const control = button(`command ${name}`, click, el("b", "", title), el("small", "", detail));
      control.dataset.move = name;
      controls.append(control);
      return control;
    };
    const hint = el("div", "tip");
    if (room.players[room.seat]?.submitted) {
      controls.append(el("strong", "wait", "已出招 · 等待队友"));
      hint.textContent = "两人都出招后自动结算";
    } else if (mine.hp) {
      command("attack", "攻击", `基础伤害 ${mine.power}`, () => play({ move: "attack", target: this.target }));
      const skill = command("skill", mine.skill, mine.cooldown ? `冷却 ${mine.cooldown} 回合` : "专属技能", () =>
        play({ move: "skill", target: this.target }),
      );
      skill.disabled = mine.cooldown > 0;
      command("guard", "守住", "自身减伤 80%", () => play({ move: "guard" }));
      const aid = command("aid", partner.hp ? "支援" : "救起队友", "队友回血 35%", () => play({ move: "aid" }));
      aid.disabled = partner.hp === partner.maxHp;
      hint.textContent = `点选对手切换目标　·　${mine.skill} ${mine.skillHint}`;
    } else {
      command("cheer", "助威", "队友本回合伤害 +50%", () => play({ move: "cheer" }));
      hint.textContent = "搭档倒下了，队友可用支援将其救起";
    }
    this.board.append(controls, hint);
  }

  private actor(node: HTMLElement, unit: Fighter, label: string, change: number): void {
    const hp = el("meter", "");
    hp.min = 0;
    hp.max = unit.maxHp;
    hp.low = unit.maxHp * 0.23;
    hp.high = unit.maxHp * 0.5;
    hp.optimum = unit.maxHp;
    hp.value = unit.hp;
    const stats = el(
      "div",
      "stats",
      el("small", "", label),
      el("b", "", unit.name),
      hp,
      el("span", "", `${unit.hp} / ${unit.maxHp}`),
    );
    node.classList.toggle("fainted", !unit.hp);
    node.dataset.hp = String(unit.hp);
    const actor = el("div", "actor", this.sprites.add(unit.species));
    if (change) {
      actor.append(el("b", change < 0 ? "damage" : "heal", `${change > 0 ? "+" : ""}${change}`));
    }
    node.append(stats, actor);
  }

  private intermission(room: DuoRoom, battle: DuoBattle): void {
    const ended = battle.phase === "won" || battle.phase === "lost";
    const result = battle.phase === "won" ? "五关全胜！" : "挑战结束";
    const title = ended ? result : `第 ${battle.wave} 关通过`;
    const strip = el(
      "div",
      "heroes",
      ...battle.allies.map((ally, seat) =>
        el(
          "div",
          "hero",
          this.sprites.add(ally.species),
          el("b", "", `${seat + 1}P　${ally.name}`),
          el("small", "", room.players[seat]?.username ?? ""),
        ),
      ),
    );
    const heading = el("div", "outcome", el("h1", "", title), strip);
    const panel = el("section", "prizes");
    if (ended) {
      panel.append(
        el("strong", "", `${battle.waveName} · 第 ${battle.turn} 回合`),
        this.log(battle),
        button("hot finish", () => this.send({ type: "leave", code: room.code }), "返回联机大厅"),
      );
    } else {
      panel.append(el("h2", "", "为自己的搭档选择强化"));
      if (room.players[room.seat]?.submitted) {
        panel.append(el("b", "wait", "已选强化 · 等待队友"));
      } else {
        for (const item of battle.upgrades) {
          const pick = button(
            "upgrade",
            () => this.send({ type: "action", code: room.code, round: room.round, action: { upgrade: item.id } }),
            el("b", "", item.name),
            el("span", "", item.description),
          );
          pick.dataset.upgrade = item.id;
          panel.append(pick);
        }
      }
      panel.append(el("small", "", "进入下一关时，全队回复 40% 生命"));
    }
    this.board.append(el("div", "break", heading, panel));
  }
}
