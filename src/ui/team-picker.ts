import type { TeamPreset, TeamRequest } from "#api/duo-api";
import { globalScene } from "#app/global-scene";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { allMoves } from "#data/data-lists";
import { MoveCategory } from "#enums/move-category";
import { PokemonType } from "#enums/pokemon-type";
import { cachedTeams, cloudTeams, TEAM_SLOTS, teamRequest } from "#system/team-presets";
import i18next from "i18next";
import { button, el } from "./duo/elements";
import { duelForms, duelMoves, duelSpeciesId, duelSpeciesName } from "./duo/evolutions";
import { DuoSprites } from "./duo/sprites";
import "./team-picker.css";

interface TeamPickerOptions {
  current: readonly number[];
  forms?: readonly number[];
  moves?: number[][];
  onPick?: (ids: number[], forms: number[], moves: number[][]) => string | undefined;
  duel?: boolean;
}

interface Choice {
  starter: number;
  starterName: string;
  id: number;
  name: string;
}

const messages: Record<string, string> = {
  locked_starter: "队伍中有暂未解锁的宝可梦",
  invalid_name: "请输入 1 到 20 个可见字符作为队名",
  invalid_team: "请选择 1 至 6 只不同的初始伙伴，并检查进化分支和招式",
  login_required: "请重新登录后再试",
  storage_full: "无法保存，请检查浏览器存储空间",
};
const pageSize = 12;

function legalMoves(id: number, moves: number[]): number[] {
  if (moves.length === 0) {
    return [];
  }
  const learnable = duelMoves(id);
  return moves.filter(move => allMoves[move] && learnable.includes(move));
}

const categories = {
  [MoveCategory.PHYSICAL]: "物理",
  [MoveCategory.SPECIAL]: "特殊",
  [MoveCategory.STATUS]: "变化",
};

function moveCard(id: number, toggle: () => void): HTMLButtonElement {
  const move = allMoves[id];
  const type = i18next.t(`pokemonInfo:type.${PokemonType[move.type].toLowerCase()}`);
  const power = move.power > 0 ? move.power : "—";
  const accuracy = move.accuracy > 0 ? move.accuracy : "—";
  const card = button(
    "move-option",
    toggle,
    el("b", "", move.name),
    el("small", "move-type", `${type} · ${categories[move.category]}`),
    el("small", "move-stats", `威力 ${power}　命中 ${accuracy}　PP ${move.pp}`),
    el("small", "move-effect", move.effect),
  );
  card.dataset.id = String(id);
  return card;
}

class TeamPicker {
  private readonly dialog = el("dialog", "team-picker");
  private readonly panel = el("div", "team-panel");
  private readonly note = el("p", "team-note");
  private readonly sprites = new DuoSprites();
  private readonly choices: Choice[];
  private readonly pauseGame = !globalScene.scene.isPaused();
  private readonly options: TeamPickerOptions;
  private teams: TeamPreset[] = [];
  private busy = false;
  private editing = false;
  private finishMoves: (() => void) | undefined;

