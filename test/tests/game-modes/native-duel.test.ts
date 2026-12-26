import type { DuelRoom, NativeAction, NativeBattle } from "#api/duo-api";
import { getArenaTagDisplaySide } from "#data/arena-tag";
import { Gender } from "#data/gender";
import { AbilityId } from "#enums/ability-id";
import { ArenaTagSide } from "#enums/arena-tag-side";
import { ArenaTagType } from "#enums/arena-tag-type";
import { BattleType } from "#enums/battle-type";
import { BattlerIndex } from "#enums/battler-index";
import { MoveId } from "#enums/move-id";
import { PlayerGender } from "#enums/player-gender";
import { PokemonType } from "#enums/pokemon-type";
import { SpeciesId } from "#enums/species-id";
import { UiMode } from "#enums/ui-mode";
import { GameManager } from "#test/framework/game-manager";
import { duelForms, duelMoves, duelSpeciesId, duelSpeciesName } from "#ui/duo/evolutions";
import { NativeDuel } from "#ui/duo/native-duel";
import { setupNativeBattle } from "#ui/duo/native-setup";
import { EnemyBattleInfo } from "#ui/enemy-battle-info";
import { PlayerBattleInfo } from "#ui/player-battle-info";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Rosters = NativeBattle["rosters"];
type Pair = NativeBattle["history"][number];
const seed = "abcdefghijklmnopqrstuvwx";

function member(species: SpeciesId, itemId = "leftovers", moves: MoveId[] = []): Rosters[number][number] {
  const [kind, sprite] = itemId.split(":");
  const item = { id: itemId, name: itemId, description: "" };
  return {
    species,
    moves,
    item: kind === "mega" || kind === "gigantamax" ? { ...item, kind, sprite } : { ...item, kind: "held" },
  };
}

function action(move: NativeAction["move"], index = 0): NativeAction {
  return { move, index, state: "test" };
}

