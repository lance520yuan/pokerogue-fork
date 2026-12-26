import { pokerogueApi } from "#api/api";
import { GameMode } from "#app/game-mode";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { storyRoutes } from "#data/story-routes";
import { AbilityId } from "#enums/ability-id";
import { BiomeId } from "#enums/biome-id";
import { GameModes } from "#enums/game-modes";
import { MoveId } from "#enums/move-id";
import { SpeciesId } from "#enums/species-id";
import { Unlockables } from "#enums/unlockables";
import { VoucherType } from "#enums/voucher-type";
import { achvs } from "#system/achv";
import { GameManager } from "#test/framework/game-manager";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

describe("Game Over Phase", () => {
  let phaserGame: Phaser.Game;
  let game: GameManager;

  beforeAll(() => {
    phaserGame = new Phaser.Game({
      type: Phaser.HEADLESS,
    });
  });

  beforeEach(() => {
    game = new GameManager(phaserGame);
    // Fix a two-stage boss so the battle always ends after two attacks.
    vi.spyOn(GameMode.prototype, "getStoryRoute").mockReturnValue(storyRoutes[9]);
    game.override
      .moveset([MoveId.MEMENTO, MoveId.ICE_BEAM, MoveId.SPLASH])
      .ability(AbilityId.BALL_FETCH)
      .battleStyle("single")
      .criticalHits(false)
      .enemyAbility(AbilityId.BALL_FETCH)
      .enemyMoveset(MoveId.SPLASH)
      .startingWave(200)
      .startingBiome(BiomeId.END)
      .startingLevel(10000);
  });

  it("winning a run should give rewards", async () => {
    await game.classicMode.startBattle(SpeciesId.BULBASAUR);
    vi.spyOn(game.scene, "validateAchv");

    // Note: `game.doKillOpponents()` does not properly handle final boss
    // Final boss phase 1
    game.move.select(MoveId.ICE_BEAM);
    await game.toNextTurn();

    // Final boss phase 2
    game.move.select(MoveId.ICE_BEAM);
    await game.phaseInterceptor.to("PostGameOverPhase", false);

    // The game refused to actually give the vouchers during tests,
    // so the best we can do is to check that their reward phases occurred.
    expect(game.phaseInterceptor.phaseLog.includes("GameOverPhase")).toBe(true);
    expect(game.phaseInterceptor.phaseLog.includes("UnlockPhase")).toBe(true);
    expect(game.phaseInterceptor.phaseLog.includes("RibbonModifierRewardPhase")).toBe(true);
    expect(game.scene.gameData.unlocks[Unlockables.ENDLESS_MODE]).toBe(true);
    expect(game.scene.validateAchv).toHaveBeenCalledWith(achvs.CLASSIC_VICTORY);
    expect(game.scene.gameData.achvUnlocks[achvs.CLASSIC_VICTORY.id]).toBeTruthy();
  });

  it.each([
    { partner: SpeciesId.EEVEE, second: undefined, matches: [SpeciesId.EEVEE] },
    { partner: SpeciesId.PICHU, second: undefined, matches: [SpeciesId.PICHU] },
    { partner: SpeciesId.DRATINI, second: undefined, matches: [] },
    { partner: SpeciesId.DRATINI, second: SpeciesId.EEVEE, matches: [SpeciesId.EEVEE] },
    { partner: SpeciesId.DRATINI, second: SpeciesId.PICHU, matches: [SpeciesId.PICHU] },
    { partner: SpeciesId.EEVEE, second: SpeciesId.PICHU, matches: [SpeciesId.EEVEE, SpeciesId.PICHU] },
  ] as const)(
    "awards one dream bonus for a matching evolution or fusion (partners $partner and $second)",
    async ({ partner, second, matches }) => {
      await game.classicMode.startBattle(SpeciesId.VAPOREON, SpeciesId.JOLTEON);
      const { gameData } = game.scene;
      gameData.dreamPartnerId = partner;
      gameData.secondDreamPartnerId = second;
      const fused = game.scene.getPlayerParty()[1];
      fused.fusionSpecies = speciesDataRegistry.getSpecies(SpeciesId.RAICHU);
      fused.fusionFormIndex = 0;
      // Already has a ribbon, so any extra Plus voucher must come from the partner bonus.
      gameData.starterData[SpeciesId.EEVEE].classicWinCount = 1;
      const before = gameData.voucherCounts[VoucherType.PLUS];

      game.move.select(MoveId.ICE_BEAM);
      await game.toNextTurn();
      game.move.select(MoveId.ICE_BEAM);
      game.move.select(MoveId.SPLASH, 1);
      await game.phaseInterceptor.to("PostGameOverPhase", false);

      const bonus = matches.length > 0 ? 1 : 0;
      expect(gameData.voucherCounts[VoucherType.PLUS]).toBe(before + bonus);
      const messages = game.textInterceptor.logs.filter(message => message.includes("dream partner"));
      expect(messages).toHaveLength(bonus);
      for (const id of matches) {
        expect(messages[0]).toContain(speciesDataRegistry.getSpecies(id).name);
      }
    },
  );

  it.each([true, false])("respects daily clear eligibility (new clear %s)", async newClear => {
    game.override.startingWave(50);
    await game.runToFinalBossEncounter([SpeciesId.EEVEE], GameModes.DAILY);
    const { gameData } = game.scene;
    gameData.dreamPartnerId = SpeciesId.EEVEE;
    vi.spyOn(gameData, "offlineNewClear").mockResolvedValue(newClear);
    vi.spyOn(pokerogueApi.savedata.session, "newclear").mockResolvedValue(newClear);
    const before = gameData.voucherCounts[VoucherType.PLUS];

    game.move.use(MoveId.ICE_BEAM);
    await game.phaseInterceptor.to("PostGameOverPhase", false);

    expect(gameData.voucherCounts[VoucherType.PLUS]).toBe(before + Number(newClear));
  });

  it("losing a run should not give rewards", async () => {
    await game.classicMode.startBattle(SpeciesId.EEVEE);
    game.scene.gameData.dreamPartnerId = SpeciesId.EEVEE;
    vi.spyOn(game.scene, "validateAchv");

    game.move.select(MoveId.MEMENTO);
    await game.phaseInterceptor.to("PostGameOverPhase", false);

    expect(game.phaseInterceptor.phaseLog.includes("GameOverPhase")).toBe(true);
    expect(game.phaseInterceptor.phaseLog.includes("UnlockPhase")).toBe(false);
    expect(game.phaseInterceptor.phaseLog.includes("RibbonModifierRewardPhase")).toBe(false);
    expect(game.phaseInterceptor.phaseLog.includes("GameOverModifierRewardPhase")).toBe(false);
    expect(game.scene.gameData.unlocks[Unlockables.ENDLESS_MODE]).toBe(false);
    expect(game.scene.validateAchv).not.toHaveBeenCalledWith(achvs.CLASSIC_VICTORY);
    expect(game.scene.gameData.achvUnlocks[achvs.CLASSIC_VICTORY.id]).toBeFalsy();
  });
});
