/** Rebuild the client and server duel catalogs with `pnpm exec vite-node scripts/build-duel-species.ts`. */
import type { BattleScene } from "#app/battle-scene";
import { initGlobalScene } from "#app/global-scene";
import { FormChangeItem } from "#enums/form-change-item";
import { MAX_REGULAR_POKEMON_TYPE, PokemonType } from "#enums/pokemon-type";
import { SpeciesId } from "#enums/species-id";
import { mockContext } from "#test/mocks/mock-context-canvas";
import type { DuelVariant } from "#ui/duo/evolutions";
import { toCamelCase, toPascalCase } from "#utils/strings";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import items from "../locales/zh-Hans/modifier-type.json";
import names from "../locales/zh-Hans/pokemon.json";
import forms from "../locales/zh-Hans/pokemon-form.json";
import battleForms from "../locales/zh-Hans/pokemon-form-battle.json";
import info from "../locales/zh-Hans/pokemon-info.json";

// Phaser checks canvas support when the species registry is imported.
const { window } = new JSDOM("", { url: "http://localhost/" });
const { document, Image, HTMLCanvasElement, Element, HTMLElement } = window;
HTMLCanvasElement.prototype.getContext = () => ({
  ...mockContext,
  getImageData: () => ({ data: new Uint8ClampedArray(16) }),
  putImageData: () => {},
  drawImage: () => {},
});
Object.assign(globalThis, { window, document, Image, HTMLCanvasElement, Element, HTMLElement });
const { defaultStarterSpecies } = await import("#app/constants");
const { SpeciesDataRegistry } = await import("#data/species-data-registry");
const { getTypeDamageMultiplier } = await import("#data/type");

// The type chart reads challenge modifiers from the active scene. PvP uses the standard chart.
initGlobalScene({ gameMode: { challenges: [] } } as unknown as BattleScene);
const ids = Array.from({ length: MAX_REGULAR_POKEMON_TYPE + 1 }, (_, id) => id);
const types = ids.map(id => info.type[toCamelCase(PokemonType[id])]);
const chart = ids.map(attack => ids.map(defense => getTypeDamageMultiplier(attack, defense)));
const registry = new SpeciesDataRegistry();
const { setSpeciesDataRegistry } = await import("#app/global-species-data-registry");
setSpeciesDataRegistry(registry);
const { initMoves } = await import("#moves/move");
initMoves();
const { duelLevelMoves } = await import("#ui/duo/evolutions");
const { SpeciesFormChangeItemTrigger } = await import("#data/form-change-triggers");
const root = join(import.meta.dirname, "..");
const output = join(root, "selfhost/backend/duel_species.json");
const evolutionOutput = join(root, "src/data/duel-evolutions.json");
const variantOutput = join(root, "src/data/duel-variants.json");

function speciesName(id: SpeciesId): string {
  const key = SpeciesId[id];
  const name = names[toCamelCase(key)];
  if (!name) {
    throw new Error(`Unknown species ${key}`);
  }
  const prefix = forms.appendForm[toCamelCase(key.split("_")[0])];
  return prefix?.replace("{{pokemonName}}", name) ?? name;
}

function spriteKey(id: SpeciesId, index = 0): string {
  const stem = registry.getSpecies(id).getFormSpriteKey(index);
  const sprite = stem ? `${id}-${stem}` : String(id);
  for (const facing of ["", "back/"]) {
    const base = join(root, "assets/images/pokemon", facing, sprite);
    if (!existsSync(base + ".png") || !existsSync(base + ".json")) {
      throw new Error(`Missing duel sprite ${base}`);
    }
  }
  return sprite;
}

function transformations(member: SpeciesId, branchIndex?: number) {
  const candidates: [string, number, number | null, ...number[], string, string][] = [];
  for (const [index, form] of registry.getSpecies(member).forms.entries()) {
    if (!/^(mega|gigantamax)(-|$)/.test(form.formKey)) {
      continue;
    }
    const changes = registry.getFormChanges(member).filter(c => c.formKey === form.formKey);
    // A branch may transform only through its own trigger, e.g. Urshifu's two G-Max styles.
    const change =
      branchIndex === undefined
        ? changes[0]
        : changes.find(c => c.preFormKey === registry.getSpecies(member).getFormKey(branchIndex));
    if (changes.length > 0 && !change) {
      continue;
    }
    const name = speciesName(member);
    const key = toCamelCase(form.formKey);
    const label = battleForms[key] ?? battleForms.mega;
    const formName = label.replace("{{pokemonName}}", name);
    const trigger = change?.findTrigger(SpeciesFormChangeItemTrigger);
    const item = trigger instanceof SpeciesFormChangeItemTrigger && items.FormChangeItem[FormChangeItem[trigger.item]];
    // Story-only Mega forms have no item trigger in classic runs.
    const stone = name + "进化石" + (formName.match(/[ＸＹＺ]$/)?.[0] ?? "");
    candidates.push([formName, form.type1, form.type2, ...form.baseStats, spriteKey(member, index), item || stone]);
  }
  return candidates;
}

