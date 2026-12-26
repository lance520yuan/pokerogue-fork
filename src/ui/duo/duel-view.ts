import {
  type DuelAction,
  type DuelBattle,
  type DuelFighter,
  type DuelItem,
  type DuelRoom,
  type DuoRequest,
  duoApi,
  type NativeBattle,
} from "#api/duo-api";
import { settings } from "#app/global-settings-manager";
import { openTeamPicker } from "#ui/team-picker";
import { backdrop, button, el } from "./elements";
import { duelSpeciesName as speciesName } from "./evolutions";
import type { DuoSprites } from "./sprites";
import "./duel.css";

export class DuelView {
  private readonly sprites: DuoSprites;
  private readonly send: (request: DuoRequest) => void;
  private readonly popup: (title: string, lines: string[]) => void;
  private team: number[] = [];
  private forms: number[] = [];
  private selectedMoves: number[][] = [];
  private items: (DuelItem | undefined)[] = [];
  private focus = 0;
  private refreshTimer = 0;
  private listController?: AbortController;
  private showBench = false;

  constructor(
    sprites: DuoSprites,
    send: (request: DuoRequest) => void,
    popup: (title: string, lines: string[]) => void,
  ) {
    this.sprites = sprites;
    this.send = send;
    this.popup = popup;
  }

  public detach(): void {
    window.clearTimeout(this.refreshTimer);
    this.listController?.abort();
  }

  public reset(): void {
    this.team = [];
    this.forms = [];
    this.selectedMoves = [];
    this.items = [];
    this.focus = 0;
    this.showBench = false;
  }

  public directory(): HTMLElement {
    const rooms = el("div", "rooms", el("small", "", "正在查找房间…"));
    const refresh = async () => {
      this.detach();
      const controller = new AbortController();
      this.listController = controller;
      const timeout = window.setTimeout(() => controller.abort(), 9000);
      try {
        const { lobbies } = await duoApi.send({ type: "lobbies" }, controller.signal);
        if (!rooms.isConnected || this.listController !== controller) {
          return;
        }
        const entries = lobbies.map(room =>
          button(
            "room-link",
            () => this.send({ type: "join", code: room.code }),
            el("span", "", room.host),
            el("b", "", "加入对战"),
          ),
        );
        if (entries.length > 0) {
          rooms.replaceChildren(...entries);
        } else {
          rooms.replaceChildren(el("small", "", "暂无公开房间，开一间等人来战吧！"));
        }
      } catch {
        if (this.listController === controller) {
          rooms.replaceChildren(el("small", "", "暂时无法获取房间，请刷新"));
        }
      } finally {
        window.clearTimeout(timeout);
        if (rooms.isConnected && this.listController === controller) {
          this.refreshTimer = window.setTimeout(refresh, 6000);
        }
      }
    };
    const create = button(
      "hot public-create",
      () => this.send({ type: "create", mode: "duel", public: true }),
      "公开开房",
    );
    const invite = button("private-create", () => this.send({ type: "create", mode: "duel" }), "邀请码开房");
    const title = el("div", "directory-label", el("strong", "", "对战大厅"), button("soft refresh", refresh, "刷新"));
    const section = el("section", "directory", el("div", "actions", create, invite), title, rooms);
    refresh();
    return section;
  }

  public lobby(room: DuelRoom, lineup: HTMLElement): HTMLElement {
    const content = el("div", "duel-lobby", lineup);
    if (room.players[room.seat]?.ready) {
      content.append(
        el(
          "div",
          "locked",
          el("div", "team-preview", ...(room.draft?.team ?? []).map(id => this.sprites.add(id))),
          el("h2", "wait", "已准备 · 等待对手"),
          el("small", "", room.players[1] ? "对方选好道具后自动开战" : "可以复制邀请码，邀请朋友加入"),
        ),
      );
    } else if (room.draft) {
      content.append(this.draft(room, room.draft));
    } else {
      content.append(this.selectTeam(room));
    }
    return content;
  }

