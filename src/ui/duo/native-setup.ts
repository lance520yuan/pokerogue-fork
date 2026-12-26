import { generateMoveset } from "#ai/ai-moveset-gen";
import { Battle } from "#app/battle";
import { globalScene } from "#app/global-scene";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { allMoves, modifierTypes } from "#data/data-lists";
import { Gender } from "#data/gender";
import { BattleType } from "#enums/battle-type";
import { BerryType } from "#enums/berry-type";
import { BiomeId } from "#enums/biome-id";
import { MoveCategory } from "#enums/move-category";
import { Nature } from "#enums/nature";
import { TrainerSlot } from "#enums/trainer-slot";
import type { Pokemon } from "#field/pokemon";
import { PokemonHeldItemModifierType } from "#modifiers/modifier-type";
import { generateModifierType } from "#mystery-encounters/encounter-phase-utils";
import { PokemonData } from "#system/pokemon-data";
import type { StarterMoveset } from "#types/save-data";
import { randSeedInt, randSeedItem } from "#utils/common";
import { getEnumValues } from "#utils/enums";
import { DuelTrainer } from "./duel-trainer";
import { duelFormIndex, duelMoves, duelSpeciesId, matchesDuelBranch } from "./evolutions";
import type { NativeDuel } from "./native-duel";

interface DuelMember {
  species: number;
  item: { id: string; kind: string; name: string; sprite?: string };
  moves?: number[];
}

export interface NativeSetup {
  seed: string;
  rosters: DuelMember[][];
}

const LEVEL = 50;
const branchGender = new Map([
  ["female", Gender.FEMALE],
  ["male", Gender.MALE],
]);
const heldItems = new Map<string, keyof typeof modifierTypes>([
  ["focus_band", "FOCUS_BAND"],
  ["quick_claw", "QUICK_CLAW"],
  ["kings_rock", "KINGS_ROCK"],
  ["leftovers", "LEFTOVERS"],
  ["shell_bell", "SHELL_BELL"],
  ["sitrus", "BERRY"],
]);

/** Preserve the trainer generator's choices, replacing TMs outside the shared level-up pool. */
function autoMoves(pokemon: Pokemon, selection: number): number[] {
  const pool = new Set(duelMoves(selection));
  generateMoveset(pokemon);
  const picked = pokemon.moveset.map(m => m.moveId).filter(id => pool.has(id));
  const damage = (id: number) => allMoves[id].category !== MoveCategory.STATUS;
  const reserve = [...pool].reverse().sort((a, b) => Number(damage(b)) - Number(damage(a)));
  // Keep at least one attack whenever the species has one available.
  if (!picked.some(damage) && reserve.some(damage)) {
    picked.unshift(reserve[0]);
  }
  return [...new Set([...picked, ...reserve])].slice(0, 4);
}

