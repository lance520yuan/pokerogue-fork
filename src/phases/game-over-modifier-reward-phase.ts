import { audioManager } from "#app/global-audio-manager";
import { globalScene } from "#app/global-scene";
import { UiMode } from "#enums/ui-mode";
import { ModifierRewardPhase } from "#phases/modifier-reward-phase";
import type { ModifierTypeFunc } from "#types/modifier-types";
import i18next from "i18next";

export class GameOverModifierRewardPhase extends ModifierRewardPhase {
  public readonly phaseName = "GameOverModifierRewardPhase";
  private readonly dreamPartnerNames: string[];

  constructor(modifierTypeFunc: ModifierTypeFunc, dreamPartnerNames: string[] = []) {
    super(modifierTypeFunc);
    this.dreamPartnerNames = dreamPartnerNames;
  }

  public override async doReward(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();

    const newModifier = this.modifierType.newModifier();
    globalScene.addModifier(newModifier);

    audioManager.playSound("se/level_up_fanfare");

    await globalScene.ui.setMode(UiMode.MESSAGE);
    await globalScene.ui.fadeIn(250);
    const modifierName = this.modifierType.name;
    let message = i18next.t("battle:rewardGain", { modifierName });
    const partners = this.dreamPartnerNames;
    if (partners.length > 0) {
      message = i18next.language.startsWith("zh")
        ? `与梦定宝可梦${partners.join("和")}一起通关！\n额外获得 ${modifierName}（5 抽）！`
        : `You won with your dream ${partners.length > 1 ? "partners" : "partner"} ${partners.join(" and ")}!\nYou earned an extra ${modifierName} (5 pulls)!`;
    }
    globalScene.ui.showText(message, {
      callback: () => {
        globalScene.time.delayedCall(1500, () => globalScene.arenaBg.setVisible(true));
        resolve();
      },
      prompt: true,
      promptDelay: 1500,
    });

    return await promise;
  }
}
