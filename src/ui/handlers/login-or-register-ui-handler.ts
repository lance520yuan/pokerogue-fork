import { globalScene } from "#app/global-scene";
import { Button } from "#enums/buttons";
import { TextStyle } from "#enums/text-style";
import { UiMode } from "#enums/ui-mode";
import type { ModalConfig } from "#types/ui-types";
import type { InputFieldConfig } from "#ui/form-modal-ui-handler";
import { LoginRegisterInfoContainerUiHandler } from "#ui/login-register-info-container-ui-handler";
import { getTextColor } from "#ui/text";
import { addTitleHighlight, addTitleMark, TITLE_BUTTON_WIDTH, TITLE_INSET } from "#ui/title-screen";
import i18next from "i18next";
import Phaser from "phaser";

export class LoginOrRegisterUiHandler extends LoginRegisterInfoContainerUiHandler {
  private highlight: Phaser.GameObjects.Graphics;
  private arrow: Phaser.GameObjects.Image;

  public override getModalTitle(): string {
    return "";
  }

  public override getWidth(): number {
    return TITLE_BUTTON_WIDTH;
  }

  public override getHeight(): number {
    return 44;
  }

  public override getMargin(): [number, number, number, number] {
    return [0, globalScene.scaledCanvas.width - 2 * TITLE_INSET - this.getWidth(), 32, 0];
  }

  public override getButtonLabels(): string[] {
    return [i18next.t("menu:login"), i18next.t("menu:register")];
  }

  public override getInputFieldConfigs(): InputFieldConfig[] {
    return [];
  }

  public override setup(): void {
    super.setup();
    this.modalBg.setVisible(false);
    this.modalContainer.disableInteractive();
    this.modalContainer.add(addTitleMark(globalScene, 0, -23));
    this.highlight = addTitleHighlight(globalScene, this.getWidth(), 20);
    this.highlight.x = -this.getWidth() / 2;
    this.arrow = globalScene.add.image(10 - this.getWidth() / 2, 10, "cursor");
    this.setCursor(0);

    this.buttonBgs.forEach((bg, index) => {
      bg.setSize(this.getWidth(), 20)
        .setTintMode(Phaser.TintModes.FILL)
        .setTint(0x343553)
        .off("pointerover")
        .off("pointerout")
        .on("pointerover", () => {
          if (this.getUi().mode === UiMode.LOGIN_OR_REGISTER && !this.tween?.isPlaying()) {
            this.setCursor(index);
          }
        });
      if (bg.input) {
        bg.input.hitArea.setSize(bg.width, bg.height);
        bg.input.cursor = "pointer";
      }
      const label = this.buttonLabels[index];
      label
        .setPosition(17 - bg.width / 2, 10)
        .setOrigin(0, 0.5)
        .setFontSize(96)
        .setColor(getTextColor(TextStyle.MESSAGE))
        .setShadowColor(getTextColor(TextStyle.MESSAGE, true));
      label.setScale(Math.min(1 / 6, (bg.width - 22) / label.width));
    });
  }

  public override updateContainer(config: ModalConfig): void {
    super.updateContainer(config);
    this.buttonContainers.forEach((button, i) => button.setPosition(this.getWidth() / 2, i * 24));
    this.errorMessage.setPosition(0, 48);
    this.setCursor(0);
  }

  public override setCursor(cursor: number): boolean {
    const changed = super.setCursor(cursor);
    this.buttonContainers[cursor].addAt([this.highlight, this.arrow], 1);
    return changed;
  }

  public override processInput(button: Button): boolean {
    if (button === Button.UP || button === Button.DOWN) {
      return this.getUi().setCursor(1 - this.cursor);
    }
    if (button === Button.SUBMIT || button === Button.ACTION) {
      const action = this.cursor === 0 ? this.submitAction : this.cancelAction;
      action?.();
      return true;
    }
    return false;
  }

  public override show(args: [ModalConfig]): boolean {
    this.showInfoContainer(args[0], TITLE_INSET + 2, 113);
    return super.show(args);
  }
}
