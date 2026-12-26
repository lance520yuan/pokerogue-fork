import { globalScene } from "#app/global-scene";
import { modifierTypes } from "#data/data-lists";
import { ModifierTier } from "#enums/modifier-tier";
import { SpeciesId } from "#enums/species-id";
import {
  analyzePartyGimmickEligibility,
  evaluateGimmickPity,
  GIMMICK_PITY_THRESHOLD,
  resetGimmickPity,
  selectNextPityGimmickFunc,
} from "#modifiers/gimmick-pity";
import { GigantamaxAccessModifier, MegaEvolutionAccessModifier, TerastallizeAccessModifier } from "#modifiers/modifier";
import { modifierPool } from "#modifiers/modifier-pools";
import { FormChangeItemModifierType, getPlayerModifierTypeOptions, ModifierTypeOption } from "#modifiers/modifier-type";
import { GameManager } from "#test/framework/game-manager";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

describe("Gimmick drop boost & pity system", () => {
  let phaserGame: Phaser.Game;
  let game: GameManager;

  beforeAll(() => {
    phaserGame = new Phaser.Game({
      type: Phaser.HEADLESS,
    });
  });

  beforeEach(() => {
    game = new GameManager(phaserGame);
  });

  it("places Mega Bracelet, Dynamax Band, Rare Form Change Items, and Tera Orb in ULTRA tier with boosted eligible weights", async () => {
    await game.classicMode.startBattle(SpeciesId.CHARMANDER);

    const ultraIds = modifierPool[ModifierTier.ULTRA].map(w => w.modifierType.id);
    const rogueIds = modifierPool[ModifierTier.ROGUE].map(w => w.modifierType.id);

    expect(ultraIds).toContain("MEGA_BRACELET");
    expect(ultraIds).toContain("DYNAMAX_BAND");
    expect(ultraIds).toContain("RARE_FORM_CHANGE_ITEM");
    expect(ultraIds).toContain("TERA_ORB");
    expect(rogueIds).not.toContain("MEGA_BRACELET");
    expect(rogueIds).not.toContain("DYNAMAX_BAND");
    expect(rogueIds).not.toContain("RARE_FORM_CHANGE_ITEM");

    const megaEntry = modifierPool[ModifierTier.ULTRA].find(w => w.modifierType.id === "MEGA_BRACELET")!;
    const teraEntry = modifierPool[ModifierTier.ULTRA].find(w => w.modifierType.id === "TERA_ORB")!;
    const megaWeightFn = megaEntry.weight as (party: ReturnType<typeof globalScene.getPlayerParty>) => number;
    const teraWeightFn = teraEntry.weight as (party: ReturnType<typeof globalScene.getPlayerParty>) => number;

    expect(megaWeightFn(globalScene.getPlayerParty())).toBeGreaterThanOrEqual(36);
    expect(teraWeightFn(globalScene.getPlayerParty())).toBeGreaterThan(0);
  });

  it("assigns fallback weight to Mega Bracelet when no party member has a Mega line", async () => {
    await game.classicMode.startBattle(SpeciesId.RATTATA);
    const megaEntry = modifierPool[ModifierTier.ULTRA].find(w => w.modifierType.id === "MEGA_BRACELET")!;
    const megaWeightFn = megaEntry.weight as (party: ReturnType<typeof globalScene.getPlayerParty>) => number;

    expect(megaWeightFn(globalScene.getPlayerParty())).toBeLessThan(36);
    expect(megaWeightFn(globalScene.getPlayerParty())).toBeGreaterThan(0);
  });

  it("detects Mega and Dynamax eligibility through future evolution chains", async () => {
    await game.classicMode.startBattle(SpeciesId.CHARMANDER, SpeciesId.CATERPIE, SpeciesId.RATTATA);
    const [charmander, caterpie, rattata] = globalScene.getPlayerParty();

    // Charmander evolves into Charizard (both Mega X/Y and Gigantamax)
    expect(analyzePartyGimmickEligibility([charmander])).toEqual({ hasMegaLine: true, hasDynamaxLine: true });
    // Caterpie evolves into Butterfree (Gigantamax only, no Mega)
    expect(analyzePartyGimmickEligibility([caterpie])).toEqual({ hasMegaLine: false, hasDynamaxLine: true });
    // Rattata has neither Mega nor Gigantamax
    expect(analyzePartyGimmickEligibility([rattata])).toEqual({ hasMegaLine: false, hasDynamaxLine: false });
  });

  it("triggers guaranteed Mega Bracelet after GIMMICK_PITY_THRESHOLD missed shops and generates a valid option", async () => {
    await game.classicMode.startBattle(SpeciesId.CHARMANDER);
    resetGimmickPity("seed_pity_test");
    const party = globalScene.getPlayerParty();
    const dummyOptions = [new ModifierTypeOption(modifierTypes.POKEBALL(), 0)];

    for (let wave = 1; wave < GIMMICK_PITY_THRESHOLD; wave++) {
      expect(evaluateGimmickPity(party, dummyOptions, wave, "seed_pity_test")).toBeNull();
    }

    // Same wave does not double-count
    expect(evaluateGimmickPity(party, dummyOptions, GIMMICK_PITY_THRESHOLD - 1, "seed_pity_test")).toBeNull();

    // Threshold wave triggers Mega Bracelet guarantee
    const granted = evaluateGimmickPity(party, dummyOptions, GIMMICK_PITY_THRESHOLD, "seed_pity_test");
    expect(granted).toBe(modifierTypes.MEGA_BRACELET);

    const generated = getPlayerModifierTypeOptions(1, party, undefined, {
      guaranteedModifierTypeFuncs: [granted!],
      fillRemaining: false,
    });
    expect(generated).toHaveLength(1);
    expect(generated[0].type.id).toBe("MEGA_BRACELET");
    expect(generated[0].type.tier).toBe(ModifierTier.ULTRA);
  });

  it("resets pity when a gimmick item already appears naturally in the shop", async () => {
    await game.classicMode.startBattle(SpeciesId.CHARMANDER);
    resetGimmickPity("seed_reset_test");
    const party = globalScene.getPlayerParty();
    const normalShop = [new ModifierTypeOption(modifierTypes.POKEBALL(), 0)];
    const megaBraceletType = modifierTypes.MEGA_BRACELET().withIdFromFunc(modifierTypes.MEGA_BRACELET);
    const gimmickShop = [new ModifierTypeOption(megaBraceletType, 0)];

    for (let wave = 1; wave <= GIMMICK_PITY_THRESHOLD - 1; wave++) {
      evaluateGimmickPity(party, normalShop, wave, "seed_reset_test");
    }

    // Natural appearance resets counter to 0
    expect(evaluateGimmickPity(party, gimmickShop, GIMMICK_PITY_THRESHOLD, "seed_reset_test")).toBeNull();

    // Next wave should NOT trigger immediately because counter reset
    expect(evaluateGimmickPity(party, normalShop, GIMMICK_PITY_THRESHOLD + 1, "seed_reset_test")).toBeNull();
  });

  it("prioritizes Mega Stone once Mega Bracelet is held", async () => {
    await game.classicMode.startBattle(SpeciesId.CHARIZARD);
    const party = globalScene.getPlayerParty();

    // Without bracelet -> prioritizes Mega Bracelet
    expect(selectNextPityGimmickFunc(party, 25)).toBe(modifierTypes.MEGA_BRACELET);

    // With Mega Bracelet -> prioritizes Mega Stone (RARE_FORM_CHANGE_ITEM) immediately
    globalScene.addModifier(new MegaEvolutionAccessModifier(modifierTypes.MEGA_BRACELET()), true);
    const stoneFunc = selectNextPityGimmickFunc(party, 25);
    expect(stoneFunc).toBe(modifierTypes.RARE_FORM_CHANGE_ITEM);

    const stoneOptions = getPlayerModifierTypeOptions(1, party, undefined, {
      guaranteedModifierTypeFuncs: [stoneFunc!],
      fillRemaining: false,
    });
    expect(stoneOptions).toHaveLength(1);
    expect(stoneOptions[0].type).toBeInstanceOf(FormChangeItemModifierType);
    expect(stoneOptions[0].type.tier).toBe(ModifierTier.ULTRA);
  });

  it("prioritizes Dynamax Band for Gigantamax lines and Tera Orb from wave 20 onward", async () => {
    await game.classicMode.startBattle(SpeciesId.CATERPIE, SpeciesId.RATTATA);
    const [caterpie, rattata] = globalScene.getPlayerParty();

    expect(selectNextPityGimmickFunc([caterpie], 10)).toBe(modifierTypes.DYNAMAX_BAND);
    globalScene.addModifier(new GigantamaxAccessModifier(modifierTypes.DYNAMAX_BAND()), true);
    expect(selectNextPityGimmickFunc([caterpie], 10)).toBeNull();

    expect(selectNextPityGimmickFunc([rattata], 15)).toBeNull();
    expect(selectNextPityGimmickFunc([rattata], 25)).toBe(modifierTypes.TERA_ORB);

    globalScene.addModifier(new TerastallizeAccessModifier(modifierTypes.TERA_ORB()), true);
    expect(selectNextPityGimmickFunc([rattata], 30)).toBeNull();
  });
});
