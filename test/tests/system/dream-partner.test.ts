import { pokerogueApi } from "#api/api";
import { defaultStarterSpecies } from "#app/constants";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { EvoCondKey } from "#balance/pokemon-evolutions";
import * as appConstants from "#constants/app-constants";
import { allAbilities } from "#data/data-lists";
import { Gender } from "#data/gender";
import { AbilityAttr } from "#enums/ability-attr";
import { DexAttr } from "#enums/dex-attr";
import { Passive } from "#enums/passive";
import { SpeciesId } from "#enums/species-id";
import { isValidDreamPartner, matchLocalPartner, unlockDreamPartner } from "#system/dream-partner";
import { GameData } from "#system/game-data";
import { GameManager } from "#test/framework/game-manager";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pool from "../../../selfhost/backend/dream_pool.json";

describe("Dream partner saves", () => {
  let phaserGame: Phaser.Game;
  let data: GameData;

  beforeAll(() => {
    phaserGame = new Phaser.Game({ type: Phaser.HEADLESS });
  });

  beforeEach(async () => {
    const game = new GameManager(phaserGame);
    await game.runToTitle();
    data = game.scene.gameData;
  });

  it("offers several different, eligible starters for every set of answers", () => {
    const ids = new Set(pool.map(([id]) => id));
    expect(ids.size).toBe(pool.length);
    const unavailable: string[] = [];
    for (const id of ids) {
      if (!isValidDreamPartner(id)) {
        throw new Error("Invalid partner");
      }
      expect(defaultStarterSpecies).not.toContain(id);
      expect(speciesDataRegistry.isStarter(id)).toBe(true);
      const species = speciesDataRegistry.getPokemonSpeciesForm(id, 0);
      const passive = speciesDataRegistry.getPassive(id, 0);
      if (
        !passive
        || !species.abilityHidden
        || allAbilities[passive].unimplemented
        || allAbilities[species.abilityHidden].unimplemented
      ) {
        unavailable.push(SpeciesId[id]);
      }
      unlockDreamPartner(data, id);
      const { caughtAttr } = data.dexData[id];
      expect(caughtAttr & ~speciesDataRegistry.getSpecies(id).getFullUnlocksData()).toBe(0n);
      const gender = caughtAttr & DexAttr.FEMALE ? Gender.FEMALE : Gender.MALE;
      const evolutions = speciesDataRegistry.getEvolutions(id);
      if (evolutions.length > 0) {
        const canEvolve = evolutions.some(
          evo => !evo.condition?.data.some(cond => cond.key === EvoCondKey.GENDER && cond.gender !== gender),
        );
        expect(canEvolve, SpeciesId[id]).toBe(true);
      }
    }
    expect(unavailable).toEqual([]);
    for (let i = 0; i < 64; i++) {
      const answers = [i >> 4, (i >> 2) & 3, i & 3] as const;
      const matches = pool.filter(([, ...profile]) => profile.every((a, j) => a === answers[j]));
      expect(matches.length).toBeGreaterThan(2);
      expect(matches.map(([id]) => id)).toContain(matchLocalPartner(answers));
    }
  });

  it("shows a fresh match without changing the save, and rejects a superseded choice", async () => {
    const beforeStarters = structuredClone(data.starterData);
    const beforeDex = structuredClone(data.dexData);
    const write = vi.spyOn(localStorage, "setItem");
    const first = await data.previewDreamPartner([0, 0, 2]);
    const next = await data.previewDreamPartner([0, 0, 2]);
    expect(first).not.toBe(next);
    await expect(data.confirmDreamPartner(first)).rejects.toThrow("out of date");
    expect(data.getSystemSaveData().dreamPartnerId).toBeUndefined();
    expect(data.dreamPartnerIds).toEqual([]);
    expect(data.starterData).toEqual(beforeStarters);
    expect(data.dexData).toEqual(beforeDex);
    expect(write).not.toHaveBeenCalled();
    expect(await data.confirmDreamPartner(next)).toBe(next);
    expect(data.starterData[first]).toEqual(beforeStarters[first]);
    expect(data.dexData[first]).toEqual(beforeDex[first]);
    expect(data.dreamPartnerIds).toEqual([next]);
    await expect(data.confirmDreamPartner(next)).rejects.toThrow("out of date");
  });

  it("keeps a legacy first partner, excludes it from rerolls and unlocks both after reload", async () => {
    const starter = { ...data.starterData[SpeciesId.BULBASAUR] };
    const first = await data.previewDreamPartner([0, 0, 2]);
    await data.confirmDreamPartner(first);
    const restored = new GameData(true);
    expect(await restored.loadSystem()).toBe(true);
    expect(restored.dreamPartnerIds).toEqual([first]);
    const skipped = await restored.previewDreamPartner([0, 0, 2]);
    const second = await restored.previewDreamPartner([0, 0, 2]);
    expect(new Set([first, skipped, second]).size).toBe(3);
    expect(restored.getSystemSaveData().secondDreamPartnerId).toBeUndefined();
    await restored.confirmDreamPartner(second);
    expect(restored.getSystemSaveData()).toMatchObject({ dreamPartnerId: first, secondDreamPartnerId: second });
    const reloaded = new GameData(true);
    expect(await reloaded.loadSystem()).toBe(true);
    expect(reloaded.dreamPartnerIds).toEqual([first, second]);
    expect(reloaded.starterData[SpeciesId.BULBASAUR]).toEqual(starter);
    for (const id of reloaded.dreamPartnerIds) {
      expect(reloaded.dexData[id].ivs).toEqual([31, 31, 31, 31, 31, 31]);
      expect(reloaded.dexData[id].caughtAttr & DexAttr.DEFAULT_FORM).toBeTruthy();
      expect(reloaded.starterData[id].abilityAttr & AbilityAttr.ABILITY_HIDDEN).toBeTruthy();
      expect(reloaded.starterData[id].passiveAttr).toBe(Passive.UNLOCKED | Passive.ENABLED);
      expect(reloaded.starterData[id].eggMoves).toBe(15);
    }
    await expect(reloaded.previewDreamPartner([3, 3, 3])).rejects.toThrow("already been chosen");
    await expect(reloaded.confirmDreamPartner(skipped)).rejects.toThrow("out of date");
    expect(reloaded.dreamPartnerIds).toEqual([first, second]);
  });

  it("prevents a stale tab from spending a different slot or erasing either choice", async () => {
    const olderTab = new GameData(true);
    const stale = await olderTab.previewDreamPartner([3, 3, 3]);
    const first = await data.previewDreamPartner([0, 0, 2]);
    await data.confirmDreamPartner(first);
    await expect(olderTab.confirmDreamPartner(stale)).rejects.toThrow("out of date");
    expect(olderTab.dreamPartnerIds).toEqual([first]);
    const second = await data.previewDreamPartner([2, 1, 0]);
    await data.confirmDreamPartner(second);
    expect(await olderTab.saveSystem()).toBe(true);
    const reloaded = new GameData(true);
    expect(await reloaded.loadSystem()).toBe(true);
    expect(reloaded.dreamPartnerIds).toEqual([first, second]);
    expect(reloaded.starterData[second].eggMoves).toBe(15);
  });

  it("preserves an existing shiny, candy, player-selected passive state and classic wins", () => {
    const id = SpeciesId.EEVEE;
    data.dexData[id].caughtAttr = DexAttr.SHINY | DexAttr.VARIANT_3;
    Object.assign(data.starterData[id], { passiveAttr: Passive.UNLOCKED, candyCount: 98, classicWinCount: 5 });
    unlockDreamPartner(data, id);
    expect(data.dexData[id].caughtAttr & DexAttr.VARIANT_3).toBeTruthy();
    expect(data.starterData[id]).toMatchObject({ passiveAttr: Passive.UNLOCKED, candyCount: 98, classicWinCount: 5 });
  });

  it("leaves no partial grant if local storage fails", async () => {
    const before = structuredClone(data.starterData);
    const id = await data.previewDreamPartner([0, 0, 2]);
    vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new Error("Storage full");
    });
    await expect(data.confirmDreamPartner(id)).rejects.toThrow("Storage full");
    expect(data.dreamPartnerId).toBeUndefined();
    expect(data.starterData).toEqual(before);
    expect(await data.confirmDreamPartner(id)).toBe(id);
  });

  it("creates a missing cloud save, then confirms only the previewed partner and slot", async () => {
    vi.spyOn(appConstants, "bypassLogin", "get").mockReturnValue(false);
    const api = pokerogueApi.savedata.system;
    const preview = vi
      .spyOn(api, "previewDreamPartner")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(SpeciesId.EEVEE);
    const confirm = vi.spyOn(api, "confirmDreamPartner").mockResolvedValueOnce(SpeciesId.EEVEE);
    const save = vi.spyOn(api, "update").mockResolvedValue("");
    const first = await data.previewDreamPartner([0, 0, 2]);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledOnce();
    expect(JSON.parse(save.mock.calls[0][1]).dreamPartnerId).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(await data.confirmDreamPartner(first)).toBe(SpeciesId.EEVEE);
    expect(confirm).toHaveBeenCalledWith(first, 1, expect.any(String));

    preview.mockResolvedValueOnce(SpeciesId.DRATINI);
    const second = await data.previewDreamPartner([1, 2, 3]);
    expect(preview).toHaveBeenLastCalledWith([1, 2, 3], 2, expect.any(String));
    confirm.mockRejectedValueOnce(new Error("Connection interrupted")).mockResolvedValueOnce(second);
    await expect(data.confirmDreamPartner(second)).rejects.toThrow("Connection interrupted");
    expect(data.dreamPartnerIds).toEqual([first]);
    expect(await data.confirmDreamPartner(second)).toBe(second);
    expect(confirm).toHaveBeenLastCalledWith(second, 2, expect.any(String));
    expect(data.dreamPartnerIds).toEqual([first, second]);
  });

  it("restores both cloud grants after a lost response even when a newer cache has only one", async () => {
    vi.spyOn(appConstants, "bypassLogin", "get").mockReturnValue(false);
    const api = pokerogueApi.savedata.system;
    const save = vi.spyOn(api, "update").mockResolvedValue("");
    data.dreamPartnerId = SpeciesId.EEVEE;
    await data.saveSystem();
    const system = JSON.parse(save.mock.calls[0][1]);
    system.secondDreamPartnerId = SpeciesId.DRATINI;
    system.timestamp -= 1000;
    vi.spyOn(api, "get").mockResolvedValue(JSON.stringify(system));
    const restored = new GameData(true);
    expect(await restored.loadSystem()).toBe(true);
    expect(restored.dreamPartnerIds).toEqual([SpeciesId.EEVEE, SpeciesId.DRATINI]);
    expect(restored.starterData[SpeciesId.DRATINI].eggMoves).toBe(15);
    expect(restored.starterData[SpeciesId.EEVEE].eggMoves).toBe(15);
  });
});
