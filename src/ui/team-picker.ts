import type { TeamPreset, TeamRequest } from "#api/duo-api";
import { globalScene } from "#app/global-scene";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { cachedTeams, cloudTeams, TEAM_SLOTS, teamRequest } from "#system/team-presets";
import { button, el } from "./duo/elements";
import { DuoSprites } from "./duo/sprites";
import "./team-picker.css";

interface TeamPickerOptions {
  current: readonly number[];
  onPick?: (ids: number[]) => string | undefined;
  duel?: boolean;
}

const messages: Record<string, string> = {
  locked_starter: "队伍中有暂未解锁的宝可梦",
  invalid_name: "请输入 1 到 20 个可见字符作为队名",
  invalid_team: "请选择 1 到 6 只不同的初始宝可梦",
  login_required: "请重新登录后再试",
  storage_full: "无法保存，请检查浏览器存储空间",
};
const pageSize = 12;

class TeamPicker {
  private readonly dialog = el("dialog", "team-picker");
  private readonly panel = el("div", "team-panel");
  private readonly note = el("p", "team-note");
  private readonly sprites = new DuoSprites();
  private readonly starters = speciesDataRegistry
    .getAllStarters()
    .filter(id => globalScene.gameData.dexData[id]?.caughtAttr);
  private readonly choices = this.starters.map(id => ({ id, name: speciesDataRegistry.getSpecies(id).getName() }));
  private readonly pauseGame = !globalScene.scene.isPaused();
  private readonly options: TeamPickerOptions;
  private teams: TeamPreset[] = [];
  private busy = false;
  private editing = false;

  constructor(options: TeamPickerOptions) {
    this.options = options;
  }

  public open(): void {
    const exit = button("muted", () => this.back(), "返回");
    this.dialog.id = "team-picker";
    this.dialog.setAttribute("aria-label", "常用队伍");
    this.note.setAttribute("role", "status");
    const storage = cloudTeams() ? "账号同步" : "本机保存";
    this.dialog.append(
      el("header", "", el("strong", "", "常用队伍"), el("small", "", storage), exit),
      this.panel,
      this.note,
    );
    this.dialog.oncancel = event => {
      event.preventDefault();
      this.back();
    };
    this.dialog.onkeydown = event => {
      event.stopPropagation();
      if (event.target instanceof HTMLInputElement || event.isComposing) {
        return;
      }
      if (event.key === "x") {
        this.back();
      } else if (event.key === "z" && !event.repeat && event.target instanceof HTMLButtonElement) {
        event.target.click();
      } else if (event.key.startsWith("Arrow")) {
        event.preventDefault();
        const buttons = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        const current =
          document.activeElement instanceof HTMLButtonElement ? buttons.indexOf(document.activeElement) : -1;
        const step = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1;
        buttons.at((current + step) % buttons.length)?.focus();
      }
    };
    document.body.append(this.dialog);
    globalScene.input.keyboard?.resetKeys();
    if (this.pauseGame) {
      globalScene.scene.pause();
    }
    this.dialog.showModal();
    this.sync({ type: "teams" });
  }

  private back(): void {
    if (this.editing && !this.busy) {
      this.list();
    } else if (!this.busy || !this.editing) {
      this.close();
    }
  }

  private close(): void {
    this.dialog.close();
    this.dialog.remove();
    this.sprites.destroy();
    globalScene.input.keyboard?.resetKeys();
    if (this.pauseGame) {
      globalScene.scene.resume();
    }
  }