/** Already transformed when the encounter opens, including forms without a story item trigger. */
function createMember(member: DuelMember, player: boolean, id: number): Pokemon {
  const speciesId = duelSpeciesId(member.species);
  const species = speciesDataRegistry.getSpecies(speciesId);
  const baseIndex = duelFormIndex(member.species);
  const branchKey = species.getFormKey(baseIndex);
  const { item, moves } = member;
  const formIndex =
    item.kind === "held"
      ? baseIndex
      : species.forms.findIndex(
          (candidate, i) =>
            candidate.formKey.startsWith(item.kind)
            && `${speciesId}-${species.getFormSpriteKey(i)}` === item.sprite
            && matchesDuelBranch(member.species, candidate.formKey),
        );
  if (formIndex < 0) {
    throw new Error("Invalid duel form");
  }
  const form = species.forms[formIndex] ?? species;
  // Build both sides from the same inputs. Regular trainer generation rolls enemy IVs
  // by wave, and starter generation normally consults the player's progress.
  const data = new PokemonData({
    id,
    player,
    species: speciesId,
    level: LEVEL,
    metLevel: LEVEL,
    formIndex,
    ivs: new Array(6).fill(31),
    abilityIndex: form.ability2 && form.ability2 !== form.ability1 ? randSeedInt(2) : 0,
    nature: randSeedItem(getEnumValues(Nature)),
    gender: branchGender.get(branchKey) ?? species.generateGender(),
    shiny: false,
    variant: 0,
    teraType: form.type1,
  });
  const prepare = (pokemon: Pokemon) => {
    pokemon.calculateStats();
    // The server validates configured moves against the level-50 pool, not the starter pool.
    const selected = moves?.length ? moves : autoMoves(pokemon, member.species);
    pokemon.moveset = [];
    pokemon.tryPopulateMoveset(selected as StarterMoveset, true);
  };
  if (player) {
    const pokemon = globalScene.addPlayerPokemon(
      species,
      LEVEL,
      data.abilityIndex,
      formIndex,
      data.gender,
      false,
      0,
      data.ivs,
      data.nature,
      data,
      prepare,
    );
    globalScene.getPlayerParty().push(pokemon);
    return pokemon;
  }
  const enemy = globalScene.addEnemyPokemon(species, LEVEL, TrainerSlot.TRAINER, false, true, data, prepare);
  globalScene.currentBattle.enemyParty.push(enemy);
  return enemy;
}

async function equip(pokemon: Pokemon, item: DuelMember["item"]): Promise<void> {
  if (item.kind !== "held") {
    return;
  }
  const key = heldItems.get(item.id);
  const type = key && generateModifierType(modifierTypes[key], key === "BERRY" ? [BerryType.SITRUS] : undefined);
  if (!(type instanceof PokemonHeldItemModifierType)) {
    throw new Error("Invalid duel item");
  }
  const modifier = type.newModifier(pokemon);
  if (pokemon.isPlayer()) {
    globalScene.addModifier(modifier, true);
  } else {
    await globalScene.addEnemyModifier(modifier, true);
  }
}

/** Both clients simulate seat 0 as player. The caller owns the isolated game data and starts the phase queue. */
export async function setupNativeBattle({ seed, rosters }: NativeSetup, duel?: NativeDuel): Promise<void> {
  await globalScene.loadBiomeAssets(BiomeId.TOWN);
  globalScene.reset();
  globalScene.disableMenu = true;
  globalScene.sessionSlotId = -1;
  globalScene.sessionPlayTime = 0;
  globalScene.lastSavePlayTime = 0;
  globalScene.setSeed(seed);
  globalScene.resetSeed(1);
  const trainer = new DuelTrainer(duel?.opponent);
  globalScene.field.add(trainer);
  const battle = new Battle(globalScene.gameMode, {
    waveIndex: 1,
    battleType: BattleType.TRAINER,
    trainer,
    double: false,
  });
  // The viewer determines sprite atlases and HP panels at party construction time.
  if (duel) {
    battle.duel = duel;
  }
  globalScene.currentBattle = battle;
  battle.battleSeed = seed;
  battle.enemyLevels = rosters[1].map(() => LEVEL);
  battle.incrementTurn();

  const loads: Promise<void>[] = [];
  rosters.forEach((roster, seat) => {
    roster.forEach((member, slot) => {
      // Isolate each roll from trainer localization, earlier moveset choices and asset load timing.
      const id = seat * 6 + slot + 1;
      globalScene.executeWithSeedOffset(
        () => {
          const pokemon = createMember(member, seat === 0, id);
          pokemon.setVisible(false);
          loads.push(equip(pokemon, member.item), pokemon.loadAssets(false));
        },
        id,
        seed,
      );
    });
  });
  await Promise.all(loads);
  globalScene.updateModifiers(true, true);
  globalScene.updateModifiers(false, true);
  globalScene.resetSeed(1);
  // Loaded encounters preserve the supplied party and items and skip the normal run autosave.
  globalScene.phaseManager.pushNew("EncounterPhase", true);
  globalScene.phaseManager.pushNew("SummonPhase", 0, true, true);
}
