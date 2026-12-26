import { type DuelRoom, duoApi, type NativeAction, type NativeBattle } from "#api/duo-api";
import type { TurnCommand } from "#app/battle";
import { globalScene } from "#app/global-scene";
import { BattlerIndex } from "#enums/battler-index";
import { Command } from "#enums/command";
import { MoveId } from "#enums/move-id";
import { isIgnorePP, isVirtual, MoveUseMode } from "#enums/move-use-mode";
import { UiMode } from "#enums/ui-mode";
import type { Pokemon } from "#field/pokemon";
import { getMoveTargets } from "#moves/move-utils";
import { GameData } from "#system/game-data";
import { button, el } from "./elements";
import { setupNativeBattle } from "./native-setup";
import "./native-duel.css";

type Input = Omit<NativeAction, "state">;
type Pair = [NativeAction, NativeAction];
type Side = 0 | 1;

function party(seat: number): Pokemon[] {
  return seat === 0 ? globalScene.getPlayerParty() : globalScene.getEnemyParty();
}

/** Keep every change to the temporary encounter away from the player's real save. */
class ExhibitionData extends GameData {
  public override async saveAll(): Promise<boolean> {
    return true;
  }

  public override async saveSystem(): Promise<boolean> {
    return true;
  }
}

/** Compare game state before revealing each pair of decisions. Excludes language, UI and account data. */
function checkpoint(stage: string): string {
  const snapshot = JSON.stringify([
    stage,
    globalScene.currentBattle.turn,
    globalScene.arena.weather?.weatherType,
    globalScene.arena.terrain?.terrainType,
    ...[...party(0), ...party(1)].map(p => [
      p.id,
      p.species.speciesId,
      p.formIndex,
      p.level,
      p.hp,
      p.stats,
      p.status?.effect,
      p.getStatStages(),
      p.getMoveset().map(m => [m.moveId, m.ppUsed]),
    ]),
  ]);
  let sum = 0;
  for (const ch of snapshot) {
    sum = (Math.imul(sum, 31) + ch.charCodeAt(0)) >>> 0;
  }
  return sum.toString(16);
}

function queued(pokemon: Pokemon) {
  const queue = pokemon.getMoveQueue();
  while (queue.length > 0) {
    const move = queue[0];
    const known = pokemon.getMoveset().find(m => m.moveId === move.move);
    if (
      move.move === MoveId.NONE
      || isVirtual(move.useMode)
      || known?.isUsable(pokemon, isIgnorePP(move.useMode), true)[0]
    ) {
      return move;
    }
    queue.shift();
  }
  return;
}

function turnCommand(seat: Side, input: Input): TurnCommand {
  const pokemon = party(seat)[0];
  const forced = queued(pokemon);
  if (forced) {
    return { command: Command.FIGHT, move: forced };
  }
  if (input.move === "switch" && party(seat)[input.index]?.hp > 0 && !pokemon.isTrapped()) {
    return { command: Command.POKEMON, cursor: input.index, args: [false] };
  }
  const moves = pokemon.getMoveset();
  const cursor =
    input.move === "fight" && pokemon.trySelectMove(input.index)[0]
      ? input.index
      : moves.findIndex(m => m.isUsable(pokemon, false, true)[0]);
  const move = moves[cursor]?.moveId ?? MoveId.STRUGGLE;
  const targets = getMoveTargets(pokemon, move).targets;
  return { command: Command.FIGHT, cursor, move: { move, targets, useMode: MoveUseMode.NORMAL } };
}

/**
 * Both browsers use the same trainer encounter. Keeping the host on the near side on both
 * screens preserves speed ties, move targeting and the order of seeded random draws.
 * Only the local command menu changes sides. TurnStartPhase still runs all battle effects.
 */
export class NativeDuel {
  private readonly seat: Side;
  private readonly code: string;
  private readonly hud = el("section", "native-duel");
  private readonly status = el("span", "duel-status");
  private readonly health = el("span", "duel-hp");
  private readonly swap = button(
    "duel-swap",
    () => {
      this.handleCommand(Command.POKEMON, 0);
    },
    "换人",
  );
  private readonly panel = el("dialog", "native-panel");
  private readonly tools = button("duel-tools", () => this.menu(), "对战菜单");
  private readonly battle: NativeBattle;
  private sequence = 0;
  private committed: boolean;
  private stopped = false;
  private input: Input | undefined;
  private selecting = false;
  private notice = "";
  private leaving = false;

