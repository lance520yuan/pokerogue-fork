import { GameMode } from "#app/game-mode";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { SpeciesFormChangeAbilityTrigger } from "#data/form-change-triggers";
import { storyRoutes } from "#data/story-routes";
import { AbilityId } from "#enums/ability-id";
import { BiomeId } from "#enums/biome-id";
import { GameModes } from "#enums/game-modes";
import { MoveId } from "#enums/move-id";
import { SpeciesId } from "#enums/species-id";
import { StatusEffect } from "#enums/status-effect";
import { TurnHeldItemTransferModifier } from "#modifiers/modifier";
import { QuietFormChangePhase } from "#phases/quiet-form-change-phase";
import { GameManager } from "#test/framework/game-manager";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const FinalWave = {
  Classic: 200,
};

describe("Final Boss", () => {
  let phaserGame: Phaser.Game;
  let game: GameManager;

  beforeAll(() => {
    phaserGame = new Phaser.Game({
      type: Phaser.HEADLESS,
    });
  });

  beforeEach(() => {
    game = new GameManager(phaserGame);
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(storyRoutes[9]);
    game.override
      .startingWave(FinalWave.Classic)
      .startingBiome(BiomeId.END)
      .criticalHits(false)
      .enemyMoveset(MoveId.SPLASH)
      .startingLevel(10000);
  });

  it("should spawn Eternatus on wave 200 in END biome", async () => {
    await game.runToFinalBossEncounter([SpeciesId.BIDOOF], GameModes.CLASSIC);

    expect(game.scene.currentBattle.waveIndex).toBe(FinalWave.Classic);
    expect(game.scene.arena.biomeId).toBe(BiomeId.END);
    expect(game.field.getEnemyPokemon().species.speciesId).toBe(SpeciesId.ETERNATUS);
  });

  it("spawns Hoopa in Confined form and transforms it into Unbound form", async () => {
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(storyRoutes[1]);
    await game.runToFinalBossEncounter([SpeciesId.KYUREM], GameModes.CLASSIC);

    const hoopa = game.field.getEnemyPokemon();
    expect(hoopa.species.speciesId).toBe(SpeciesId.HOOPA);
    expect(hoopa.formIndex).toBe(0);
    let movesetForm = -1;
    const originalGenerate = hoopa.generateAndPopulateMoveset.bind(hoopa);
    vi.spyOn(hoopa, "generateAndPopulateMoveset").mockImplementation((...args) => {
      movesetForm = hoopa.formIndex;
      originalGenerate(...args);
    });
    game.move.use(MoveId.DRAGON_PULSE);
    await game.toNextTurn();
    expect(hoopa.formIndex).toBe(1);
    expect(movesetForm).toBe(1);
    expect(hoopa.bossSegments).toBe(5);
  });

  it("gives non-transforming bosses a restored second stage", async () => {
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(storyRoutes[8]);
    await game.runToFinalBossEncounter([SpeciesId.KYUREM], GameModes.CLASSIC);

    const yveltal = game.field.getEnemyPokemon();
    expect(yveltal.species.speciesId).toBe(SpeciesId.YVELTAL);
    game.move.use(MoveId.AURA_SPHERE);
    await game.toNextTurn();
    expect(yveltal.storyBossPhase).toBe(1);
    expect(yveltal.bossSegments).toBe(5);
    expect(yveltal).toHaveFullHp();
    yveltal.damage(yveltal.hp, true);
    expect(yveltal.hp).toBe(0);
  });

  it.each([0, 2, 3, 5, 6, 7])("restores route %i as a second-stage boss", async routeIndex => {
    const route = storyRoutes[routeIndex];
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(route);
    await game.runToFinalBossEncounter([SpeciesId.KYUREM], GameModes.CLASSIC);
    const boss = game.field.getEnemyPokemon();
    expect(boss.species.speciesId).toBe(route.boss);
    game.move.use(MoveId.AERIAL_ACE);
    await game.toNextTurn();
    expect(boss.storyBossPhase).toBe(1);
    expect(boss.bossSegments).toBe(5);
    if (route.boss !== SpeciesId.TERAPAGOS) {
      const finalForms = ["origin", "ultra", "black", "mega", "complete"];
      const expectedKey = finalForms[[0, 2, 3, 6, 7].indexOf(routeIndex)];
      const actualKey = boss.species.forms[boss.formIndex].formKey;
      if (route.boss === SpeciesId.ZYGARDE) {
        expect(["complete", "10-complete"]).toContain(actualKey);
      } else {
        expect(actualKey).toBe(expectedKey);
      }
    }
    expect(boss).toHaveFullHp();
  });

  it("does not refill Zygarde again for an ability-driven form change", async () => {
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(storyRoutes[7]);
    await game.runToFinalBossEncounter([SpeciesId.KYUREM], GameModes.CLASSIC);
    const zygarde = game.field.getEnemyPokemon();
    zygarde.storyBossPhase = 1;
    const abilityChange = speciesDataRegistry
      .getFormChanges(SpeciesId.ZYGARDE)
      .find(change => change.findTrigger(SpeciesFormChangeAbilityTrigger))!;
    const restore = vi.spyOn(game.scene, "restoreStoryBossPhase");
    vi.spyOn(game.scene.phaseManager, "shiftPhase").mockImplementation(() => {});
    new QuietFormChangePhase(zygarde, abilityChange).end();
    expect(restore).not.toHaveBeenCalled();
  });

  it("takes Mewtwo through ordinary, Mega X, then Mega Y", async () => {
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(storyRoutes[4]);
    await game.runToFinalBossEncounter([SpeciesId.KYUREM], GameModes.CLASSIC);
    const mewtwo = game.field.getEnemyPokemon();
    expect(mewtwo.formIndex).toBe(0);
    game.move.use(MoveId.AURA_SPHERE);
    await game.toNextTurn();
    expect(mewtwo.formIndex).toBe(1);
    expect(mewtwo.storyBossPhase).toBe(1);
    mewtwo.damage(mewtwo.hp - 1, true);
    game.move.use(MoveId.AURA_SPHERE);
    await game.toNextTurn();
    expect(mewtwo.formIndex).toBe(2);
    expect(mewtwo.storyBossPhase).toBe(2);
    expect(mewtwo.bossSegments).toBe(7);
  });

  it("restores a boss phase and form after reloading", async () => {
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(storyRoutes[4]);
    await game.runToFinalBossEncounter([SpeciesId.KYUREM], GameModes.CLASSIC);
    game.move.use(MoveId.AURA_SPHERE);
    await game.toNextTurn();
    expect(game.field.getEnemyPokemon().storyBossPhase).toBe(1);
    await game.scene.gameData.saveAll(true);
    await game.reload.reloadSession();
    const mewtwo = game.field.getEnemyPokemon();
    expect(mewtwo.storyBossPhase).toBe(1);
    expect(mewtwo.formIndex).toBe(1);
    expect(mewtwo.bossSegments).toBe(5);
  });

  it("should NOT spawn Eternatus before wave 200 in END biome", async () => {
    game.override.startingWave(FinalWave.Classic - 1);
    await game.runToFinalBossEncounter([SpeciesId.BIDOOF], GameModes.CLASSIC);

    expect(game.scene.currentBattle.waveIndex).not.toBe(FinalWave.Classic);
    expect(game.scene.arena.biomeId).toBe(BiomeId.END);
    expect(game.field.getEnemyPokemon().species.speciesId).not.toBe(SpeciesId.ETERNATUS);
  });

  it("should NOT spawn Eternatus outside of END biome", async () => {
    game.override.startingBiome(BiomeId.FOREST);
    await game.runToFinalBossEncounter([SpeciesId.BIDOOF], GameModes.CLASSIC);

    expect(game.scene.currentBattle.waveIndex).toBe(FinalWave.Classic);
    expect(game.scene.arena.biomeId).not.toBe(BiomeId.END);
    expect(game.field.getEnemyPokemon().species.speciesId).not.toBe(SpeciesId.ETERNATUS);
  });

  it("should initially spawn in regular form without passive & 4 boss segments", async () => {
    await game.runToFinalBossEncounter([SpeciesId.BIDOOF], GameModes.CLASSIC);

    const eternatus = game.field.getEnemyPokemon();
    expect(eternatus.formIndex).toBe(0);
    expect(eternatus.bossSegments).toBe(4);
    expect(eternatus.bossSegmentIndex).toBe(3);
    expect(eternatus.species.speciesId).toBe(SpeciesId.ETERNATUS);
    expect(eternatus.hasPassive()).toBe(false);
  });

  it("should change form on direct hit down to last boss fragment", async () => {
    await game.runToFinalBossEncounter([SpeciesId.KYUREM], GameModes.CLASSIC);

    // phase 1
    const eternatus = game.field.getEnemyPokemon();
    const phase1Hp = eternatus.getMaxHp();

    game.move.use(MoveId.DRAGON_PULSE);
    await game.toNextTurn();

    // Eternatus phase 2: changed form, healed fully and restored its shields
    expect(eternatus.species.speciesId).toBe(SpeciesId.ETERNATUS);
    expect(eternatus).toHaveFullHp();
    expect(eternatus.getMaxHp()).toBeGreaterThan(phase1Hp);
    expect(eternatus.formIndex).toBe(1);
    expect(eternatus.bossSegments).toBe(5);
    expect(eternatus.bossSegmentIndex).toBe(4);
    const miniBlackHole = eternatus.getHeldItems().find(m => m instanceof TurnHeldItemTransferModifier);
    expect(miniBlackHole).toBeDefined();
    expect(miniBlackHole?.stackCount).toBe(1);
  });

  it("should change form on status damage down to last boss fragment", async () => {
    game.override.ability(AbilityId.NO_GUARD);
    await game.runToFinalBossEncounter([SpeciesId.SALAZZLE], GameModes.CLASSIC);

    // Eternatus phase 1
    const eternatus = game.field.getEnemyPokemon();
    const phase1Hp = eternatus.getMaxHp();

    game.move.use(MoveId.WILL_O_WISP);
    await game.toNextTurn();
    expect(eternatus).toHaveStatusEffect(StatusEffect.BURN);

    const tickDamage = phase1Hp - eternatus.hp;
    const lastShieldHp = Math.ceil(phase1Hp / eternatus.bossSegments);
    // Stall until the burn is one hit away from breaking the last shield
    while (eternatus.hp - tickDamage > lastShieldHp) {
      game.move.use(MoveId.SPLASH);
      await game.toNextTurn();
    }

    expect(eternatus.bossSegmentIndex).toBe(1);

    game.move.use(MoveId.SPLASH);
    await game.toNextTurn();

    // Eternatus phase 2: changed form, healed and restored its shields
    expect(eternatus.hp).toBeGreaterThan(phase1Hp);
    expect(eternatus).toHaveFullHp();
    expect(eternatus).toHaveStatusEffect(StatusEffect.NONE);
    expect(eternatus.formIndex).toBe(1);
    expect(eternatus.bossSegments).toBe(5);
    expect(eternatus.bossSegmentIndex).toBe(4);
    const miniBlackHole = eternatus.getHeldItems().find(m => m instanceof TurnHeldItemTransferModifier);
    expect(miniBlackHole).toBeDefined();
    expect(miniBlackHole?.stackCount).toBe(1);
  });
});
