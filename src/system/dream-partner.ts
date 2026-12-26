import { defaultStarterSpecies } from "#app/constants";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { speciesEggMoves } from "#balance/egg-moves";
import { AbilityAttr } from "#enums/ability-attr";
import { DexAttr } from "#enums/dex-attr";
import { Nature } from "#enums/nature";
import { Passive } from "#enums/passive";
import type { SystemSaveData } from "#types/save-data";
import type { StarterSpeciesId } from "#types/starter-species-id";
import { randInt } from "#utils/common";
import pool from "../../selfhost/backend/dream_pool.json";

export type DreamAnswers = readonly [region: number, landscape: number, approach: number];
export type DreamPartnerSlot = 1 | 2;
export const MAX_DREAM_PARTNERS = 2;

/** A saved bond survives pool changes. Online builds can omit the answer table entirely. */
export function isValidDreamPartner(id: unknown): id is StarterSpeciesId {
  if (typeof id !== "number" || !Object.hasOwn(speciesEggMoves, id)) {
    return false;
  }
  return (
    speciesDataRegistry.isStarter(id)
    && !defaultStarterSpecies.includes(id as StarterSpeciesId)
    && !!speciesDataRegistry.getSpecies(id).abilityHidden
    && !!speciesDataRegistry.getPassive(id, 0)
  );
}

/** Only used for local saves. Online accounts are matched by the server. */
export function matchLocalPartner(
  [region, landscape, approach]: DreamAnswers,
  excluded: readonly number[] = [],
): StarterSpeciesId {
  const candidates = pool.filter(
    ([id, r, l, a]) => region === r && landscape === l && approach === a && !excluded.includes(id),
  );
  if (candidates.length === 0) {
    throw new Error("Invalid dream answers");
  }
  return candidates[randInt(candidates.length)][0] as StarterSpeciesId;
}

/** Also restores the grant if a cloud claim succeeded just before the client disconnected. */
export function unlockDreamPartner(data: Pick<SystemSaveData, "dexData" | "starterData">, id: StarterSpeciesId): void {
  const dex = data.dexData[id];
  const starter = data.starterData[id];
  const species = speciesDataRegistry.getSpecies(id);
  const gender = species.malePercent === null ? 0n : species.malePercent === 0 ? DexAttr.FEMALE : DexAttr.MALE;
  const form = DexAttr.NON_SHINY | DexAttr.DEFAULT_VARIANT | DexAttr.DEFAULT_FORM | gender;
  dex.seenAttr |= form;
  dex.caughtAttr |= form;
  dex.natureAttr ||= 1 << (Nature.HARDY + 1);
  dex.ivs = [31, 31, 31, 31, 31, 31];
  starter.abilityAttr |= AbilityAttr.ABILITY_1 | AbilityAttr.ABILITY_HIDDEN;
  starter.eggMoves |= (1 << speciesEggMoves[id].length) - 1;
  // Respect a player's decision to turn off an already unlocked passive.
  if (!(starter.passiveAttr & Passive.UNLOCKED)) {
    starter.passiveAttr |= Passive.UNLOCKED | Passive.ENABLED;
  }
}
