import { speciesDataRegistry } from "#app/global-species-data-registry";
import { Button } from "#enums/buttons";
import { GameManager } from "#test/framework/game-manager";
import { openDreamPartner } from "#ui/dream-partner";
import { DuoSprites } from "#ui/duo/sprites";
import Phaser from "phaser";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

describe("Dream partner dialog", () => {
  let phaserGame: Phaser.Game;
  let game: GameManager;

  beforeAll(() => {
    phaserGame = new Phaser.Game({ type: Phaser.HEADLESS });
  });

  beforeEach(async () => {
    game = new GameManager(phaserGame);
    await game.runToTitle();
    Object.assign(game.scene.scene, { pause: vi.fn(), resume: vi.fn() });
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) {
        this.open = true;
      },
      close(this: HTMLDialogElement) {
        this.open = false;
      },
    });
    vi.spyOn(DuoSprites.prototype, "add").mockImplementation(() => document.createElement("canvas"));
  });

  afterEach(() => {
    document.querySelector<HTMLButtonElement>("#dream-partner .exit")?.click();
  });

  function click(selector: string): void {
    const button = document.querySelector<HTMLButtonElement>(`#dream-partner ${selector}`);
    expect(button).toBeTruthy();
    button?.click();
  }

  function answerQuiz(): void {
    click(".choices button:nth-child(2)");
    click(".choices button:nth-child(4)");
    click(".choices button:nth-child(2)");
  }

  it("opens from the title, accepts keyboard controls and returns to the title", async () => {
    game.scene.ui.processInput(Button.DOWN);
    game.scene.ui.processInput(Button.ACTION);
    await vi.dynamicImportSettled();
    const dialog = document.querySelector<HTMLDialogElement>("#dream-partner");
    expect(dialog?.open).toBe(true);
    dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "z" }));
    expect(dialog?.querySelector(".progress")?.textContent).toContain("02");
    dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    expect(dialog?.querySelector(".progress")?.textContent).toContain("01");
    dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    expect(dialog?.isConnected).toBe(false);
  });

  it("allows backing up and cancelling without choosing a partner", () => {
    const { gameData } = game.scene;
    openDreamPartner();
    click(".choices button");
    click(".back");
    expect(document.querySelector(".progress")?.textContent).toContain("01");
    click(".exit");
    expect(gameData.dreamPartnerId).toBeUndefined();
    expect(game.scene.scene.resume).toHaveBeenCalledOnce();
  });

  it("previews a match and allows rerolling, retaking the quiz or exiting without a commitment", async () => {
    const { gameData } = game.scene;
    const preview = vi.spyOn(gameData, "previewDreamPartner");
    const confirm = vi.spyOn(gameData, "confirmDreamPartner");
    openDreamPartner();
    answerQuiz();
    const first = await preview.mock.results[0].value;
    expect(preview).toHaveBeenCalledWith([1, 3, 1]);
    expect(document.querySelector(".partner h2")?.textContent).toBe(speciesDataRegistry.getSpecies(first).getName());
    expect(document.querySelectorAll(".partner p")).toHaveLength(2);
    expect(document.activeElement).toBe(document.querySelector(".reroll"));
    click(".reroll");
    const second = await preview.mock.results[1].value;
    expect(second).not.toBe(first);
    expect(preview).toHaveBeenLastCalledWith([1, 3, 1]);
    expect(document.querySelector(".partner h2")?.textContent).toBe(speciesDataRegistry.getSpecies(second).getName());
    click(".back");
    expect(document.querySelector(".progress")?.textContent).toContain("01");
    answerQuiz();
    await preview.mock.results[2].value;
    click(".exit");
    expect(confirm).not.toHaveBeenCalled();
    expect(gameData.dreamPartnerIds).toEqual([]);
  });

  it("keeps the first partner while choosing a second and shows both when reopened", async () => {
    const { gameData } = game.scene;
    const preview = vi.spyOn(gameData, "previewDreamPartner");
    const confirm = vi.spyOn(gameData, "confirmDreamPartner");
    openDreamPartner();
    answerQuiz();
    await preview.mock.results[0].value;
    click(".reroll");
    const first = await preview.mock.results[1].value;
    click(".actions .primary");
    await confirm.mock.results[0].value;
    expect(confirm).toHaveBeenCalledWith(first);
    click(".primary");
    openDreamPartner();
    click(".another");
    click(".back");
    expect(document.querySelector(".partner h2")?.textContent).toBe(speciesDataRegistry.getSpecies(first).getName());
    click(".another");
    answerQuiz();
    const second = await preview.mock.results[2].value;
    expect(second).not.toBe(first);
    expect(gameData.dreamPartnerIds).toEqual([first]);
    click(".actions .primary");
    await confirm.mock.results[1].value;
    expect(confirm).toHaveBeenLastCalledWith(second);
    expect(gameData.dreamPartnerIds).toEqual([first, second]);
    click(".primary");
    openDreamPartner();
    expect(Array.from(document.querySelectorAll(".partner h2"), h => h.textContent)).toEqual(
      [first, second].map(id => speciesDataRegistry.getSpecies(id).getName()),
    );
    expect(document.querySelector(".another")).toBeNull();
    expect(document.querySelector(".choices")).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("retries a failed preview or confirmation without changing the confirmed candidate", async () => {
    const { gameData } = game.scene;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const preview = vi.spyOn(gameData, "previewDreamPartner").mockRejectedValueOnce(new Error("Preview failed"));
    const confirm = vi.spyOn(gameData, "confirmDreamPartner").mockRejectedValueOnce(new Error("Save failed"));
    openDreamPartner();
    answerQuiz();
    await expect(preview.mock.results[0].value).rejects.toThrow("Preview failed");
    click(".primary");
    const id = await preview.mock.results[1].value;
    click(".actions .primary");
    await expect(confirm.mock.results[0].value).rejects.toThrow("Save failed");
    expect(gameData.dreamPartnerIds).toEqual([]);
    expect(document.querySelector(".partner h2")?.textContent).toBe(speciesDataRegistry.getSpecies(id).getName());
    click(".primary");
    await confirm.mock.results[1].value;
    expect(confirm.mock.calls).toEqual([[id], [id]]);
    expect(gameData.dreamPartnerIds).toEqual([id]);
    expect(preview).toHaveBeenCalledTimes(2);
  });
});