function speciesRow(id: number, variant?: DuelVariant) {
  const speciesId = variant?.speciesId ?? id;
  const { type1, type2, baseStats } = variant
    ? registry.getPokemonSpeciesForm(speciesId, variant.formIndex)
    : registry.getSpecies(speciesId);
  const name = speciesName(speciesId) + (variant ? `·${variant.label}` : "");
  return [id, [name, type1, type2, ...baseStats, spriteKey(speciesId, variant?.formIndex)]] as const;
}

// Only evolution outcomes are selectable. Cosmetic costumes and transient battle forms stay out.
const variants: Record<number, DuelVariant> = {};
const branchIds = new Map<SpeciesId, number[]>();
for (const source of registry.getAllSpecies()) {
  const edges = registry.getEvolutions(source.speciesId);
  for (const speciesId of new Set(edges.map(edge => edge.speciesId))) {
    const keys = new Set(edges.filter(edge => edge.speciesId === speciesId).map(edge => edge.evoFormKey));
    if (keys.size < 2) {
      continue;
    }
    const species = registry.getSpecies(speciesId);
    const choices: number[] = [];
    for (const [formIndex, form] of species.forms.entries()) {
      if (!keys.has(form.formKey)) {
        continue;
      }
      const suffix = toPascalCase(form.formKey);
      const rootName = SpeciesId[species.getRootSpeciesId()].replace(/^HISUI_/, "");
      const label = forms[toCamelCase(SpeciesId[speciesId]) + suffix] ?? forms[toCamelCase(rootName) + suffix];
      if (typeof label !== "string" || !label || formIndex >= 100) {
        throw new Error(`Missing duel branch ${speciesId}-${form.formKey}`);
      }
      const id = formIndex === 0 ? speciesId : 1_000_000 + speciesId * 100 + formIndex;
      variants[id] = { speciesId, formIndex, label: label.replace(/的样子$/, "") };
      choices.push(id);
    }
    if (choices.length !== keys.size || choices[0] !== speciesId) {
      throw new Error(`Incomplete duel branches for ${speciesId}`);
    }
    branchIds.set(speciesId, choices);
  }
}

/** Walk each branch by stage, keeping the starter first and collapsing repeated evolution conditions. */
function selectableSpecies(starter: SpeciesId): number[] {
  const seen = new Set<SpeciesId>([starter]);
  // Set iterators visit new members in insertion order. Sort siblings so ordinary forms come before regional ones.
  for (const member of seen) {
    const children = registry.getEvolutions(member).map(edge => edge.speciesId);
    for (const child of children.toSorted((a, b) => a - b)) {
      seen.add(child);
    }
  }
  return [...seen].flatMap(id => branchIds.get(id) ?? [id]);
}

const starters = registry.getAllStarters();
const species = Object.fromEntries(starters.map(id => speciesRow(id)));
const evolutions = Object.fromEntries(starters.map(id => [id, selectableSpecies(id)] as const));
const selectable = [...new Set(Object.values(evolutions).flat())];
const evolvedSpecies = Object.fromEntries(
  selectable.filter(id => !starters.includes(id)).map(id => speciesRow(id, variants[id])),
);
const evolvedChanges = Object.fromEntries(
  selectable
    .map(id => [id, transformations(variants[id]?.speciesId ?? id, variants[id]?.formIndex)] as const)
    .filter(([, list]) => list.length > 0),
);

// Keep the original starter-wide pool for consumers that still expect all descendant forms.
const changes = Object.fromEntries(
  starters
    .map(id => [id, [id, ...registry.getEvolutionChain(id)].flatMap(member => transformations(member))] as const)
    .filter(([, list]) => list.length > 0),
);
const json = JSON.stringify({
  types,
  chart,
  defaults: defaultStarterSpecies,
  species,
  changes,
  evolutions,
  evolvedSpecies,
  evolvedChanges,
  moves: Object.fromEntries(
    selectable.map(id => [id, duelLevelMoves(variants[id]?.speciesId ?? id, variants[id]?.formIndex ?? 0)]),
  ),
});
writeFileSync(output, json + "\n");
writeFileSync(evolutionOutput, JSON.stringify(evolutions) + "\n");
writeFileSync(variantOutput, JSON.stringify(variants) + "\n");
execFileSync("pnpm", ["exec", "biome", "format", "--write", output, evolutionOutput, variantOutput]);