  constructor(room: DuelRoom, battle: NativeBattle) {
    this.battle = battle;
    this.seat = room.seat;
    this.code = room.code;
    this.committed = !!room.players[room.seat]?.submitted;
    this.hud.id = "native-duel";
    this.hud.dataset.seat = String(this.seat);
    this.hud.append(
      el("strong", "", this.seat ? "2P · 右上" : "1P · 左下"),
      this.health,
      this.status,
      this.swap,
      this.tools,
    );
    this.swap.hidden = true;
    this.panel.onkeydown = e => {
      e.stopPropagation();
      const options = Array.from(this.panel.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const cursor = e.target instanceof HTMLButtonElement ? options.indexOf(e.target) : -1;
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        const step = ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1;
        options.at((cursor + step) % options.length)?.focus();
      } else if (e.key === "z" && !e.repeat && e.target instanceof HTMLButtonElement) {
        e.target.click();
      }
    };
  }

  public get pokemon(): Pokemon {
    return party(this.seat)[0];
  }

  public async start(): Promise<void> {
    document.body.append(this.hud, this.panel);
    if (this.battle.phase !== "battle") {
      this.result(this.battle);
      return;
    }
    try {
      this.status.textContent = "准备对战…";
      const scene = globalScene;
      scene.phaseManager.clearAllPhases();
      await scene.ui.setMode(UiMode.MESSAGE);
      scene.ui.clearText();
      scene.gameData = new ExhibitionData(true);
      await setupNativeBattle(this.battle);
      scene.currentBattle.duel = this;
      this.status.textContent = "Lv.50";
      scene.phaseManager.shiftPhase();
    } catch (error) {
      this.failed(error);
    }
  }

  private show(title: string, content: HTMLElement[], closable: boolean): void {
    this.panel.oncancel = event => {
      if (!closable) {
        event.preventDefault();
      }
    };
    this.panel.replaceChildren(el("h2", "", title), ...content);
    if (!this.panel.open) {
      this.panel.showModal();
    }
    this.panel.querySelector<HTMLButtonElement>("button:enabled")?.focus();
  }

  private menu(): void {
    this.show(
      "双人对战",
      [
        button("continue", () => this.panel.close(), "继续对战"),
        button("pause", () => location.reload(), "暂离 · 保留进度"),
        button("forfeit", () => this.confirmForfeit(), "认输"),
      ],
      true,
    );
  }

  private confirmForfeit(): void {
    this.show(
      "确定认输？",
      [button("continue", () => this.panel.close(), "取消"), button("forfeit", () => this.leave(), "确认认输")],
      true,
    );
  }

  private async leave(): Promise<void> {
    if (this.leaving) {
      return;
    }
    this.leaving = true;
    try {
      await duoApi.send({ type: "leave", code: this.code }, AbortSignal.timeout(10000));
      this.stopped = true;
      location.reload();
    } catch {
      this.leaving = false;
      this.show(
        "网络中断",
        [button("retry", () => this.leave(), "重新退出"), button("pause", () => location.reload(), "返回主菜单")],
        false,
      );
    }
  }

  private failed(error: unknown): void {
    if (this.stopped) {
      return;
    }
    console.error("Duel interrupted", error);
    this.stopped = true;
    this.show(
      "对战中断",
      [
        el("p", "", "请重新进入双人联机恢复本局。"),
        button("retry", () => location.reload(), "返回主菜单"),
        button("forfeit", () => this.confirmForfeit(), "认输"),
      ],
      false,
    );
  }

