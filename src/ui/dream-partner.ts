import { audioManager } from "#app/global-audio-manager";
import { globalScene } from "#app/global-scene";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { allAbilities } from "#data/data-lists";
import { UiMode } from "#enums/ui-mode";
import { MAX_DREAM_PARTNERS } from "#system/dream-partner";
import type { StarterSpeciesId } from "#types/starter-species-id";
import { DuoSprites } from "#ui/duo/sprites";
import { getCachedUrl } from "#utils/fetch-utils";
import i18next from "i18next";
import "./dream-partner.css";

const dreams = {
  zh: {
    title: "梦定宝可梦",
    questions: [
      ["梦里捡到一张车票，终点是哪片地区？", "关都 · 城都", "丰缘 · 神奥", "合众 · 卡洛斯", "阿罗拉 · 伽勒尔 · 帕底亚"],
      ["下车后，远处传来一声呼唤。你往哪走？", "穿过萤火森林", "沿着浪花追去", "登上赤色山脊", "走进月下遗迹"],
      ["伙伴被困在风暴里，你会怎么做？", "迎风冲过去", "撑起帐篷保护它", "用镜光引它脱险", "绕开风眼，抄近路"],
    ],
    info: "每位训练家可以选择两只伙伴。答完三道题，先看看和你契合的宝可梦，再决定是否选择它。",
    second: "第一只伙伴会保留。答完题就能预览第二只，确定前可以重选。",
    reunion: [
      "风还没停，它已经跑到你身边，和你并肩迎风。",
      "你为它撑起帐篷，它却把最暖和的角落留给了你。",
      "你晃了晃镜子。远处，一道光也朝你闪了两下。",
      "你绕过风眼，发现它也选了同一条近路。",
    ],
    preview: ["第一只伙伴 · 预览", "第二只伙伴 · 预览"],
    notice: "现在可以反复重选。点「确定选择」后，伙伴就不能更换了。",
    choose: "确定选择",
    reroll: "换一只",
    restart: "重新答题",
    another: "再选一只",
    back: "上一步",
    close: "返回主页",
    busy: "正在寻找你的伙伴…",
    saving: "正在记录你的选择…",
    error: "暂时无法匹配伙伴，请检查网络或刷新后重试。",
    saveError: "暂时无法核实选择。请检查网络和存储空间，或刷新查看已选伙伴。",
    retry: "重试",
    retrySave: "重试确认",
    details: "六项个体值全满 · 全部可学招式解锁",
    hidden: "梦特",
    passive: "被动",
    find: "在初始宝可梦选择界面，找金色底框，进入「管理招式」配招。",
    reward: "带任一伙伴、其进化或融合形态通关，额外获得 1 张中级扭蛋券（5 抽）。两只同队也只奖励一次。",
  },
  en: {
    title: "Dream Partner",
    questions: [
      [
        "A ticket appears in your dream. Where does it lead?",
        "Kanto · Johto",
        "Hoenn · Sinnoh",
        "Unova · Kalos",
        "Alola · Galar · Paldea",
      ],
      [
        "A distant cry calls to you. Which path do you take?",
        "Firefly forest",
        "Foaming shore",
        "Red mountain ridge",
        "Moonlit ruins",
      ],
      [
        "Your partner is trapped in a storm. What do you do?",
        "Charge into the wind",
        "Build a shelter",
        "Signal with a mirror",
        "Race around the storm",
      ],
    ],
    info: "You can choose two partners. Answer three questions to preview a match before you decide.",
    second: "Your first partner stays with you. Answer three questions to preview a second partner.",
    reunion: [
      "Before the storm breaks, your partner is already at your side, facing the wind with you.",
      "You pitched the tent. Your partner saved you the warmest corner.",
      "You tilt your mirror. A light in the distance blinks back twice.",
      "You skirt the eye of the storm. Your partner took the same shortcut.",
    ],
    preview: ["First partner · Preview", "Second partner · Preview"],
    notice: "Try as many matches as you like. Once confirmed, your choice is permanent.",
    choose: "Confirm choice",
    reroll: "Try another",
    restart: "Retake quiz",
    another: "Choose a second",
    back: "Back",
    close: "Return to title",
    busy: "Finding your partner…",
    saving: "Saving your choice…",
    error: "Couldn’t find a match. Check your connection or refresh and try again.",
    saveError: "Couldn’t verify your choice. Check your connection and storage, or refresh to see your partners.",
    retry: "Try again",
    retrySave: "Retry confirmation",
    details: "All six IVs maxed · All learnable moves unlocked",
    hidden: "Hidden Ability",
    passive: "Passive",
    find: "Look for gold tiles in starter selection and use Manage Moves to pick your moves.",
    reward:
      "Win with either partner, its evolution or a fusion for an extra Egg Voucher Plus (5 pulls). Bringing both earns the bonus once.",
  },
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (string | Node)[]) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function button(label: string, action: () => void, style = ""): HTMLButtonElement {
  const node = element("button", style, label);
  node.type = "button";
  node.onclick = action;
  return node;
}

