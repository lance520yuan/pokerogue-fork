import { speciesDataRegistry } from "#app/global-species-data-registry";
import { allMoves } from "#data/data-lists";
import { getLevelMoves } from "#field/learnsets";
import evolutions from "../../data/duel-evolutions.json";
import variants from "../../data/duel-variants.json";

export interface DuelVariant {
  speciesId: number;
  formIndex: number;
  label: string;
}
const choices: Readonly<Record<number, readonly number[]>> = evolutions;
const branches: Readonly<Record<number, DuelVariant>> = variants;

/** Only draft selections carry synthetic IDs. The battle engine always uses real species IDs. */
export function duelSpeciesId(id: number): number {
  return branches[id]?.speciesId ?? id;
}

export function duelFormIndex(id: number): number {
  return branches[id]?.formIndex ?? 0;
}

/** Restrict transformations to the selected evolution style. Story forms can have unrelated prerequisites. */
export function matchesDuelBranch(id: number, formKey: string): boolean {
  const branch = branches[id];
  if (!branch) {
    return true;
  }
  const source = speciesDataRegistry.getSpecies(branch.speciesId).getFormKey(branch.formIndex);
  const changes = speciesDataRegistry.getFormChanges(branch.speciesId).filter(change => change.formKey === formKey);
  return changes.length === 0 || changes.some(change => change.preFormKey === source);
}

export function duelSpeciesName(id: number): string {
  const name = speciesDataRegistry.getSpecies(duelSpeciesId(id)).getExpandedSpeciesName();
  return branches[id] ? `${name}·${branches[id].label}` : name;
}

export function duelForms(id: number): readonly number[] {
  return choices[id] ?? [];
}

/** The same level-up, evolution and reminder pool as a level 50 party member. */
export function duelMoves(id: number): readonly number[] {
  return duelLevelMoves(duelSpeciesId(id), duelFormIndex(id));
}

/** Also used by the catalog generator before the new selection IDs are written. */
export function duelLevelMoves(speciesId: number, formIndex: number): readonly number[] {
  const species = speciesDataRegistry.getPokemonSpeciesForm(speciesId, formIndex);
  const context = { level: 50, startingLevel: 1, pokemonSpeciesForm: species, pokemonFormKey: species.getFormKey() };
  return getLevelMoves(context, true, true, true)
    .map(([, move]) => move)
    .filter(move => move > 0 && allMoves[move] && !allMoves[move].isUnimplemented);
}