  private result(battle: NativeBattle): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.hud.remove();
    const verdict = battle.winner === this.seat ? "对战胜利！" : "对战落败";
    const title = battle.winner == null ? "双方平局" : verdict;
    const text = battle.desync ? "双方战斗状态不一致，本局按平局结束。" : "本局已结束，单人进度不受影响。";
    this.show(title, [el("p", "", text), button("finish", () => this.leave(), "返回主菜单")], false);
  }

  private submit(move: Input["move"], index = 0): void {
    if (this.input || this.stopped) {
      return;
    }
    this.selecting = false;
    this.swap.hidden = true;
    this.health.textContent = "";
    this.input = { move, index };
    this.panel.close();
    globalScene.ui.setMode(UiMode.MESSAGE);
    this.status.textContent = "已提交 · 等待对手";
  }

  public handleCommand(command: Command, cursor: number): boolean {
    if (!this.selecting || this.panel.open) {
      return false;
    }
    if (command === Command.RUN) {
      this.confirmForfeit();
      return true;
    }
    if (command === Command.POKEMON) {
      if (this.pokemon.isTrapped()) {
        this.status.textContent = "当前无法换人";
        return false;
      }
      this.showParty(false);
      return true;
    }
    if (command !== Command.FIGHT) {
      this.menu();
      return true;
    }
    const [usable, reason] = this.pokemon.trySelectMove(cursor);
    if (!usable && this.pokemon.getMoveset().some(m => m.isUsable(this.pokemon, false, true)[0])) {
      this.status.textContent = reason || "此招式不可用";
      return false;
    }
    this.submit("fight", cursor);
    return true;
  }

  private showParty(required: boolean): void {
    const members = party(this.seat).map((p, i) => {
      const choice = button(
        "reserve",
        () => this.submit("switch", i),
        el("span", "", p.getNameToRender()),
        el("small", "", `Lv.${p.level}　${p.hp}/${p.getMaxHp()}${i ? "" : " · 场上"}`),
      );
      choice.disabled = i === 0 || p.hp <= 0;
      choice.dataset.index = String(i);
      return choice;
    });
    if (!required) {
      members.push(button("back", () => this.panel.close(), "返回"));
    }
    this.show("选择出战成员", members, !required);
  }

  public checkWinner(): boolean {
    const alive = [0, 1].map(seat => party(seat).some(p => p.hp > 0));
    if (alive[0] && alive[1]) {
      return false;
    }
    const winner = alive.includes(true) ? alive.indexOf(true) : 2;
    this.submit("finish", winner);
    this.status.textContent = "正在确认结果…";
    this.exchange("finish").catch(error => this.failed(error));
    return true;
  }

  public async replacement(player: boolean): Promise<number> {
    const side = player ? 0 : 1;
    const reserve = party(side).findIndex((p, i) => i > 0 && p.hp > 0);
    if (reserve === -1 || !party(1 - side).some(p => p.hp > 0)) {
      return -1;
    }
    if (!this.replaying()) {
      if (this.seat === side) {
        this.showParty(true);
      } else {
        this.submit("auto");
      }
    }
    const pair = await this.exchange(`switch-${side}`).catch(error => {
      this.failed(error);
      return null;
    });
    if (!pair) {
      return -1;
    }
    const { move, index } = pair[side];
    return move === "switch" && party(side)[index]?.hp > 0 ? index : reserve;
  }

  private replaying(): boolean {
    return this.sequence < this.battle.history.length || this.committed;
  }

  public choose(done: () => void): void {
    this.nextTurn(done).catch(error => this.failed(error));
  }

  private async nextTurn(done: () => void): Promise<void> {
    const battle = globalScene.currentBattle;
    this.notice = `第 ${battle.turn} 回合`;
    this.status.textContent = this.notice;
    const forced = [queued(party(0)[0]), queued(party(1)[0])];
    if (!this.replaying()) {
      if (forced[this.seat]) {
        this.submit("auto");
      } else {
        this.selecting = true;
        this.swap.hidden = !party(this.seat)
          .slice(1)
          .some(member => member.hp > 0);
        this.health.textContent = `HP ${this.pokemon.hp}/${this.pokemon.getMaxHp()}`;
        globalScene.ui.clearText();
        await globalScene.ui.setMode(UiMode.FIGHT, 0);
      }
    }
    const pair = await this.exchange("turn");
    if (!pair) {
      return;
    }
    battle.turnCommands[BattlerIndex.PLAYER] = turnCommand(0, pair[0]);
    battle.turnCommands[BattlerIndex.ENEMY] = turnCommand(1, pair[1]);
    done();
  }

  /** Replay acknowledged decisions in order. Only retry an unanswered action after checking the room. */
  private async exchange(stage: string): Promise<Pair | null> {
    const state = checkpoint(stage);
    const seq = this.sequence;
    const recorded = this.battle.history[seq];
    if (recorded) {
      if (recorded[this.seat].state !== state) {
        throw new Error("Inconsistent replay");
      }
      this.input = undefined;
      this.sequence++;
      this.status.textContent = `恢复进度 ${this.sequence}/${this.battle.history.length}`;
      return recorded;
    }
    if (this.committed) {
      this.status.textContent = "已提交 · 等待对手";
    }
    let inspect = false;
    while (!this.stopped) {
      try {
        const action = this.input && !this.committed && !inspect && { ...this.input, state };
        const request = action
          ? { type: "action" as const, code: this.code, round: seq + 1, action }
          : { type: "state" as const };
        const next = await duoApi.send(request, AbortSignal.timeout(9000));
        inspect = false;
        if (this.leaving) {
          return null;
        }
        if (next?.mode !== "duel" || next.battle?.engine !== "native" || next.code !== this.code) {
          throw new Error("room_closed");
        }
        if (next.battle.phase !== "battle") {
          this.result(next.battle);
          return null;
        }
        const pair = next.battle.history[seq];
        if (pair) {
          if (pair[this.seat].state !== state) {
            throw new Error("Inconsistent replay");
          }
          this.sequence++;
          this.committed = false;
          this.input = undefined;
          this.selecting = false;
          this.status.textContent = this.notice;
          return pair;
        }
        this.committed = !!next.players[this.seat]?.submitted;
      } catch (error) {
        if (
          error instanceof Error
          && ["login_required", "room_closed", "invalid_action", "Inconsistent replay"].includes(error.message)
        ) {
          throw error;
        }
        inspect = true;
        this.status.textContent = "正在重连…";
      }
      await new Promise(resolve => window.setTimeout(resolve, inspect ? 2000 : 850));
    }
    return null;
  }
}