export function openDreamPartner(): void {
  if (globalScene.ui.mode !== UiMode.TITLE || document.querySelector("dialog[open]")) {
    return;
  }
  const t = i18next.language.startsWith("zh") ? dreams.zh : dreams.en;
  const dialog = document.createElement("dialog");
  const sprites = new DuoSprites();
  const answers: number[] = [];
  const { gameData } = globalScene;
  let busy = false;
  let choosing = false;
  dialog.id = "dream-partner";
  dialog.setAttribute("aria-label", t.title);
  dialog.style.backgroundImage = `url("${getCachedUrl("images/arenas/space_bg.png")}")`;
  const panel = element("section", "");
  panel.setAttribute("aria-live", "polite");
  const exit = button("×", close, "exit");
  exit.setAttribute("aria-label", t.close);
  dialog.append(element("header", "", element("strong", "", "✦  ", t.title), exit), panel);
  document.body.append(dialog);
  globalScene.input.keyboard?.resetKeys();
  globalScene.scene.pause();
  dialog.showModal();

  function close(): void {
    if (busy) {
      return;
    }
    sprites.destroy();
    dialog.close();
    dialog.remove();
    globalScene.input.keyboard?.resetKeys();
    globalScene.scene.resume();
  }

  function back(): void {
    if (busy) {
      return;
    }
    if (choosing && answers.length > 0) {
      answers.pop();
      quiz();
    } else if (choosing && gameData.dreamPartnerIds.length > 0) {
      roster();
    } else {
      close();
    }
  }

  function show(...nodes: HTMLElement[]): void {
    panel.replaceChildren(...nodes);
    panel.querySelector("button")?.focus({ preventScroll: true });
    dialog.scrollTop = 0;
  }

  function quiz(): void {
    choosing = true;
    sprites.clear();
    const step = answers.length;
    if (step === t.questions.length) {
      void requestPartner();
      return;
    }
    const [prompt, ...choices] = t.questions[step];
    const buttons = choices.map((choice, i) =>
      button(choice, () => {
        answers.push(i);
        audioManager.playSound("ui/select");
        quiz();
      }),
    );
    show(
      element("strong", "progress", `0${step + 1}  /  03`),
      element("h2", "", prompt),
      element("div", "choices", ...buttons),
      ...(step ? [] : [element("p", "", gameData.dreamPartnerIds.length > 0 ? t.second : t.info)]),
      ...(step || gameData.dreamPartnerIds.length > 0 ? [button(t.back, back, "back")] : []),
    );
  }

  async function requestPartner(confirmedId?: StarterSpeciesId): Promise<void> {
    if (busy) {
      return;
    }
    busy = true;
    exit.disabled = true;
    sprites.clear();
    show(element("h2", "", confirmedId == null ? t.busy : t.saving));
    try {
      if (confirmedId == null) {
        const id = await gameData.previewDreamPartner([answers[0], answers[1], answers[2]]);
        preview(id);
      } else {
        await gameData.confirmDreamPartner(confirmedId);
        roster();
        audioManager.playSound("se/level_up_fanfare");
      }
    } catch (error) {
      console.error(error);
      show(
        ...(confirmedId == null ? [] : [partner(confirmedId)]),
        element("p", "", confirmedId == null ? t.error : t.saveError),
        button(confirmedId == null ? t.retry : t.retrySave, () => requestPartner(confirmedId), "primary"),
        button(t.back, back, "back"),
      );
    } finally {
      busy = false;
      exit.disabled = false;
    }
  }

  function partner(id: StarterSpeciesId): HTMLElement {
    const species = speciesDataRegistry.getSpecies(id);
    const hidden = allAbilities[species.abilityHidden].name;
    const passive = allAbilities[speciesDataRegistry.getPassive(id, 0)].name;
    return element(
      "div",
      "partner",
      sprites.add(id),
      element(
        "div",
        "",
        element("h2", "", species.getName()),
        element("p", "", t.hidden, " · ", hidden),
        element("p", "", t.passive, " · ", passive),
      ),
    );
  }

  function preview(id: StarterSpeciesId): void {
    show(
      element("strong", "path", t.preview[gameData.dreamPartnerIds.length]),
      partner(id),
      element("p", "reunion", t.reunion[answers[2]]),
      element("strong", "path", t.details),
      element("p", "", t.notice),
      element(
        "div",
        "actions",
        // Focus a reversible action so pressing the answer key twice can't confirm a permanent choice.
        button(t.reroll, () => requestPartner(), "reroll"),
        button(t.choose, () => requestPartner(id), "primary"),
        button(
          t.restart,
          () => {
            answers.length = 0;
            quiz();
          },
          "back",
        ),
      ),
    );
  }

  function roster(): void {
    choosing = false;
    answers.length = 0;
    const ids = gameData.dreamPartnerIds;
    show(
      element("div", ids.length > 1 ? "pair" : "", ...ids.map(partner)),
      element("strong", "path", t.details),
      element("p", "", t.find),
      element("p", "reward", t.reward),
      element(
        "div",
        "actions",
        button(t.close, close, "primary"),
        ...(ids.length < MAX_DREAM_PARTNERS ? [button(t.another, quiz, "another")] : []),
      ),
    );
  }

  dialog.oncancel = event => {
    event.preventDefault();
    back();
  };
  dialog.onkeydown = event => {
    event.stopPropagation();
    const key = event.key.toLowerCase();
    if (key.startsWith("arrow")) {
      event.preventDefault();
      const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const current =
        document.activeElement instanceof HTMLButtonElement ? buttons.indexOf(document.activeElement) : -1;
      const offset = key === "arrowup" || key === "arrowleft" ? -1 : 1;
      buttons.at((current + offset) % buttons.length)?.focus();
    } else if (key === "x" || key === "z" || key === "enter") {
      event.preventDefault();
      if (!event.repeat) {
        if (key === "x") {
          back();
        } else if (document.activeElement instanceof HTMLButtonElement) {
          document.activeElement.click();
        }
      }
    }
  };
  if (gameData.dreamPartnerIds.length > 0) {
    roster();
  } else {
    quiz();
  }
}
