import { type DuelRoom, type DuoPlayer, duoApi, type NativeAction, type NativeBattle } from "#api/duo-api";
import type { TurnCommand } from "#app/battle";
import { audioManager } from "#app/global-audio-manager";
import { globalScene } from "#app/global-scene";
import { BattlerIndex } from "#enums/battler-index";
import { Command } from "#enums/command";
import { MoveId } from "#enums/move-id";
import { isIgnorePP, isVirtual, MoveUseMode } from "#enums/move-use-mode";
import { PartyUiMode } from "#enums/party-ui-mode";
import { UiMode } from "#enums/ui-mode";
import type { Pokemon } from "#field/pokemon";
import { getMoveTargets } from "#moves/move-utils";
import { GameData } from "#system/game-data";
import type { OptionSelectModeConfig } from "#types/ui-types";
import { PartyUiHandler } from "#ui/party-ui-handler";
import { setupNativeBattle } from "./native-setup";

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
  if (
    input.move === "switch"
    && input.index > 0
    && party(seat)[input.index]?.isAllowedInBattle()
    && pokemon.canSwitch()
  ) {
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
 * Both browsers use the same trainer encounter. Seat zero always owns the engine
 * player slot for turn ordering, targeting and seeded rolls. Each client draws its own team
 * on the near side, including the guest controlling the engine enemy slot.
 */
export class NativeDuel {
  private readonly seat: Side;
  public readonly opponent: DuoPlayer | null;
  private readonly code: string;
  private readonly battle: NativeBattle;
  private sequence = 0;
  private committed: boolean;
  private stopped = false;
  private input: Input | undefined;
  private selecting = false;
  private waiting = false;
  private leaving = false;
  private syncMessage = "";
  private transition: Promise<void> | undefined;
  private returnMode = UiMode.COMMAND;

  constructor(room: DuelRoom, battle: NativeBattle) {
    this.battle = battle;
    this.seat = room.seat;
    this.opponent = room.players[this.seat === 0 ? 1 : 0];
    this.code = room.code;
    this.committed = !!room.players[room.seat]?.submitted;
  }

  /** Use the engine turn count. A mid-turn replacement also consumes a network step. */
  public get turnLabel(): string {
    return this.syncMessage || `第 ${globalScene.currentBattle.turn} 回合`;
  }

  private syncStatus(text = ""): void {
    this.syncMessage = text;
    globalScene.updateMoneyText();
  }

  /** Map engine ownership to this viewer's side without changing either party's simulation index. */
  public isLocalSide(player: boolean): boolean {
    return player === (this.seat === 0);
  }

  public get party(): Pokemon[] {
    return party(this.seat);
  }

  public get pokemon(): Pokemon {
    return this.party[0];
  }

  public async start(): Promise<void> {
    try {
      const scene = globalScene;
      scene.disableMenu = true;
      scene.phaseManager.clearAllPhases();
      await scene.ui.setMode(UiMode.MESSAGE);
      scene.ui.clearText();
      if (this.battle.phase !== "battle") {
        this.result(this.battle);
        return;
      }
      scene.ui.showText("准备对战…", { delay: 0 });
      scene.gameData = new ExhibitionData(true);
      await setupNativeBattle(this.battle, this);
      scene.ui.clearText();
      scene.phaseManager.shiftPhase();
    } catch (error) {
      this.failed(error);
    }
  }

  /** Use the normal battle message box and option window, including the player's theme and bindings. */
  private async options(message: string, choices: [string, () => void][], cursor = 0): Promise<void> {
    const { ui } = globalScene;
    await ui.setMode(UiMode.MESSAGE);
    ui.showText(message, { delay: 0 });
    const config: OptionSelectModeConfig = {
      yOffset: 48,
      inputDelay: this.stopped ? 300 : 0,
      blockCancelButton: this.stopped,
      options: choices.map(([label, action]) => ({
        label,
        keepOpen: true,
        handler: () => {
          action();
          return true;
        },
      })),
    };
    await ui.setMode(UiMode.MENU_OPTION_SELECT, config);
    ui.getHandler().setCursor(cursor);
  }

  private resume(): void {
    const { ui } = globalScene;
    ui.getMessageHandler().clearText();
    ui.setMode(this.returnMode, 0);
    if (this.returnMode === UiMode.MESSAGE) {
      this.waitMessage();
    }
  }

  public toggleMenu(): boolean {
    const { mode } = globalScene.ui;
    if (this.stopped || this.leaving) {
      return false;
    }
    if (mode === UiMode.MENU_OPTION_SELECT) {
      this.resume();
      return true;
    }
    const choosing = this.selecting && (mode === UiMode.COMMAND || mode === UiMode.FIGHT);
    if (!choosing && !(mode === UiMode.MESSAGE && this.waiting)) {
      return false;
    }
    this.returnMode = mode;
    this.options(
      `对手　${this.opponent?.username ?? "训练师"}`,
      [
        ["暂离并保留进度", () => location.reload()],
        ["认输", () => this.confirmForfeit()],
        ["继续对战", () => this.resume()],
      ],
      2,
    );
    return true;
  }

  public confirmForfeit(): boolean {
    if (this.leaving) {
      return false;
    }
    if (globalScene.ui.mode === UiMode.COMMAND) {
      this.returnMode = UiMode.COMMAND;
    }
    // Cancel input always maps to the last option. Start there to avoid accidental concessions.
    this.options(
      "确定要认输吗？",
      [
        ["确认认输", () => this.leave()],
        ["取消", () => (this.stopped ? this.interruptedMenu() : this.resume())],
      ],
      1,
    );
    return true;
  }

  private async leave(): Promise<void> {
    if (this.leaving) {
      return;
    }
    this.leaving = true;
    this.stopped = true;
    await globalScene.ui.setMode(UiMode.MESSAGE);
    globalScene.ui.showText("正在返回主菜单…", { delay: 0 });
    try {
      await duoApi.send({ type: "leave", code: this.code }, AbortSignal.timeout(10000));
      location.reload();
    } catch {
      this.leaving = false;
      this.options("连接中断，未能退出房间。", [
        ["重新退出", () => this.leave()],
        ["返回主菜单", () => location.reload()],
      ]);
    }
  }

  private failed(error: unknown): void {
    if (this.stopped) {
      return;
    }
    console.error("Duel interrupted", error);
    this.stopped = true;
    this.interruptedMenu();
  }

  private interruptedMenu(): void {
    this.options("对战中断。请重新进入双人联机恢复本局。", [
      ["返回主菜单", () => location.reload()],
      ["认输", () => this.confirmForfeit()],
    ]);
  }

  private result(battle: NativeBattle): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    const won = battle.winner === this.seat;
    const verdict = won ? "对战胜利！" : "对战落败。";
    const text = battle.winner == null ? "双方平局。" : verdict;
    if (won && globalScene.currentBattle?.trainer) {
      audioManager.playBgm(globalScene.currentBattle.trainer.config.victoryBgm);
    } else {
      audioManager.fadeOutBgm(750);
    }
    this.options(battle.desync ? "双方战斗状态不一致，本局按平局结束。" : text, [["返回主菜单", () => this.leave()]]);
  }

  private waitMessage(): void {
    if (globalScene.ui.mode === UiMode.MESSAGE && !this.stopped) {
      this.waiting = true;
      const waiting = this.input?.move === "finish" ? "正在确认结果…" : "正在等待对手…";
      globalScene.ui.showText(waiting, { delay: 0 });
    }
  }

  private submit(move: Input["move"], index = 0): void {
    if (this.input || this.stopped) {
      return;
    }
    this.selecting = false;
    this.input = { move, index };
    this.transition = globalScene.ui.setMode(UiMode.MESSAGE).then(() => this.waitMessage());
  }

  /** CommandPhase validates move usability and Struggle before either client submits. */
  public submitFight(index: number): boolean {
    if (!this.selecting || index < 0 || index > 3) {
      return false;
    }
    this.submit("fight", index);
    return true;
  }

  /** The command phase has checked the outgoing Pokémon. Forced replacements bypass trapping. */
  public submitSwitch(index: number): boolean {
    if (!this.selecting || index < 1 || !this.party[index]?.isAllowedInBattle()) {
      return false;
    }
    this.submit("switch", index);
    return true;
  }

  public checkWinner(): boolean {
    const alive = [0, 1].map(seat => party(seat).some(p => p.hp > 0));
    if (alive[0] && alive[1]) {
      return false;
    }
    const winner = alive.includes(true) ? alive.indexOf(true) : 2;
    this.submit("finish", winner);
    this.exchange("finish").catch(error => this.failed(error));
    return true;
  }

  public async replacement(player: boolean): Promise<number> {
    const side = player ? 0 : 1;
    const reserve = party(side).findIndex((p, i) => i > 0 && p.isAllowedInBattle());
    if (reserve === -1 || !party(1 - side).some(p => p.hp > 0)) {
      return -1;
    }
    if (!this.replaying()) {
      if (this.seat === side) {
        globalScene.ui.setMode(
          UiMode.PARTY,
          PartyUiMode.FAINT_SWITCH,
          0,
          (slot: number) => this.submit("switch", slot),
          PartyUiHandler.FilterNonFainted,
        );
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
    return move === "switch" && index > 0 && party(side)[index]?.isAllowedInBattle() ? index : reserve;
  }

  private replaying(): boolean {
    return this.sequence < this.battle.history.length || this.committed;
  }

  public choose(done: () => void): void {
    this.nextTurn(done).catch(error => this.failed(error));
  }

  private async nextTurn(done: () => void): Promise<void> {
    const battle = globalScene.currentBattle;
    this.syncStatus();
    const forced = [queued(party(0)[0]), queued(party(1)[0])];
    if (!this.replaying()) {
      if (forced[this.seat]) {
        this.submit("auto");
      } else {
        this.selecting = true;
        globalScene.ui.clearText();
        await globalScene.ui.setMode(UiMode.COMMAND, 0);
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
      this.syncStatus(`恢复进度 ${this.sequence}/${this.battle.history.length}`);
      return recorded;
    }
    if (this.committed) {
      this.waitMessage();
    }
    let inspect = false;
    while (!this.stopped) {
      try {
        const action = this.input && !this.committed && !inspect && { ...this.input, state };
        const request = action
          ? { type: "action" as const, code: this.code, round: seq + 1, action }
          : { type: "state" as const };
        const next = await duoApi.send(request, AbortSignal.timeout(9000));
        if (inspect) {
          this.syncStatus();
        }
        inspect = false;
        if (this.stopped) {
          return null;
        }
        if (next?.mode !== "duel" || next.battle?.engine !== "native" || next.code !== this.code) {
          throw new Error("room_closed");
        }
        // A response can arrive while the party screen is fading out.
        await this.transition;
        this.transition = undefined;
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
          this.waiting = false;
          await globalScene.ui.setMode(UiMode.MESSAGE);
          globalScene.ui.clearText();
          this.syncStatus();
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
        this.syncStatus("正在重连…");
      }
      await new Promise(resolve => window.setTimeout(resolve, inspect ? 2000 : 850));
    }
    return null;
  }
}