  private selectTeam(room: DuelRoom): HTMLElement {
    const preview = el("div", "team-preview");
    const lock = button(
      "hot ready",
      () =>
        this.send({
          type: "ready",
          code: room.code,
          team: this.team,
          forms: this.forms,
          moves: this.selectedMoves,
          gender: settings.general.playerGender,
        }),
      "锁定队伍 · 抽道具",
    );
    const show = () => {
      lock.disabled = this.team.length === 0;
      if (this.team.length === 0) {
        preview.replaceChildren(el("h2", "", "选一支队伍出战"));
        return;
      }
      preview.replaceChildren(
        ...this.forms.map((id, i) =>
          el(
            "div",
            "preview-member",
            this.sprites.add(id),
            el("small", "", i === 0 ? `首发 · ${speciesName(id)}` : speciesName(id)),
            el(
              "small",
              "",
              this.selectedMoves[i]?.length ? `Lv.50 · 已配 ${this.selectedMoves[i].length} 招` : "Lv.50 · 自动配招",
            ),
          ),
        ),
      );
    };
    const pick = button(
      "gold choose-team",
      () =>
        openTeamPicker({
          current: this.team,
          forms: this.forms,
          moves: this.selectedMoves,
          duel: true,
          onPick: (ids, forms, moves) => {
            if (ids.length === 0) {
              return "请选择至少一只宝可梦";
            }
            this.team = ids;
            this.forms = forms;
            this.selectedMoves = moves;
            this.focus = 0;
            // The opponent may have joined while the picker was open.
            this.renderSelection?.();
            return;
          },
        }),
      "选择队伍",
    );
    this.renderSelection = show;
    show();
    return el(
      "section",
      "duel-selection",
      preview,
      el("div", "actions", pick, lock),
      el("small", "", "每队 1 至 6 只，统一 50 级。可在常用队伍中选择进化形态和招式。"),
      el("small", "", "锁定后每只选 1 件道具，每队最多 1 个 Mega 和 1 个超极巨化。"),
    );
  }

  private renderSelection?: () => void;

  private draft(room: DuelRoom, draft: NonNullable<DuelRoom["draft"]>): HTMLElement {
    const strip = el("div", "draft-members");
    const labels = el("div", "limits");
    const cards = el("div", "offers");
    const equip = button(
      "hot equip",
      () => this.send({ type: "equip", code: room.code, items: this.items.map(item => item?.id ?? "") }),
      "确认出战",
    );
    const update = () => {
      strip.replaceChildren(
        ...draft.team.map((id, index) => {
          const selected = this.items[index];
          const member = button(
            "draft-member",
            () => {
              this.focus = index;
              update();
            },
            this.sprites.add(id, false, selected?.sprite),
            el("small", "", selected?.name ?? speciesName(id)),
          );
          member.setAttribute("aria-pressed", String(this.focus === index));
          member.dataset.picked = String(!!selected);
          member.dataset.index = String(index);
          return member;
        }),
      );
      const used = (kind: DuelItem["kind"]) => this.items.some(item => item?.kind === kind);
      const count = this.items.filter(Boolean).length;
      labels.replaceChildren(
        el("b", "", `${speciesName(draft.team[this.focus])} · 三选一`),
        el("small", "", `Mega ${Number(used("mega"))}/1　超极巨化 ${Number(used("gigantamax"))}/1`),
      );
      cards.replaceChildren(
        ...draft.offers[this.focus].map(item => {
          const unavailable =
            item.kind !== "held" && this.items.some((other, i) => i !== this.focus && item.kind === other?.kind);
          const control = button(
            "offer",
            () => {
              this.items[this.focus] = item;
              const next = draft.team.findIndex((_, i) => !this.items[i]);
              if (next !== -1) {
                this.focus = next;
              }
              update();
            },
            el("b", "", item.name),
            el("small", "", unavailable ? "本队名额已用，改选原成员的道具后可用" : item.description),
          );
          control.dataset.kind = item.kind;
          control.disabled = unavailable;
          control.setAttribute("aria-pressed", String(this.items[this.focus]?.id === item.id));
          return control;
        }),
      );
      equip.disabled = count !== draft.team.length;
      equip.textContent = `确认出战　${count} / ${draft.team.length}`;
    };
    update();
    return el(
      "section",
      "draft",
      strip,
      labels,
      cards,
      el("div", "draft-foot", el("small", "", "点击成员可改选，确认后锁定"), equip),
    );
  }

  public battle(
    room: DuelRoom,
    battle: DuelBattle | NativeBattle,
    previous?: DuelBattle | NativeBattle | null,
  ): HTMLElement {
    if (battle.engine === "native") {
      return el("p", "center", "正在进入对战…");
    }
    if (previous?.engine === "native") {
      previous = null;
    }
    if (battle.phase !== "battle") {
      return this.result(room, battle);
    }
    if (battle.turn !== previous?.turn) {
      this.showBench = false;
    }
    const seat = room.seat;
    const field = el("section", "duel-field");
    field.style.backgroundImage = backdrop("plains");
    for (const i of [seat, 1 - seat]) {
      const index = battle.active[i];
      const mon = battle.teams[i][index];
      const before = previous?.teams[i][index];
      const player = room.players[i];
      const tag = i === seat ? "我" : player?.username;
      const label = `${i + 1}P ${tag}${player?.submitted ? " ✓" : ""}`;
      const card = this.stats(mon, label, battle.teams[i]);
      const avatar = el(
        "div",
        "duel-avatar",
        this.sprites.add(mon.species, i === seat, i === seat ? (mon.backSprite ?? mon.sprite) : mon.sprite),
      );
      if (before && before.hp !== mon.hp) {
        avatar.append(el("b", mon.hp < before.hp ? "damage" : "heal", String(mon.hp - before.hp)));
      }
      field.append(el("div", i === seat ? "home-side" : "away-side", card, avatar));
    }
    const controls = el("div", "duel-controls");
    const play = (action: DuelAction) => this.send({ type: "action", code: room.code, round: room.round, action });
    const renderMoves = () => {
      controls.replaceChildren();
      if (room.players[seat]?.submitted) {
        controls.append(el("strong", "wait", "已出招 · 等待对手"));
      } else if (this.showBench) {
        controls.append(
          this.bench(battle, seat, play, () => {
            this.showBench = false;
            renderMoves();
          }),
        );
      } else {
        controls.append(
          this.moves(battle, seat, play, () => {
            this.showBench = true;
            renderMoves();
          }),
        );
      }
    };
    renderMoves();
    const tip = battle.pressure ? `场地伤害　双方 −${battle.pressure}` : "换人优先 · 同时出招";
    const status = el(
      "section",
      "status",
      el("b", "turn", `回合 ${battle.turn}`),
      el("small", "", tip),
      this.log(battle),
    );
    return el("div", "versus", field, status, controls);
  }