  constructor(options: TeamPickerOptions) {
    this.options = options;
    this.choices = speciesDataRegistry
      .getAllStarters()
      .filter(id => globalScene.gameData.dexData[id]?.caughtAttr)
      .flatMap(starter => {
        const starterName = speciesDataRegistry.getSpecies(starter).getName();
        return (options.duel ? duelForms(starter) : [starter]).map(id => ({
          starter,
          starterName,
          id,
          name: options.duel ? duelSpeciesName(id) : starterName,
        }));
      });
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
        this.focusButton(event.key);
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

  private focusButton(key: string): void {
    const buttons = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const current = document.activeElement instanceof HTMLButtonElement ? buttons.indexOf(document.activeElement) : -1;
    const step = ["ArrowUp", "ArrowLeft"].includes(key) ? -1 : 1;
    buttons.at((current + step) % buttons.length)?.focus();
  }

  private back(): void {
    if (this.finishMoves) {
      this.finishMoves();
    } else if (this.editing && !this.busy) {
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

  private members({ team, forms }: TeamPreset): (Choice | undefined)[] {
    return team.map((starter, index) => {
      const id = this.options.duel ? (forms?.[index] ?? starter) : starter;
      return this.choices.find(item => item.starter === starter && item.id === id);
    });
  }

  private pick(ids: number[], forms: number[], moves: number[][] = []): void {
    const requested = ids.map((_, index) => (this.options.duel ? [...(moves[index] ?? [])] : []));
    if (requested.some((set, index) => legalMoves(forms[index], set).length !== set.length)) {
      this.note.textContent = "队伍中有不可用的招式，请重新编辑";
      return;
    }
    const error = this.options.onPick?.([...ids], [...forms], requested);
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
    const { current, forms, moves } = this.options;
    const actions = el("div", "team-tools");
    if (free) {
      const draft = { slot: free, name: `队伍 ${free}`, team: [] };
      if (current.length > 0) {
        actions.append(
          button(
            "primary save-current",
            () => this.edit({ ...draft, team: [...current], forms: [...(forms ?? current)], moves: moves ?? [] }),
            "保存当前队伍",
          ),
        );
      }
      actions.append(button("new-team", () => this.edit(draft), "＋ 新建队伍"));
    } else {
      actions.append(el("small", "", "收藏已满，可编辑或删除已有队伍"));
    }
    actions.append(el("small", "count", `${this.teams.filter(t => t.slot > 0).length} / ${TEAM_SLOTS}`));
    this.panel.append(actions);
    this.note.textContent = this.options.duel
      ? "可自由选择进化分支和招式。单人模式使用初始伙伴和单人配招。"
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
    const members = this.members(preset);
    const names = members.map((item, i) => {
      const count = this.options.duel ? preset.moves?.[i]?.length : 0;
      return item ? item.name + (count ? `（${count}招）` : "") : "不可用";
    });
    const info = el(
      "div",
      "team-summary",
      el("b", "", slot === 0 ? "上次出战" : name),
      el("small", "", names.join(" · ")),
    );
    const party = el("div", "team-icons");
    for (const item of members) {
      if (item) {
        party.append(this.sprites.add(item.id));
      }
    }
    const actions = el("div", "team-actions");
    if (slot > 0) {
      actions.append(button("edit", () => this.edit(preset), "编辑"));
    }
    if (this.options.onPick) {
      const use = () => {
        if (this.options.duel && members.includes(undefined)) {
          this.note.textContent = "队伍中有未解锁的伙伴或不可用的进化分支，请重新编辑";
          return;
        }
        this.pick(team, this.options.duel ? (preset.forms ?? team) : team, preset.moves);
      };
      actions.append(button("primary use-team", use, this.options.duel ? "选用" : "载入"));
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

  private search(query: string): Choice[] {
    const term = query.trim().toLowerCase();
    if (!term) {
      return this.choices;
    }
    const exact: Choice[] = [];
    const family: Choice[] = [];
    const partial: Choice[] = [];
    for (const item of this.choices) {
      const name = item.name.toLowerCase();
      if (name === term || String(duelSpeciesId(item.id)) === term) {
        exact.push(item);
      } else if (item.starterName.toLowerCase().includes(term) || String(item.starter) === term) {
        family.push(item);
      } else if (name.includes(term) || String(duelSpeciesId(item.id)).includes(term)) {
        partial.push(item);
      }
    }
    return [...exact, ...family, ...partial];
  }

  private saveDraft(preset: TeamPreset, name: string, draft: Choice[], moves: number[][]): void {
    const team = draft.map(item => item.starter);
    // Solo edits can reorder the starters. Keep their duel choices attached to the starter, not the slot.
    const forms = draft.map(item => {
      if (this.options.duel) {
        return item.id;
      }
      return preset.forms?.[preset.team.indexOf(item.starter)] ?? item.starter;
    });
    if (new Set(forms.map(duelSpeciesId)).size !== forms.length) {
      this.note.textContent = "队中有重复的对战形态，请在双人对战里调整进化分支";
      return;
    }
    const data: TeamPreset = { slot: preset.slot, name: name.trim(), team };
    const customMoves = moves.some(set => set.length > 0);
    // The server validates explicit moves against the supplied species, including unevolved teams.
    if (customMoves || forms.some((id, index) => id !== team[index])) {
      data.forms = forms;
    }
    if (customMoves) {
      data.moves = moves;
    }
    this.sync({ type: "save-team", ...data });
  }

  private candidate(item: Choice, draft: Choice[], toggle: () => void): HTMLButtonElement {
    const card = button("candidate", toggle, this.sprites.add(item.id), el("small", "", item.name));
    const chosen = draft.find(member => member.starter === item.starter);
    if (this.options.duel) {
      const origin = item.starter === item.id ? "初始" : `来自${item.starterName}`;
      card.append(el("small", "origin", origin));
      card.title = `#${duelSpeciesId(item.id)} ${item.name} · ${origin}`;
      card.classList.toggle("alternative", !!chosen && chosen !== item);
    }
    card.dataset.id = String(item.id);
    card.dataset.starter = String(item.starter);
    card.disabled =
      (!chosen && draft.length === 6)
      || draft.some(member => member.starter !== item.starter && duelSpeciesId(member.id) === duelSpeciesId(item.id));
    card.setAttribute("aria-pressed", String(chosen === item));
    return card;
  }

  /** Keep the team editor intact while editing this member's moves. Changes stay in the unsaved draft. */
  private editMoves(item: Choice, moves: number[], refresh: () => void): void {
    const previous = Array.from(this.panel.childNodes);
    const scrollTop = this.panel.scrollTop;
    this.finishMoves = () => {
      this.finishMoves = undefined;
      this.panel.replaceChildren(...previous);
      refresh();
      this.panel.scrollTop = scrollTop;
      this.panel.querySelector<HTMLButtonElement>(`.edit-moves[data-id="${item.id}"]`)?.focus({ preventScroll: true });
    };
    const done = button("primary done-moves", this.finishMoves, "完成");
    const reset = button(
      "reset-moves",
      () => {
        moves.length = 0;
        swap = -1;
        update();
      },
      "恢复默认",
    );
    const title = el("div", "move-tools", this.sprites.add(item.id), el("b", "", item.name), reset, done);
    const chosen = el("div", "chosen-moves");
    const pool = [...new Set(duelMoves(item.id))].filter(id => allMoves[id]);
    const grid = el("div", "move-grid");
    let swap = -1;
    const toggle = (id: number) => {
      const selected = moves.indexOf(id);
      if (selected >= 0) {
        moves.splice(selected, 1);
      } else if (swap >= 0) {
        moves[swap] = id;
      } else if (moves.length < 4) {
        moves.push(id);
      }
      swap = -1;
      update();
    };
    const cards = pool.map(id => moveCard(id, () => toggle(id)));
    grid.append(...cards);
    if (cards.length === 0) {
      grid.append(el("small", "", "此伙伴暂无可选招式，将使用自动配招。"));
    }
    const update = () => {
      chosen.replaceChildren(el("small", "", moves.length > 0 ? `${moves.length} / 4` : "自动配招 · 可选 1 至 4 招"));
      moves.forEach((id, index) => {
        const chip = button(
          "chosen-move",
          () => {
            swap = swap === index ? -1 : index;
            update();
          },
          allMoves[id].name,
        );
        chip.dataset.id = String(id);
        chip.setAttribute("aria-pressed", String(swap === index));
        chosen.append(chip);
      });
      cards.forEach((card, index) => {
        const selected = moves.includes(pool[index]);
        card.setAttribute("aria-pressed", String(selected));
        card.disabled = !selected && moves.length === 4 && swap < 0;
      });
      reset.disabled = moves.length === 0;
      this.note.textContent =
        swap >= 0
          ? `请选择新招式替换「${allMoves[moves[swap]].name}」。`
          : "点选下方招式可添加或移除。替换时，先点上方已选招式，再选新招式。";
    };
    this.panel.replaceChildren(title, chosen, grid);
    this.panel.scrollTop = 0;
    update();
    done.focus();
  }

  private member(item: Choice, moves: number[], remove: () => void, refresh: () => void): HTMLElement {
    const member = button("member", remove, this.sprites.add(item.id), "×");
    member.title = `移除${item.name}`;
    member.setAttribute("aria-label", member.title);
    member.dataset.id = String(item.id);
    if (!this.options.duel) {
      return member;
    }
    const edit = button(
      "edit-moves",
      () => this.editMoves(item, moves, refresh),
      moves.length > 0 ? `${moves.length} 招` : "配招",
    );
    edit.dataset.id = String(item.id);
    edit.setAttribute("aria-label", `为${item.name}配招`);
    edit.title = moves.length > 0 ? moves.map(id => allMoves[id].name).join(" · ") : "自动配招";
    return el("div", "member-slot", member, edit);
  }

  private edit(preset: TeamPreset): void {
    this.editing = true;
    this.panel.replaceChildren();
    const draft = this.members(preset).filter(item => item !== undefined);
    const moves = new Map<number, number[]>();
    for (const item of draft) {
      const set = preset.moves?.[preset.team.indexOf(item.starter)] ?? [];
      moves.set(item.starter, this.options.duel ? legalMoves(item.id, set) : [...set]);
    }
    const orderedMoves = () => draft.map(item => moves.get(item.starter) ?? []);
    const name = el("input", "team-name");
    name.setAttribute("aria-label", "队伍名称");
    name.maxLength = 20;
    name.value = preset.name;
    const save = button("primary save-team", () => this.saveDraft(preset, name.value, draft, orderedMoves()), "保存");
    const toolbar = el("div", "team-tools", name, save);
    if (this.options.onPick) {
      const use = () =>
        this.pick(
          draft.map(item => item.starter),
          draft.map(item => item.id),
          orderedMoves(),
        );
      toolbar.append(button("use-team", use, "直接使用"));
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
    filter.placeholder = this.options.duel ? "名称 / 编号 / 初始" : "名字 / 编号";
    filter.setAttribute("aria-label", this.options.duel ? "搜索初始伙伴和进化分支" : "搜索已解锁的宝可梦");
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
    const toggle = (item: Choice) => {
      const i = draft.findIndex(member => member.starter === item.starter);
      const previous = moves.get(item.starter) ?? [];
      const learnable = this.options.duel ? legalMoves(item.id, previous) : previous;
      if (draft[i] === item) {
        draft.splice(i, 1);
      } else if (
        draft.some(member => member.starter !== item.starter && duelSpeciesId(member.id) === duelSpeciesId(item.id))
      ) {
        return;
      } else if (i >= 0) {
        draft[i] = item;
      } else if (draft.length < 6) {
        draft.push(item);
      }
      moves.set(item.starter, learnable);
      refresh();
      if (previous.length !== learnable.length) {
        this.note.textContent = "已移除此形态无法学习的招式，请确认配招";
      }
    };
    const refresh = () => {
      const pool = this.search(filter.value);
      const pages = Math.max(1, Math.ceil(pool.length / pageSize));
      pager.textContent = `${page + 1} / ${pages}`;
      prev.disabled = page === 0;
      next.disabled = page + 1 >= pages;
      save.disabled = draft.length === 0;
      toolbar.querySelectorAll("button.use-team").forEach(node => node.toggleAttribute("disabled", draft.length === 0));
      lineup.replaceChildren(el("small", "", `${draft.length} / 6`));
      for (const item of draft) {
        lineup.append(this.member(item, moves.get(item.starter)!, () => toggle(item), refresh));
      }
      grid.replaceChildren();
      for (const item of pool.slice(page * pageSize, (page + 1) * pageSize)) {
        grid.append(this.candidate(item, draft, () => toggle(item)));
      }
      if (pool.length === 0) {
        grid.append(el("small", "", "没有匹配的伙伴"));
      }
      this.note.textContent = this.options.duel
        ? "点同一初始的其他形态可替换。点成员下方配招，点成员移除。"
        : "按选择顺序出场，第一只为首发。点选已选成员可移除。";
    };
    filter.oninput = () => {
      page = 0;
      refresh();
    };
    this.panel.append(toolbar, lineup, el("div", "team-tools", filter, prev, pager, next), grid);
    this.panel.scrollTop = 0;
    refresh();
    if (draft.length < preset.team.length) {
      this.note.textContent = "已略过不可用的成员，请确认阵容后再保存";
    }
  }
}

export function openTeamPicker(options: TeamPickerOptions): void {
  if (!document.getElementById("team-picker")) {
    new TeamPicker(options).open();
  }
}
