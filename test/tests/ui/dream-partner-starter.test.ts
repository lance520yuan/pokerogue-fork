import { speciesDataRegistry } from "#app/global-species-data-registry";
import { speciesEggMoves } from "#balance/egg-moves";
import { allMoves } from "#data/data-lists";
import { Challenges } from "#enums/challenges";
import { MoveId } from "#enums/move-id";
import { SpeciesId } from "#enums/species-id";
import { UiMode } from "#enums/ui-mode";
import { unlockDreamPartner } from "#system/dream-partner";
import { GameManager } from "#test/framework/game-manager";
import type { StarterMoveset } from "#types/save-data";
import { SortCriteria, SortDirection } from "#ui/dropdown";
import { StarterContainer } from "#ui/starter-container";
import type { StarterSelectUiHandler } from "#ui/starter-select-ui-handler";
import { getStarterDetailsFromPreferences, getStarterMoves, sortStarterSpecies } from "#ui/starter-select-ui-utils";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pool from "../../../selfhost/backend/dream_pool.json";

describe("Dream partner starter selection", () => {
  let phaserGame: Phaser.Game;
  let game: GameManager;
  const partner = SpeciesId.EEVEE;

  beforeAll(() => {
    phaserGame = new Phaser.Game({ type: Phaser.HEADLESS });
  });

  beforeEach(async () => {
    game = new GameManager(phaserGame);
    await game.runToTitle();
    const { gameData } = game.scene;
    gameData.dreamPartnerId = partner;
    unlockDreamPartner(gameData, partner);
  });

  it("offers all implemented level, egg and compatible TM moves exactly once, respecting forms", () => {
    const moves = getStarterMoves(partner, 0);
    expect(moves.slice(0, 4)).toEqual([MoveId.TACKLE, MoveId.TAIL_WHIP, MoveId.GROWL, MoveId.HELPING_HAND]);
    const expected = [
      ...speciesDataRegistry.getLevelMoves(partner, 0).map(([, move]) => move),
      ...speciesEggMoves[partner],
      ...speciesDataRegistry.getTms(partner, 0),
    ].filter(move => !allMoves[move].isUnimplemented);
    expect(new Set(moves)).toEqual(new Set(expected));
    expect(moves).toHaveLength(new Set(expected).size);
    expect(moves).not.toContain(MoveId.BOUNCY_BUBBLE);
    expect(getStarterMoves(partner, 1)).toContain(MoveId.BOUNCY_BUBBLE);
    expect(getStarterMoves(SpeciesId.BULBASAUR, 0)).not.toContain(MoveId.SOLAR_BEAM);
  });

  it("accepts the selected moves when the party is created and rejects incompatible moves", () => {
    const pokemon = game.scene.addPlayerPokemon(speciesDataRegistry.getSpecies(partner), 5);
    const chosen: StarterMoveset = [MoveId.LAST_RESORT, MoveId.SHADOW_BALL, MoveId.WISH, MoveId.TACKLE];
    pokemon.tryPopulateMoveset(chosen);
    expect(pokemon.moveset.map(move => move.moveId)).toEqual(chosen);
    pokemon.tryPopulateMoveset([MoveId.BOUNCY_BUBBLE, MoveId.THUNDER]);
    expect(pokemon.moveset.map(move => move.moveId)).toEqual(chosen);
  });

  it("gives every potential partner a valid opening moveset and all four egg moves", () => {
    const { gameData } = game.scene;
    const partners = new Set(pool.map(([id]) => id));
    for (const id of speciesDataRegistry.getAllStarters().filter(starter => partners.has(starter))) {
      gameData.dreamPartnerId = id;
      unlockDreamPartner(gameData, id);
      const moves = getStarterMoves(id, 0);
      expect(moves, SpeciesId[id]).toEqual(expect.arrayContaining(speciesEggMoves[id]));
      const opening = moves.slice(0, 4) as StarterMoveset;
      expect(opening, SpeciesId[id]).toHaveLength(4);
      const form = speciesDataRegistry.getPokemonSpeciesForm(id, 0);
      expect(form.validateStarterMoveset(opening, gameData.starterData[id].eggMoves), SpeciesId[id]).toBe(true);
    }
  });

  it("pins the partner only in default order and respects a saved ability choice", () => {
    const starters = [SpeciesId.TREECKO, partner, SpeciesId.BULBASAUR] as const;
    const sorted = [...starters];
    sortStarterSpecies(sorted, SortCriteria.NUMBER, SortDirection.ASC);
    expect(sorted).toEqual([partner, SpeciesId.BULBASAUR, SpeciesId.TREECKO]);
    sortStarterSpecies(sorted, SortCriteria.NUMBER, SortDirection.DESC);
    expect(sorted).toEqual([SpeciesId.TREECKO, partner, SpeciesId.BULBASAUR]);
    expect(getStarterDetailsFromPreferences(partner).abilityIndex).toBe(2);
    expect(getStarterDetailsFromPreferences(partner, { abilityIndex: 0 }).abilityIndex).toBe(0);
  });

  it("pins and highlights both partners in confirmation order and keeps their moves and abilities", async () => {
    const { gameData, ui } = game.scene;
    const second = SpeciesId.VULPIX;
    gameData.secondDreamPartnerId = second;
    unlockDreamPartner(gameData, second);
    const handler = ui.handlers[UiMode.STARTER_SELECT] as StarterSelectUiHandler;
    const highlights = handler["dreamPartnerHighlights"];
    const visibility = highlights.map(highlight => vi.spyOn(highlight, "setVisible"));
    // Headless sprites do not support removal from the Phaser display list.
    vi.spyOn(StarterContainer.prototype, "setSpecies").mockImplementation(function (this: StarterContainer, id) {
      this.species = speciesDataRegistry.getSpecies(id);
    });
    await ui.setMode(UiMode.STARTER_SELECT, () => undefined);
    expect(handler["filteredStarterIds"].slice(0, 2)).toEqual([partner, second]);
    for (const [index, id] of ([partner, second] as const).entries()) {
      const container = handler["starterContainers"][index];
      expect(visibility[index]).toHaveBeenLastCalledWith(true);
      expect(highlights[index]).toMatchObject({ x: container.x, y: container.y + 2 });
      expect(getStarterDetailsFromPreferences(id).abilityIndex).toBe(2);
      const move = id === partner ? MoveId.SHADOW_BALL : MoveId.FIRE_BLAST;
      expect(getStarterMoves(id, 0)).toContain(move);
      expect(speciesDataRegistry.getSpecies(id).validateStarterMoveset([move], gameData.starterData[id].eggMoves)).toBe(
        true,
      );
    }
    handler["filteredStarterIds"] = [second];
    handler["updateScroll"]();
    expect(visibility[0]).toHaveBeenLastCalledWith(false);
    expect(visibility[1]).toHaveBeenLastCalledWith(true);
    expect(highlights[1].x).toBe(handler["starterContainers"][0].x);
  });

  it("keeps a saved TM and late move in the opening selection", () => {
    const chosen: StarterMoveset = [MoveId.LAST_RESORT, MoveId.SHADOW_BALL, MoveId.WISH, MoveId.TACKLE];
    game.scene.gameData.starterData[partner].moveset = { 0: chosen };
    const handler = game.scene.ui.handlers[UiMode.STARTER_SELECT] as StarterSelectUiHandler;
    handler["starterSummary"].setStarter(partner, {});
    handler["populateStarterMoveset"](partner, 0);
    expect(handler["starterMoveset"]).toEqual(chosen);
  });

  it("honors Fresh Start restrictions", () => {
    game.challengeMode.addChallenge(Challenges.FRESH_START, 2, 1);
    game.scene.gameMode.challenges = game.challengeMode.challenges;
    expect(getStarterMoves(partner, 0)).toEqual([
      MoveId.TACKLE,
      MoveId.TAIL_WHIP,
      MoveId.GROWL,
      MoveId.HELPING_HAND,
      MoveId.SAND_ATTACK,
    ]);
    expect(getStarterDetailsFromPreferences(partner).abilityIndex).toBe(0);
    expect(speciesDataRegistry.getSpecies(partner).validateStarterMoveset([MoveId.WISH], 15)).toBe(false);
  });

  it("keeps randomized moves hidden during starter selection", async () => {
    game.challengeMode.addChallenge(Challenges.MOVESET_RANDOMIZER, 1, 1);
    game.scene.gameMode.challenges = game.challengeMode.challenges;
    await game.scene.ui.setMode(UiMode.STARTER_SELECT);
    expect(getStarterMoves(partner, 0)).toEqual([]);
  });
});