  private stats(mon: DuelFighter, player: string, team: DuelFighter[]): HTMLElement {
    const meter = el("meter", "");
    meter.max = mon.maxHp;
    meter.value = mon.hp;
    meter.low = mon.maxHp * 0.23;
    meter.high = mon.maxHp * 0.5;
    meter.optimum = mon.maxHp;
    const count = team.map(unit => (unit.hp ? "●" : "○")).join(" ");
    const item = mon.consumed ? "已消耗" : mon.item.name;
    const card = el(
      "div",
      "duel-stats",
      el("div", "duel-label", el("small", "", player), el("small", "", count)),
      el("div", "duel-label", el("b", "", mon.name), el("span", "", `${mon.hp} / ${mon.maxHp}`)),
      meter,
      el("small", "", `${mon.element}　·　${item}`),
    );
    card.dataset.hp = String(mon.hp);
    return card;
  }

  private moves(
    battle: DuelBattle,
    seat: number,
    play: (action: DuelAction) => void,
    onSwitch: () => void,
  ): HTMLElement {
    const mon = battle.teams[seat][battle.active[seat]];
    const move = (id: "attack" | "skill" | "guard", name: string, detail: string) => {
      const control = button(`command ${id}`, () => play({ move: id }), el("b", "", name), el("small", "", detail));
      control.dataset.move = id;
      return control;
    };
    const skill = move("skill", mon.skill, mon.cooldown ? `冷却 ${mon.cooldown} 回合` : `预计伤害 ${mon.skillDamage}`);
    skill.disabled = !!mon.cooldown;
    const change = button("command aid switch", onSwitch, el("b", "", "换人"), el("small", "", "查看队伍"));
    return el(
      "div",
      "commands",
      move("attack", "攻击", `预计伤害 ${mon.attackDamage}`),
      skill,
      move("guard", "守住", "本回合减伤 75%"),
      change,
    );
  }

  private bench(battle: DuelBattle, seat: number, play: (action: DuelAction) => void, back: () => void): HTMLElement {
    const bench = el("div", "bench");
    battle.teams[seat].forEach((mon, index) => {
      const active = battle.active[seat] === index;
      const label = active ? "场上" : `${mon.hp}/${mon.maxHp}`;
      const choice = button(
        "reserve",
        () => play({ move: "switch", index }),
        el("small", "", mon.name),
        el("small", "", label),
      );
      choice.disabled = !mon.hp || active;
      choice.dataset.index = String(index);
      bench.append(choice);
    });
    bench.append(button("soft", back, "返回"));
    return bench;
  }

  private log(battle: DuelBattle): HTMLButtonElement {
    return button("soft log", () => this.popup("对战记录", battle.log), "战报");
  }

  private result(room: DuelRoom, battle: DuelBattle): HTMLElement {
    const victor = battle.winner;
    const won = victor === room.seat;
    const verdict = won ? "对战胜利！" : "对战落败";
    const title = victor === null ? "双方平局" : verdict;
    const heroes = battle.teams.map((team, i) => {
      const mon = team[battle.active[i]];
      return el(
        "div",
        "hero",
        this.sprites.add(mon.species, false, mon.sprite),
        el("b", "", `${i + 1}P　${room.players[i]?.username}`),
        el("small", "", `剩余 ${team.filter(unit => unit.hp).length} / ${team.length}`),
      );
    });
    const panel = el(
      "section",
      "prizes",
      el("strong", "", `第 ${battle.turn} 回合 · ${battle.log.at(-1)}`),
      this.log(battle),
      button("hot finish", () => this.send({ type: "leave", code: room.code }), "返回对战大厅"),
    );
    return el("div", "break", el("div", "outcome", el("h1", "", title), el("div", "heroes", ...heroes)), panel);
  }
}