  private async sync(request: TeamRequest): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.panel.inert = true;
    this.note.textContent = "正在同步队伍…";
    try {
      this.teams = await teamRequest(request);
      this.list();
      if (request.type !== "teams") {
        this.note.textContent = request.type === "save-team" ? "已保存队伍" : "已删除队伍";
      }
    } catch (error) {
      if (request.type === "teams") {
        this.teams = cachedTeams();
        this.list();
        this.note.textContent = "未能同步，当前显示本机缓存";
      } else {
        this.note.textContent = messages[error instanceof Error ? error.message : ""] ?? "保存失败，请检查连接后再试";
      }
    } finally {
      this.busy = false;
      this.panel.inert = false;
    }
  }

  private pick(ids: number[]): void {
    const error = this.options.onPick?.([...ids]);
    if (error) {
      this.note.textContent = error;
      return;
    }
    this.close();
  }

  private list(): void {
    if (!this.dialog.open) {
      return;
    }
    this.editing = false;
    this.panel.replaceChildren();
    const free = Array.from({ length: TEAM_SLOTS }, (_, i) => i + 1).find(
      slot => !this.teams.some(team => team.slot === slot),
    );
    const { current } = this.options;
    const actions = el("div", "team-tools");
    if (free) {
      const draft = { slot: free, name: `队伍 ${free}`, team: [] };
      if (current.length > 0) {
        actions.append(
          button("primary save-current", () => this.edit({ ...draft, team: [...current] }), "保存当前队伍"),
        );
      }
      actions.append(button("new-team", () => this.edit(draft), "＋ 新建队伍"));
    } else {
      actions.append(el("small", "", "收藏已满，可编辑或删除已有队伍"));
    }
    actions.append(el("small", "count", `${this.teams.filter(t => t.slot > 0).length} / ${TEAM_SLOTS}`));
    this.panel.append(actions);
    this.note.textContent = this.options.duel
      ? "对战按顺序出场，锁定后逐只选道具。"
      : "自动保留上次单人开局的阵容，载入时沿用当前配招。";
    if (this.teams.length === 0) {
      this.panel.append(
        el(
          "div",
          "team-empty",
          this.sprites.add(4),
          el("b", "", "还没有收藏的队伍"),
          el("small", "", "新建队伍，或从单人选队界面保存阵容。"),
        ),
      );
    }
    for (const preset of this.teams) {
      this.panel.append(this.row(preset));
    }
    this.panel.scrollTop = 0;
  }

  private row(preset: TeamPreset): HTMLElement {
    const { name, team, slot } = preset;
    const row = el("section", "saved-team");
    row.dataset.slot = String(slot);
    const names = team.map(id => this.choices.find(choice => choice.id === id)?.name ?? "未解锁");
    const info = el(
      "div",
      "team-summary",
      el("b", "", slot === 0 ? "上次出战" : name),
      el("small", "", names.join(" · ")),
    );
    const party = el("div", "team-icons");
    for (const id of team) {
      if (this.choices.some(choice => choice.id === id)) {
        party.append(this.sprites.add(id));
      }
    }
    const actions = el("div", "team-actions");
    if (slot > 0) {
      actions.append(button("edit", () => this.edit(preset), "编辑"));
    }
    if (this.options.onPick) {
      actions.append(button("primary use-team", () => this.pick(team), this.options.duel ? "选用" : "载入"));
    } else if (!slot) {
      const next = Array.from({ length: TEAM_SLOTS }, (_, i) => i + 1).find(
        n => !this.teams.some(item => item.slot === n),
      );
      if (next) {
        actions.append(button("edit", () => this.edit({ ...preset, slot: next, name: `队伍 ${next}` }), "收藏"));
      }
    }
    row.append(info, party, actions);
    return row;
  }

  private edit(preset: TeamPreset): void {
    this.editing = true;
    this.panel.replaceChildren();
    const draft = preset.team.filter(id => this.choices.some(item => item.id === id));
    const name = el("input", "team-name");
    name.setAttribute("aria-label", "队伍名称");
    name.maxLength = 20;
    name.value = preset.name;
    const save = button(
      "primary save-team",
      () => this.sync({ type: "save-team", slot: preset.slot, name: name.value.trim(), team: draft }),
      "保存",
    );
    const toolbar = el("div", "team-tools", name, save);
    if (this.options.onPick) {
      toolbar.append(button("use-team", () => this.pick(draft), "直接使用"));
    }
    if (this.teams.some(t => t.slot === preset.slot)) {
      const remove = button(
        "danger",
        () => {
          const confirm = button("danger", () => this.sync({ type: "delete-team", slot: preset.slot }), "确认删除");
          remove.replaceWith(confirm);
        },
        "删除",
      );
      toolbar.append(remove);
    }
    const lineup = el("div", "editor-members");
    const grid = el("div", "team-grid");
    const filter = el("input", "team-filter");
    filter.placeholder = "名字 / 编号";
    filter.setAttribute("aria-label", "搜索已解锁的宝可梦");
    const pager = el("span", "page");
    let page = 0;
    const prev = button(
      "prev",
      () => {
        page--;
        refresh();
      },
      "上一页",
    );
    const next = button(
      "next",
      () => {
        page++;
        refresh();
      },
      "下一页",
    );
    const toggle = (id: number) => {
      const i = draft.indexOf(id);
      if (i >= 0) {
        draft.splice(i, 1);
      } else if (draft.length < 6) {
        draft.push(id);
      }
      refresh();
    };
    const refresh = () => {
      const term = filter.value.trim().toLowerCase();
      const pool = this.choices.filter(
        item => item.name.toLowerCase().includes(term) || String(item.id).includes(term),
      );
      const pages = Math.max(1, Math.ceil(pool.length / pageSize));
      pager.textContent = `${page + 1} / ${pages}`;
      prev.disabled = page === 0;
      next.disabled = page + 1 >= pages;
      save.disabled = draft.length === 0;
      toolbar.querySelectorAll("button.use-team").forEach(node => node.toggleAttribute("disabled", draft.length === 0));
      lineup.replaceChildren(el("small", "", `${draft.length} / 6`));
      for (const id of draft) {
        const member = button("member", () => toggle(id), this.sprites.add(id), "×");
        member.title = `移除${speciesDataRegistry.getSpecies(id).getName()}`;
        lineup.append(member);
      }
      grid.replaceChildren();
      for (const item of pool.slice(page * pageSize, (page + 1) * pageSize)) {
        const card = button("candidate", () => toggle(item.id), this.sprites.add(item.id), el("small", "", item.name));
        card.dataset.id = String(item.id);
        card.disabled = draft.length === 6 && !draft.includes(item.id);
        card.setAttribute("aria-pressed", String(draft.includes(item.id)));
        grid.append(card);
      }
      if (pool.length === 0) {
        grid.append(el("small", "", "没有匹配的伙伴"));
      }
      this.note.textContent = "按选择顺序出场，第一只为首发。点选已选成员可移除。";
    };
    filter.oninput = () => {
      page = 0;
      refresh();
    };
    this.panel.append(toolbar, lineup, el("div", "team-tools", filter, prev, pager, next), grid);
    this.panel.scrollTop = 0;
    refresh();
  }
}

export function openTeamPicker(options: TeamPickerOptions): void {
  if (!document.getElementById("team-picker")) {
    new TeamPicker(options).open();
  }
}
