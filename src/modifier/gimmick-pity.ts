import { globalScene } from "#app/global-scene";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { modifierTypes } from "#data/data-lists";
import { SpeciesFormKey } from "#enums/species-form-key";
import type { SpeciesId } from "#enums/species-id";
import type { PlayerPokemon, Pokemon } from "#field/pokemon";
import { GigantamaxAccessModifier, MegaEvolutionAccessModifier, TerastallizeAccessModifier } from "#modifiers/modifier";
import type { ModifierType, ModifierTypeOption } from "#modifiers/modifier-type";
import { FormChangeItemModifierType, ModifierTypeGenerator } from "#modifiers/modifier-type";
import type { ModifierTypeFunc } from "#types/modifier-types";

/** Number of eligible non-gimmick shops before a guaranteed gimmick item is injected. */
export const GIMMICK_PITY_THRESHOLD = 15;

const PITY_STORAGE_KEY = "pokerogue_gimmick_pity_v1";

export interface PartyGimmickEligibility {
  hasMegaLine: boolean;
  hasDynamaxLine: boolean;
}

interface StoredPityState {
  seed: string;
  misses: number;
  lastWave: number;
}

/**
 * Inspect the party and every reachable future evolution of each party member
 * so unevolved starters (e.g. Charmander, Bulbasaur, Rookidee) already boost
 * Mega Bracelet and Dynamax Band odds early in a run.
 */
export function analyzePartyGimmickEligibility(party: readonly Pokemon[]): PartyGimmickEligibility {
  let hasMegaLine = false;
  let hasDynamaxLine = false;

  const visited = new Set<SpeciesId>();
  const queue: SpeciesId[] = [];

  for (const pokemon of party) {
    const baseId = pokemon.species.speciesId;
    if (!visited.has(baseId)) {
      visited.add(baseId);
      queue.push(baseId);
    }
    if (pokemon.isFusion() && pokemon.fusionSpecies) {
      const fusionId = pokemon.fusionSpecies.speciesId;
      if (!visited.has(fusionId)) {
        visited.add(fusionId);
        queue.push(fusionId);
      }
    }
  }

  while (queue.length > 0 && (!hasMegaLine || !hasDynamaxLine)) {
    const speciesId = queue.shift()!;
    const formChanges = speciesDataRegistry.getFormChanges(speciesId);
    if (formChanges) {
      for (const fc of formChanges) {
        if (fc.formKey.includes(SpeciesFormKey.MEGA) || fc.formKey.includes(SpeciesFormKey.PRIMAL)) {
          hasMegaLine = true;
        }
        if (fc.formKey.includes(SpeciesFormKey.GIGANTAMAX) || fc.formKey.includes(SpeciesFormKey.ETERNAMAX)) {
          hasDynamaxLine = true;
        }
      }
    }

    const evolutions = speciesDataRegistry.getEvolutions(speciesId);
    if (evolutions) {
      for (const evo of evolutions) {
        if (!visited.has(evo.speciesId)) {
          visited.add(evo.speciesId);
          queue.push(evo.speciesId);
        }
      }
    }
  }

  return { hasMegaLine, hasDynamaxLine };
}

export function isGimmickModifierType(type: ModifierType | null | undefined): boolean {
  if (!type) {
    return false;
  }
  if (type instanceof FormChangeItemModifierType) {
    return true;
  }
  return type.id === "MEGA_BRACELET" || type.id === "DYNAMAX_BAND" || type.id === "TERA_ORB";
}

function readPityState(seed: string): StoredPityState {
  try {
    const raw = localStorage.getItem(PITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredPityState;
      if (parsed && parsed.seed === seed && typeof parsed.misses === "number" && typeof parsed.lastWave === "number") {
        return parsed;
      }
    }
  } catch {
    // Ignore unavailable or corrupted localStorage.
  }
  return { seed, misses: 0, lastWave: -1 };
}

function writePityState(state: StoredPityState): void {
  try {
    localStorage.setItem(PITY_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / SSR errors.
  }
}

export function resetGimmickPity(seed?: string): void {
  const activeSeed = seed ?? globalScene?.seed ?? "";
  writePityState({ seed: activeSeed, misses: 0, lastWave: -1 });
}

/**
 * Pick the highest-priority gimmick modifier currently missing for this party.
 * Priority:
 *  1. An immediately usable rare form-change item (Mega Stone / Primal Orb / Max Mushroom)
 *  2. Mega Bracelet (if party or evo line can Mega / Primal)
 *  3. Dynamax Band (if party or evo line can Gigantamax / Eternamax)
 *  4. Tera Orb (from wave 20 onward)
 */
export function selectNextPityGimmickFunc(party: readonly PlayerPokemon[], waveIndex: number): ModifierTypeFunc | null {
  const hasMegaAccess = globalScene.getModifiers(MegaEvolutionAccessModifier).length > 0;
  const hasDynamaxAccess = globalScene.getModifiers(GigantamaxAccessModifier).length > 0;
  const hasTeraAccess = globalScene.getModifiers(TerastallizeAccessModifier).length > 0;

  // 1. If the player already holds an access band and a party member can use a Mega Stone / Max Mushroom now, prioritize it.
  if (hasMegaAccess || hasDynamaxAccess) {
    const rareGenerator = modifierTypes.RARE_FORM_CHANGE_ITEM();
    if (rareGenerator instanceof ModifierTypeGenerator && rareGenerator.generateType(party)) {
      return modifierTypes.RARE_FORM_CHANGE_ITEM;
    }
  }

  const eligibility = analyzePartyGimmickEligibility(party);

  if (!hasMegaAccess && eligibility.hasMegaLine) {
    return modifierTypes.MEGA_BRACELET;
  }
  if (!hasDynamaxAccess && eligibility.hasDynamaxLine) {
    return modifierTypes.DYNAMAX_BAND;
  }
  if (!hasTeraAccess && waveIndex >= 20) {
    return modifierTypes.TERA_ORB;
  }

  return null;
}

/**
 * Evaluate the gimmick pity counter for a freshly rolled reward shop.
 * Returns a guaranteed gimmick ModifierTypeFunc when the player has gone
 * `GIMMICK_PITY_THRESHOLD` eligible shops without seeing any gimmick item.
 */
export function evaluateGimmickPity(
  party: readonly PlayerPokemon[],
  options: readonly ModifierTypeOption[],
  waveIndex: number,
  seed: string,
): ModifierTypeFunc | null {
  const candidate = selectNextPityGimmickFunc(party, waveIndex);
  if (!candidate) {
    return null;
  }

  const state = readPityState(seed);

  // If the shop already rolled any gimmick item naturally, reset pity cleanly.
  if (options.some(opt => isGimmickModifierType(opt?.type))) {
    writePityState({ seed, misses: 0, lastWave: waveIndex });
    return null;
  }

  // Avoid double-counting the same wave on reloads.
  const nextMisses = state.lastWave === waveIndex ? state.misses : state.misses + 1;

  if (nextMisses >= GIMMICK_PITY_THRESHOLD) {
    writePityState({ seed, misses: 0, lastWave: waveIndex });
    return candidate;
  }

  writePityState({ seed, misses: nextMisses, lastWave: waveIndex });
  return null;
}
