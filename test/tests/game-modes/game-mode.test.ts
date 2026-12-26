import { Battle } from "#app/battle";
import type { GameMode } from "#app/game-mode";
import { getGameMode } from "#app/game-mode";
import { getStoryRouteTeam, storyRoutes } from "#data/story-routes";
import { BattleType } from "#enums/battle-type";
import { BiomeId } from "#enums/biome-id";
import { GameModes } from "#enums/game-modes";
import { SpeciesId } from "#enums/species-id";
import { Arena } from "#field/arena";
import { TrainerData } from "#system/trainer-data";
import { GameManager } from "#test/framework/game-manager";
import * as Utils from "#utils/common";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import storyRouteEn from "../../../src/story-route-en.json";
import storyRouteZh from "../../../src/story-route-zh.json";

describe("game-mode", () => {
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

  describe("classic", () => {
    let classicGameMode: GameMode;
    beforeEach(() => {
      classicGameMode = getGameMode(GameModes.CLASSIC);
    });
    it("assigns a unique legendary to every mentor route", () => {
      expect(storyRoutes).toHaveLength(10);
      expect(new Set(storyRoutes.map(route => route.boss)).size).toBe(storyRoutes.length);
      expect(new Set(storyRoutes.map(route => route.mentor)).size).toBe(storyRoutes.length);
    });

    it("advances every companion's team and dialogue at the scripted waves in both languages", () => {
      const waves = [5, 8, 25, 45, 55, 75, 95, 135, 145, 195];
      for (const route of storyRoutes) {
        classicGameMode.storyRouteKey = route.key;
        game.scene.gameMode = classicGameMode;
        expect(getStoryRouteTeam(route, 5)).toEqual(route.team);
        expect(getStoryRouteTeam(route, 55)).toEqual(route.midTeam);
        expect(getStoryRouteTeam(route, 135)).toEqual(route.finalTeam);
        for (const wave of waves) {
          game.scene.currentBattle = new Battle(classicGameMode, {
            waveIndex: wave,
            battleType: BattleType.WILD,
            double: false,
          });
          const trainer = classicGameMode.getFixedBattle(wave)?.getTrainer();
          const key = wave === 5 ? "mentor" : (`wave${wave}` as keyof typeof storyRouteEn);
          expect(trainer?.config.encounterMessages).toEqual([`storyRoute:${key}.${route.key}`]);
          expect(Object.keys(trainer?.config.partyMemberFuncs ?? {})).toHaveLength(4);
          expect(trainer?.getPartyTemplate().size).toBe(wave <= 5 ? 1 : wave <= 8 ? 2 : wave <= 25 ? 3 : 4);
          expect(trainer?.config.speciesPools[0]).toEqual([...getStoryRouteTeam(route, wave)]);
          for (const page of storyRouteEn[key][route.key].split("$")) {
            expect(page.length).toBeLessThanOrEqual(68);
          }
          for (const page of storyRouteZh[key][route.key].split("$")) {
            expect(page.length).toBeLessThanOrEqual(30);
          }
        }
        expect(storyRouteEn.ending[route.key]).toBeTruthy();
        expect(storyRouteZh.ending[route.key]).toBeTruthy();
      }
    });

    it("keeps a seeded story route stable and uses its boss on the final wave", () => {
      const first = classicGameMode.getStoryRoute();
      expect(classicGameMode.getStoryRoute()).toBe(first);
      game.scene.arena = new Arena(BiomeId.END);
      expect(classicGameMode.getOverrideSpecies(200)?.speciesId).toBe(first?.boss);
    });

    it("uses an explicitly chosen route before the seeded fallback", () => {
      classicGameMode.storyRouteKey = "memory";
      expect(classicGameMode.getStoryRoute()).toBe(storyRoutes[4]);
      game.scene.arena = new Arena(BiomeId.END);
      expect(classicGameMode.getOverrideSpecies(200)?.speciesId).toBe(SpeciesId.MEWTWO);
    });

    it("uses the same heroine and signature team for companion encounters and reloads", () => {
      game.scene.gameMode = classicGameMode;
      const route = classicGameMode.getStoryRoute()!;
      for (const wave of [5, 8, 25, 45, 55, 75, 95, 135, 145, 195]) {
        game.scene.currentBattle = new Battle(classicGameMode, {
          waveIndex: wave,
          battleType: BattleType.WILD,
          double: false,
        });
        const trainer = classicGameMode.getFixedBattle(wave)?.getTrainer();
        expect(trainer?.getKey()).toBe(`story_${route.hero}`);
        expect(trainer?.config.partyMemberFuncs[0]).toBeDefined();
        if (wave === 5) {
          const saved = new TrainerData(trainer!);
          expect(saved.toTrainer().getKey()).toBe(trainer?.getKey());
        }
      }
    });

    it("reconstructs an archived companion independent of the current route", () => {
      classicGameMode.storyRouteKey = "portal";
      game.scene.gameMode = classicGameMode;
      game.scene.currentBattle = new Battle(classicGameMode, {
        waveIndex: 5,
        battleType: BattleType.WILD,
        double: false,
      });
      const mentor = classicGameMode.getFixedBattle(5)!.getTrainer();
      const saved = new TrainerData(mentor);
      classicGameMode.storyRouteKey = "memory";
      expect(saved.toTrainer().getKey()).toBe("story_serena");
    });

    it("does NOT spawn trainers within 3 waves of fixed battle", () => {
      // set wave 16 to be a fixed trainer fight meaning wave 13-19 don't allow trainer spawns
      vi.spyOn(classicGameMode, "isFixedBattle").mockImplementation((n: number) => n === 16);
      vi.spyOn(game.scene.arena, "trainerChance", "get").mockReturnValue(1);
      vi.spyOn(Utils, "randSeedInt").mockReturnValue(0);
      expect(classicGameMode.isWaveTrainer(11)).toBeFalsy();
      expect(classicGameMode.isWaveTrainer(12)).toBeTruthy();
      expect(classicGameMode.isWaveTrainer(13)).toBeFalsy();
      expect(classicGameMode.isWaveTrainer(14)).toBeFalsy();
      expect(classicGameMode.isWaveTrainer(15)).toBeFalsy();
      // Wave 16 is a fixed trainer battle
      expect(classicGameMode.isWaveTrainer(17)).toBeFalsy();
      expect(classicGameMode.isWaveTrainer(18)).toBeFalsy();
      expect(classicGameMode.isWaveTrainer(19)).toBeFalsy();
    });
  });
});