describe("Native trainer duels", () => {
  let phaserGame: Phaser.Game;
  let game: GameManager;

  beforeAll(() => {
    phaserGame = new Phaser.Game({ type: Phaser.HEADLESS });
  });

  beforeEach(async () => {
    game = new GameManager(phaserGame);
    await game.runToTitle();
    vi.spyOn(game.scene.ui, "shouldSkipDialogue").mockReturnValue(true);
  });

  /** Supply agreed commands in replay mode. Keep the actual phase queue, turn ordering and damage calculation. */
  async function start(seat: 0 | 1, rosters: Rosters, history: Pair[]) {
    const battle: NativeBattle = { engine: "native", phase: "battle", winner: null, seed, turn: 1, rosters, history };
    const room: DuelRoom = {
      code: "ABCDEF",
      mode: "duel",
      seat,
      battle,
      round: 1,
      draft: null,
      public: false,
      players: [
        { username: "Host", gender: PlayerGender.MALE, starter: null, submitted: false },
        { username: "Guest", gender: PlayerGender.FEMALE, starter: null, submitted: false },
      ],
    };
    const duel = new NativeDuel(room, battle);
    const transport = duel as unknown as { exchange(stage: string): Promise<Pair> };
    const exchange = vi.spyOn(transport, "exchange").mockRejectedValue(new Error("Unexpected duel command"));
    for (const pair of history) {
      exchange.mockResolvedValueOnce(pair);
    }
    await duel.start();
    expect(game.scene.currentBattle.duel).toBe(duel);
    return exchange;
  }

  async function playTurn() {
    await game.phaseInterceptor.to("CommandPhase");
    await game.phaseInterceptor.to("CommandPhase", false);
  }

  /** The local view can move both sprites, but must not change the deterministic battle order. */
  function expectPerspective(seat: 0 | 1) {
    const { scene } = game;
    const host = scene.getPlayerField()[0];
    const guest = scene.getEnemyField()[0];
    const [near, far] = seat === 0 ? [host, guest] : [guest, host];
    expect(host.getBattlerIndex()).toBe(BattlerIndex.PLAYER);
    expect(guest.getBattlerIndex()).toBe(BattlerIndex.ENEMY);
    expect(scene.currentBattle.duel?.pokemon).toBe(near);
    expect(near.isNearSide()).toBe(true);
    expect(far.isNearSide()).toBe(false);
    expect(near.x).toBeLessThan(far.x);
    expect(near.y).toBeGreaterThan(far.y);
    expect(near.getBattleSpriteKey()).toBe(near.getBattleSpriteKey(true));
    expect(far.getBattleSpriteKey()).toBe(far.getBattleSpriteKey(false));
    expect(near.getBattleInfo()).toBeInstanceOf(PlayerBattleInfo);
    expect(far.getBattleInfo()).toBeInstanceOf(EnemyBattleInfo);
    expect(scene.currentBattle.trainer?.getName()).toBe(seat === 0 ? "Guest" : "Host");
    expect(scene.currentBattle.trainer?.getKey()).toBe(seat === 0 ? "player_f" : "player_m");
  }

  it.each([0, 1] as const)("keeps the local view on seat %i through a guest's U-turn and both switches", async seat => {
    const rosters = [
      [member(SpeciesId.MAGIKARP, "leftovers", [MoveId.SPLASH]), member(SpeciesId.BULBASAUR)],
      [member(SpeciesId.SPRIGATITO, "leftovers", [MoveId.U_TURN]), member(SpeciesId.RALTS), member(SpeciesId.SQUIRTLE)],
    ];
    const exchange = await start(seat, rosters, [
      [action("fight"), action("fight")],
      [action("auto"), action("switch", 2)],
      [action("switch", 1), action("switch", 1)],
    ]);
    await game.phaseInterceptor.to("CommandPhase");
    expectPerspective(seat);
    await game.phaseInterceptor.to("CommandPhase", false);
    expect(exchange).toHaveBeenLastCalledWith("switch-1");
    expect(game.scene.getEnemyField()[0].species.speciesId).toBe(SpeciesId.SQUIRTLE);
    expectPerspective(seat);
    await playTurn();
    expect(game.scene.getPlayerField()[0].species.speciesId).toBe(SpeciesId.BULBASAUR);
    expect(game.scene.getEnemyField()[0].species.speciesId).toBe(SpeciesId.RALTS);
    expectPerspective(seat);
  });

  it.each([0, 1] as const)("describes the guest's Tailwind from seat %i without changing its target", async seat => {
    const rosters = [
      [member(SpeciesId.MAGIKARP, "leftovers", [MoveId.SPLASH])],
      [member(SpeciesId.PIDGEOT, "leftovers", [MoveId.TAILWIND])],
    ];
    await start(seat, rosters, [[action("fight"), action("fight")]]);
    await playTurn();
    expect(game).toHaveArenaTag(ArenaTagType.TAILWIND, ArenaTagSide.ENEMY);
    expect(game).not.toHaveArenaTag(ArenaTagType.TAILWIND, ArenaTagSide.PLAYER);
    expect(getArenaTagDisplaySide(ArenaTagSide.ENEMY)).toBe(seat ? ArenaTagSide.PLAYER : ArenaTagSide.ENEMY);
    expect(getArenaTagDisplaySide(ArenaTagSide.PLAYER)).toBe(seat ? ArenaTagSide.ENEMY : ArenaTagSide.PLAYER);
    expect(getArenaTagDisplaySide(ArenaTagSide.BOTH)).toBe(ArenaTagSide.BOTH);
  });

  it("offers the original species, intermediate stages and valid branches without crossing regional lines", () => {
    expect(duelForms(SpeciesId.RALTS)).toEqual([
      SpeciesId.RALTS,
      SpeciesId.KIRLIA,
      SpeciesId.GARDEVOIR,
      SpeciesId.GALLADE,
    ]);
    expect(duelForms(SpeciesId.WOOPER)).toEqual([SpeciesId.WOOPER, SpeciesId.QUAGSIRE]);
    expect(duelForms(SpeciesId.PALDEA_WOOPER)).toEqual([SpeciesId.PALDEA_WOOPER, SpeciesId.CLODSIRE]);
    expect(duelForms(SpeciesId.DITTO)).toEqual([SpeciesId.DITTO]);
    expect(duelForms(-1)).toEqual([]);
  });

  it("preserves both Urshifu styles and gender-specific evolutions across the draft and real battle", async () => {
    const [, single, rapid] = duelForms(SpeciesId.KUBFU);
    const [, male, female] = duelForms(SpeciesId.ESPURR);
    expect(single).toBe(SpeciesId.URSHIFU);
    expect(duelSpeciesId(rapid)).toBe(single);
    expect(duelSpeciesName(single)).not.toBe(duelSpeciesName(rapid));
    expect(duelMoves(single)).toContain(MoveId.WICKED_BLOW);
    expect(duelMoves(single)).not.toContain(MoveId.SURGING_STRIKES);
    expect(duelMoves(rapid)).toContain(MoveId.SURGING_STRIKES);
    expect(duelMoves(rapid)).not.toContain(MoveId.WICKED_BLOW);

    const { scene } = game;
    scene.phaseManager.clearAllPhases();
    const rosters = [
      [member(single), member(male)],
      [member(rapid, "gigantamax:892-gigantamax-rapid", [MoveId.SURGING_STRIKES]), member(female)],
    ];
    await setupNativeBattle({ seed, rosters });
    const [dark, maleMeowstic] = scene.getPlayerParty();
    const [water, femaleMeowstic] = scene.getEnemyParty();
    expect(dark.getTypes()).toContain(PokemonType.DARK);
    expect(water.species.speciesId).toBe(SpeciesId.URSHIFU);
    expect(water.getTypes()).toContain(PokemonType.WATER);
    expect(water.getFormKey()).toBe("gigantamax-rapid");
    expect(water.getMoveset()[0].moveId).toBe(MoveId.SURGING_STRIKES);
    expect(maleMeowstic.getGender()).toBe(Gender.MALE);
    expect(femaleMeowstic.getGender()).toBe(Gender.FEMALE);
    expect(femaleMeowstic.getFormKey()).toBe("female");
  });

  it("recreates level 50 stats, abilities, forms and legal moves from the same seed", async () => {
    const { scene } = game;
    const rosters = [
      [member(SpeciesId.CHARIZARD, "mega:6-mega-x", [MoveId.FLAMETHROWER, MoveId.SLASH]), member(SpeciesId.KIRLIA)],
      [member(SpeciesId.BLASTOISE, "gigantamax:9-gigantamax", [MoveId.WATER_GUN]), member(SpeciesId.DITTO, "sitrus")],
    ];
    await scene.ui.setMode(UiMode.MESSAGE);
    const build = async () => {
      scene.phaseManager.clearAllPhases();
      await setupNativeBattle({ seed, rosters });
      expect(scene.currentBattle.battleType).toBe(BattleType.TRAINER);
      expect(scene.currentBattle.double).toBe(false);
      return [...scene.getPlayerParty(), ...scene.getEnemyParty()].map(p => {
        expect(p.level).toBe(50);
        expect(p.hp).toBe(p.getMaxHp());
        expect(p.hp).toBeGreaterThan(0);
        const moves = p.getMoveset().map(m => m.moveId);
        expect(new Set(moves).size).toBe(moves.length);
        expect(duelMoves(p.species.speciesId)).toEqual(expect.arrayContaining(moves));
        return {
          id: p.id,
          stats: p.stats.slice(),
          nature: p.nature,
          ability: p.getAbility().id,
          form: p.getFormKey(),
          moves,
        };
      });
    };
    const first = await build();
    expect(first[0]).toMatchObject({
      form: "mega-x",
      ability: AbilityId.TOUGH_CLAWS,
      moves: [MoveId.FLAMETHROWER, MoveId.SLASH],
    });
    expect(first[1].moves).toHaveLength(4);
    expect(first[2]).toMatchObject({ form: "gigantamax", moves: [MoveId.WATER_GUN] });
    expect(first[3].moves).toEqual([MoveId.TRANSFORM]);
    expect(await build()).toEqual(first);
  });

  it.each([
    member(SpeciesId.CHARMANDER, "mega:6-mega-x"),
    member(SpeciesId.URSHIFU, "gigantamax:892-gigantamax-rapid"),
  ])("rejects an incompatible transformation for species $species before queuing the encounter", async invalid => {
    const { scene } = game;
    scene.phaseManager.clearAllPhases();
    const rosters = [[invalid], [member(SpeciesId.SQUIRTLE)]];
    await expect(setupNativeBattle({ seed, rosters })).rejects.toThrow("Invalid duel form");
    expect(scene.phaseManager.hasPhaseOfType("EncounterPhase")).toBe(false);
  });

  it("executes both attacks and switches, consumes PP and leaves the original save untouched", async () => {
    const { scene } = game;
    const original = scene.gameData;
    const save = vi.spyOn(original, "saveAll");
    const saveSystem = vi.spyOn(original, "saveSystem");
    const rosters = [
      [member(SpeciesId.BULBASAUR, "shell_bell", [MoveId.GROWL, MoveId.TACKLE]), member(SpeciesId.CHARMANDER)],
      [member(SpeciesId.SQUIRTLE, "leftovers", [MoveId.TACKLE, MoveId.TAIL_WHIP]), member(SpeciesId.RALTS, "sitrus")],
    ];
    await start(1, rosters, [
      [action("fight", 1), action("fight", 0)],
      [action("switch", 1), action("switch", 1)],
    ]);
    expect(scene.gameData).not.toBe(original);
    const autosave = vi.spyOn(scene.gameData, "saveAll");
    await playTurn();
    const player = scene.getPlayerField()[0];
    const enemy = scene.getEnemyField()[0];
    expect(player.hp).toBeLessThan(player.getMaxHp());
    expect(enemy.hp).toBeLessThan(enemy.getMaxHp());
    expect(player.getMoveset().map(move => move.ppUsed)).toEqual([0, 1]);
    expect(enemy.getMoveset().map(move => move.ppUsed)).toEqual([1, 0]);
    await playTurn();
    expect(scene.getPlayerField()[0].species.speciesId).toBe(SpeciesId.CHARMANDER);
    expect(scene.getEnemyField()[0].species.speciesId).toBe(SpeciesId.RALTS);
    expect(game.phaseInterceptor.phaseLog).not.toContain("EnemyCommandPhase");
    expect(save).not.toHaveBeenCalled();
    expect(saveSystem).not.toHaveBeenCalled();
    expect(autosave).not.toHaveBeenCalled();
  });

  it.each([0, 1] as const)(
    "replaces a fainted lead on seat %i with the chosen reserve without run rewards",
    async seat => {
      const defenders = [member(SpeciesId.BULBASAUR), member(SpeciesId.RALTS), member(SpeciesId.BLASTOISE)];
      const attackers = [member(SpeciesId.CHARIZARD, "mega:6-mega-y", [MoveId.FLAMETHROWER])];
      const rosters = seat ? [attackers, defenders] : [defenders, attackers];
      const replacement: Pair = seat ? [action("auto"), action("switch", 2)] : [action("switch", 2), action("auto")];
      const exchange = await start(seat, rosters, [[action("fight"), action("fight")], replacement]);
      await playTurn();
      const party = seat ? game.scene.getEnemyParty() : game.scene.getPlayerParty();
      expect(party[0].species.speciesId).toBe(SpeciesId.BLASTOISE);
      expectPerspective(seat);
      expect(party.find(p => p.species.speciesId === SpeciesId.BULBASAUR)?.hp).toBe(0);
      expect(exchange).toHaveBeenLastCalledWith(`switch-${seat}`);
      expect(game.phaseInterceptor.phaseLog).not.toContain("VictoryPhase");
      expect(game.phaseInterceptor.phaseLog).not.toContain("GameOverPhase");
    },
  );
});
