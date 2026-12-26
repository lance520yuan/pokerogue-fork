import { pokerogueApi } from "#api/api";
import { loggedInUser } from "#app/account";
import { eventBus } from "#app/event-bus";
import { globalScene } from "#app/global-scene";
import { settings } from "#app/global-settings-manager";
import { bypassLogin } from "#constants/app-constants";
import { Button } from "#enums/buttons";
import { TextStyle } from "#enums/text-style";
import { UiMode } from "#enums/ui-mode";
import type { SettingsUpdateEventArgs } from "#types/event-bus-types";
import type { OptionSelectModeConfig } from "#types/ui-types";
import { OptionSelectUiHandler } from "#ui/option-select-ui-handler";
import { addTextObject } from "#ui/text";
import { addTitleBackdrop, addTitleHighlight, addTitleMark, TITLE_BUTTON_WIDTH, TITLE_INSET } from "#ui/title-screen";
import { fixedInt } from "#utils/common";
import i18next from "i18next";

const ROW_HEIGHT = 20;

export class TitleUiHandler extends OptionSelectUiHandler {
  private titleContainer: Phaser.GameObjects.Container;
  private usernameLabel: Phaser.GameObjects.Text;
  private playerCountLabel: Phaser.GameObjects.Text;
  private highlight: Phaser.GameObjects.Graphics;
  private rowHeight = ROW_HEIGHT;
  private rows: Phaser.GameObjects.Container;

  constructor() {
    super(UiMode.TITLE);
  }

  /** Respect the privacy setting even when it changes in the menu overlay. */
  private updateProfile(): void {
    const username = settings.display.hideUsername
      ? i18next.t(settings.isPlayerFemale ? "trainerNames:playerF" : "trainerNames:playerM")
      : (loggedInUser?.username ?? i18next.t("common:guest"));
    this.usernameLabel.setText(i18next.t("menu:loggedInAs", { username }));
    this.usernameLabel.setScale(Math.min(1 / 6, 145 / this.usernameLabel.width));
  }

  public override setup(): void {
    super.setup();

    this.titleContainer = addTitleBackdrop(globalScene)
      .setPosition(0, -globalScene.scaledCanvas.height)
      .setName("title")
      .setAlpha(0);
    this.getUi().add(this.titleContainer);

    this.usernameLabel = addTextObject(TITLE_INSET, 168, "", TextStyle.MESSAGE, { fontSize: "60px" }).setOrigin(0, 0.5);
    this.playerCountLabel = addTextObject(172, 168, "", TextStyle.MESSAGE, { fontSize: "60px" }).setOrigin(0, 0.5);
    this.titleContainer.add([addTitleMark(globalScene, TITLE_INSET, 29), this.usernameLabel, this.playerCountLabel]);

    this.optionSelectBg.setVisible(false);
    this.rows = globalScene.add.container(0, 0);
    this.highlight = addTitleHighlight(globalScene, TITLE_BUTTON_WIDTH, ROW_HEIGHT - 2);
    this.optionSelectContainer.addAt([this.rows, this.highlight], 0);

    eventBus.on("settings/update/success", ({ key }: SettingsUpdateEventArgs) => {
      if (key === "hideUsername" || key === "playerGender") {
        this.updateProfile();
      }
    });
  }

  private async updateTitleStats(): Promise<void> {
    const stats = await pokerogueApi.getGameTitleStats();
    if (this.active && stats) {
      this.playerCountLabel.setText(`${stats.playerCount} ${i18next.t("menu:playersOnline")}`);
      this.playerCountLabel.setScale(Math.min(1 / 6, 70 / this.playerCountLabel.width));
    }
  }

  /** Lay out the same options for keyboard, controller and direct pointer input. */
  private layoutOptions(count: number): void {
    const ui = this.getUi();
    const width = Math.max(TITLE_BUTTON_WIDTH, this.optionSelectBg.width);
    this.optionSelectContainer.setPosition(
      TITLE_INSET,
      -globalScene.scaledCanvas.height + (count > 5 ? 102 : 98) - (count * this.rowHeight) / 2,
    );
    this.optionSelectText.setPosition(17, (this.rowHeight - 16) / 2);
    this.highlight.setScale(width / TITLE_BUTTON_WIDTH, (this.rowHeight - 2) / (ROW_HEIGHT - 2));
    this.setCursor(this.cursor);

    this.rows.removeAll(true);
    for (let index = 0; index < count; index++) {
      const row = globalScene.add
        .rectangle(0, index * this.rowHeight, width, this.rowHeight - 2, 0x343553, 0.95)
        .setOrigin(0)
        .setInteractive({ useHandCursor: true });
      row.on("pointerover", () => {
        if (ui.mode === UiMode.TITLE) {
          this.setCursor(index);
        }
      });
      row.on("pointerdown", () => {
        if (ui.mode === UiMode.TITLE) {
          this.setCursor(index);
          ui.processInput(Button.ACTION);
        }
      });
      this.rows.add(row);
    }
  }

  public override setCursor(cursor: number): boolean {
    const changed = super.setCursor(cursor);
    if (this.cursorObj) {
      this.highlight.y = cursor * this.rowHeight;
      this.cursorObj.setPosition(10, this.highlight.y + this.rowHeight / 2 - 1);
    }
    return changed;
  }

  public override show(args: [OptionSelectModeConfig]): boolean {
    const [config] = args;
    const options = config.options.map(option => ({ ...option, color: TextStyle.MESSAGE }));
    // Fit continue, partner and duo between the title mark and the profile footer.
    this.rowHeight = Math.min(ROW_HEIGHT, Math.floor(114 / options.length));
    this.optionSelectText.setLineSpacing(12 + (this.rowHeight - 16) * 6);
    if (!super.show([{ ...config, options }])) {
      return false;
    }

    this.layoutOptions(options.length);
    this.updateProfile();
    if (!bypassLogin) {
      this.updateTitleStats();
      globalScene.titleStatsTimer = setInterval(() => this.updateTitleStats(), 60000);
    }
    this.fadeTitle(true);
    return true;
  }

  public override clear(): void {
    super.clear();
    if (globalScene.titleStatsTimer) {
      clearInterval(globalScene.titleStatsTimer);
      globalScene.titleStatsTimer = null;
    }
    this.fadeTitle(false);
  }

  /** Restore the battle message window as the title fades away. */
  private fadeTitle(visible: boolean): void {
    const targets = [this.titleContainer, this.getUi().getMessageHandler().bg];
    globalScene.tweens.killTweensOf(targets);
    globalScene.tweens.add({
      targets,
      duration: fixedInt(325),
      alpha: (target: Phaser.GameObjects.GameObject) => ((target === this.titleContainer) === visible ? 1 : 0),
      ease: "Sine.easeInOut",
    });
  }
}
