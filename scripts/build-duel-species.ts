/** Rebuild the server's standalone rules data with `pnpm exec vite-node scripts/build-duel-species.ts`. */
import type { BattleScene } from "#app/battle-scene";
import { initGlobalScene } from "#app/global-scene";
import { FormChangeItem } from "#enums/form-change-item";
import { MAX_REGULAR_POKEMON_TYPE, PokemonType } from "#enums/pokemon-type";
import { SpeciesId } from "#enums/species-id";
import { mockContext } from "#test/mocks/mock-context-canvas";
import { toCamelCase } from "#utils/strings";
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
const { SpeciesFormChangeItemTrigger } = await import("#data/form-change-triggers");
const root = join(import.meta.dirname, "..");
const output = join(root, "selfhost/backend/duel_species.json");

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

function transformations(id: SpeciesId) {
  const candidates: [string, number, number | null, ...number[], string, string][] = [];
  for (const member of [id, ...registry.getEvolutionChain(id)]) {
    for (const [index, form] of registry.getSpecies(member).forms.entries()) {
      if (!/^(mega|gigantamax)(-|$)/.test(form.formKey)) {
        continue;
      }
      const name = speciesName(member);
      const key = toCamelCase(form.formKey);
      const label = battleForms[key] ?? battleForms.mega;
      const formName = label.replace("{{pokemonName}}", name);
      const change = registry.getFormChanges(member).find(c => c.formKey === form.formKey);
      const trigger = change?.findTrigger(SpeciesFormChangeItemTrigger);
      const item =
        trigger instanceof SpeciesFormChangeItemTrigger && items.FormChangeItem[FormChangeItem[trigger.item]];
      // Story-only Mega forms have no item trigger in classic runs.
      const stone = name + "进化石" + (formName.match(/[ＸＹＺ]$/)?.[0] ?? "");
      candidates.push([formName, form.type1, form.type2, ...form.baseStats, spriteKey(member, index), item || stone]);
    }
  }
  return candidates;
}

const starters = registry.getAllStarters(true);
const species = Object.fromEntries(
  starters.map(({ speciesId, type1, type2, baseStats }) => [
    speciesId,
    [speciesName(speciesId), type1, type2, ...baseStats, spriteKey(speciesId)],
  ]),
);
const changes = Object.fromEntries(
  starters
    .map(({ speciesId }) => [speciesId, transformations(speciesId)] as const)
    .filter(([, list]) => list.length > 0),
);
const json = JSON.stringify({ types, chart, defaults: defaultStarterSpecies, species, changes });
writeFileSync(output, json + "\n");
execFileSync("pnpm", ["exec", "biome", "format", "--write", output]);
