import { type DuoRequest, type DuoRoom, duoApi } from "#api/duo-api";
import { audioManager } from "#app/global-audio-manager";
import { globalScene } from "#app/global-scene";
import { UiMode } from "#enums/ui-mode";
import { NativeDuel } from "./native-duel";
import { DuoView } from "./view";
import "./duo.css";

const errors: Record<string, string> = {
  invalid_code: "请输入 6 位邀请码",
  room_not_found: "房间不存在或已过期，请核对邀请码",
  room_full: "房间已满或已开战，请换一个邀请码",
  already_in_room: "已在房间中，正在恢复进度",
  not_in_room: "房间已关闭",
  stale_round: "回合已结算，正在更新",
  already_submitted: "已提交本回合指令",
  already_ready: "搭档已经锁定",
  invalid_action: "当前指令不可用，请重新选择",
  invalid_starter: "请选择可用搭档",
  invalid_team: "请检查出战形态和配招，每个初始搭档只能上场一次",
  invalid_items: "请为每只宝可梦选择一个道具，每队最多一个 Mega 和一个超极巨化",
  locked_starter: "有成员尚未解锁，请重新选队",
  not_drafting: "房间状态已改变，正在更新",
  rate_limited: "尝试过于频繁，请稍后再试",
  login_required: "登录已过期，请刷新页面重新登录",
};

/** Only the server advances a round. After a lost response, read the room instead of replaying a move. */
class DuoSession {
  private readonly dialog = document.createElement("dialog");
  private readonly view = new DuoView(
    this.dialog,
    request => {
      this.send(request);
    },
    () => this.close(),
  );
  private readonly lifetime = new AbortController();
  private activeRequest?: AbortController;
  private pollTimer = 0;
  private submitting = false;
  private room: DuoRoom | null | undefined;

  public start(): void {
    const { signal } = this.lifetime;
    this.dialog.id = "duo";
    this.dialog.setAttribute("aria-label", "双人联机");
    document.body.append(this.dialog);
    this.dialog.showModal();
    this.dialog.addEventListener(
      "cancel",
      event => {
        event.preventDefault();
        this.view.back();
      },
      { signal },
    );
    document.addEventListener(
      "keydown",
      event => {
        event.stopPropagation();
        if (!event.isComposing) {
          this.view.onKey(event);
        }
      },
      { signal },
    );
    document.addEventListener(
      "visibilitychange",
      () => {
        if (!document.hidden && !this.submitting) {
          this.send({ type: "state" });
        }
      },
      { signal },
    );
    globalScene.input.keyboard?.resetKeys();
    globalScene.scene.pause();
    this.send({ type: "state" });
  }

  private async send(request: DuoRequest): Promise<void> {
    if (this.submitting || this.lifetime.signal.aborted) {
      return;
    }
    window.clearTimeout(this.pollTimer);
    this.activeRequest?.abort();
    const controller = new AbortController();
    this.activeRequest = controller;
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    this.submitting = request.type !== "state";
    this.dialog.setAttribute("aria-busy", String(this.submitting));
    let delay = 1200;
    try {
      const next = await duoApi.send(request, controller.signal);
      if (this.activeRequest === controller && this.dialog.open) {
        this.update(next, request.type === "leave");
        if (!next || (next.battle && ["won", "lost", "draw"].includes(next.battle.phase))) {
          delay = 0;
        }
      }
    } catch (error) {
      if (this.activeRequest === controller && this.dialog.open) {
        delay = this.handleError(error);
      }
    } finally {
      window.clearTimeout(timeout);
      if (this.activeRequest === controller && this.dialog.open) {
        this.schedule(delay);
      }
    }
  }

  private schedule(delay: number): void {
    this.submitting = false;
    this.dialog.setAttribute("aria-busy", "false");
    if (delay && !document.hidden) {
      this.pollTimer = window.setTimeout(() => this.send({ type: "state" }), delay);
    }
  }

  private handleError(error: unknown): number {
    const key = error instanceof Error ? error.message : "";
    this.view.notice(errors[key] ?? "连接中断，正在重新同步…");
    if (key === "login_required") {
      return 0;
    }
    return this.room || !errors[key] || key === "already_in_room" ? 2600 : 0;
  }

  private update(next: DuoRoom | null, leaving: boolean): void {
    if (next?.mode === "duel" && next.battle?.engine === "native") {
      this.close();
      new NativeDuel(next, next.battle).start();
      return;
    }
    const previous = this.room;
    this.view.notice(previous && !next && !leaving ? "对方已离开或房间已过期" : "");
    if (JSON.stringify(previous) === JSON.stringify(next)) {
      return;
    }
    this.view.render(next, previous);
    this.room = next;
    if (next?.battle && previous?.round !== next.round) {
      const phase = next.battle.phase;
      const won = next.mode === "duel" ? next.battle.winner === next.seat : phase === "won";
      audioManager.playSound(won || phase === "reward" ? "se/level_up_fanfare" : "se/hit");
    }
  }

  private close(): void {
    this.lifetime.abort();
    this.activeRequest?.abort();
    window.clearTimeout(this.pollTimer);
    this.view.destroy();
    this.dialog.close();
    this.dialog.remove();
    globalScene.input.keyboard?.resetKeys();
    globalScene.scene.resume();
  }
}

export function openDuo(): void {
  if (globalScene.ui.mode === UiMode.TITLE && !document.getElementById("duo")) {
    new DuoSession().start();
  }
}
