#!/usr/bin/env -S pnpm exec vite-node
/**
 * Generate an authoritative species catalog (Chinese + English names, real unlock bitmasks,
 * abilities, passives, egg moves, and starter costs) for the Web Admin Console.
 *
 * Output: selfhost/backend/species_catalog.json
 */

import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://poke.8472916.xyz/" });
(dom.window.HTMLCanvasElement.prototype as any).getContext = () => ({
  fillStyle: "",
  fillRect: () => {},
  clearRect: () => {},
  getImageData: () => ({ data: new Uint8ClampedArray(16) }),
  putImageData: () => {},
  drawImage: () => {},
  save: () => {},
  restore: () => {},
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Image: dom.window.Image,
  HTMLCanvasElement: dom.window.HTMLCanvasElement,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  localStorage: dom.window.localStorage,
});
if (!("navigator" in globalThis)) {
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
}

function enumKeyToCamel(key: string): string {
  return key
    .toLowerCase()
    .split("_")
    .map((part, idx) => (idx === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");
}

function readJson(filePath: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(filePath, "utf-8"));
}

async function main(): Promise<void> {
  const [
    { speciesEggMoves },
    { initSpeciesDataRegistry },
    { AbilityAttr },
    { AbilityId },
    { DexAttr },
    { MoveId },
    { SpeciesId },
    registryMod,
    { clearVariantData, variantData },
  ] = await Promise.all([
    import("../src/data/balance/moves/egg-moves.ts"),
    import("../src/data/species-data-registry.ts"),
    import("../src/enums/ability-attr.ts"),
    import("../src/enums/ability-id.ts"),
    import("../src/enums/dex-attr.ts"),
    import("../src/enums/move-id.ts"),
    import("../src/enums/species-id.ts"),
    import("../src/globals/global-species-data-registry.ts"),
    import("../src/sprites/variant.ts"),
  ]);

  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

  // Load both standard and experimental variant masterlists so hasVariants() matches the game.
  clearVariantData();
  const baseVariants = readJson(path.join(repoRoot, "assets/images/pokemon/variant/_masterlist.json"));
  for (const k of Object.keys(baseVariants)) {
    variantData[k] = baseVariants[k];
  }
  const expVariantPath = path.join(repoRoot, "assets/images/pokemon/variant/_exp_masterlist.json");
  if (fs.existsSync(expVariantPath)) {
    const expVariants = readJson(expVariantPath);
    for (const k of Object.keys(expVariants)) {
      if (variantData[k] && typeof variantData[k] === "object" && typeof expVariants[k] === "object") {
        variantData[k] = { ...variantData[k], ...expVariants[k] };
      } else {
        variantData[k] = expVariants[k];
      }
    }
  }

  initSpeciesDataRegistry();
  const { speciesDataRegistry } = registryMod;

  const zhPokemon = readJson(path.join(repoRoot, "locales/zh-Hans/pokemon.json"));
  const enPokemon = readJson(path.join(repoRoot, "locales/en/pokemon.json"));
  const zhAbility = readJson(path.join(repoRoot, "locales/zh-Hans/ability.json"));
  const enAbility = readJson(path.join(repoRoot, "locales/en/ability.json"));
  const zhMove = readJson(path.join(repoRoot, "locales/zh-Hans/move.json"));
  const enMove = readJson(path.join(repoRoot, "locales/en/move.json"));

  const lookupAbility = (id: number): { zh: string; en: string } => {
    const enumKey = AbilityId[id];
    if (!enumKey || id === AbilityId.NONE) {
      return { zh: "", en: "" };
    }
    const camel = enumKeyToCamel(enumKey);
    const zh = zhAbility[camel]?.name ?? enAbility[camel]?.name ?? enumKey;
    const en = enAbility[camel]?.name ?? enumKey;
    return { zh, en };
  };

  const lookupMove = (id: number): { zh: string; en: string } => {
    const enumKey = MoveId[id];
    if (!enumKey || id === MoveId.NONE) {
      return { zh: "", en: "" };
    }
    const camel = enumKeyToCamel(enumKey);
    const zh = zhMove[camel]?.name ?? enMove[camel]?.name ?? enumKey;
    const en = enMove[camel]?.name ?? enumKey;
    return { zh, en };
  };

  const starterSet = new Set<number>(speciesDataRegistry.getAllStarters());

  const speciesList = speciesDataRegistry
    .getAllSpecies()
    .map(species => {
      const sid = species.speciesId;
      const enumKey = SpeciesId[sid] ?? String(sid);
      const camel = enumKeyToCamel(enumKey);
      const zhName = zhPokemon[camel] ?? enPokemon[camel] ?? enumKey;
      const enName = enPokemon[camel] ?? enumKey;

      const fullAttr = species.getFullUnlocksData();
      const genderMask =
        species.malePercent === null
          ? 0n
          : (species.malePercent > 0 ? DexAttr.MALE : 0n) | (species.malePercent < 100 ? DexAttr.FEMALE : 0n);
      const defaultGenderBit =
        species.malePercent === null ? 0n : species.malePercent > 0 ? DexAttr.MALE : DexAttr.FEMALE;
      const formsMask =
        species.forms.length > 1
          ? species.forms
              .map((f, idx) => (f.isUnobtainable ? 0n : 128n * 2n ** BigInt(idx)))
              .reduce((a, b) => a + b, 0n)
          : DexAttr.DEFAULT_FORM;

      const isStarter = starterSet.has(sid);
      const abilities: { bit: number; zh: string; en: string }[] = [];
      let passive = { zh: "", en: "" };
      let eggMoves: { bit: number; zh: string; en: string }[] = [];
      let starterCost = 0;

      if (isStarter) {
        starterCost = speciesDataRegistry.getStarterCost(sid);
        const hasAb1 = species.ability1 !== AbilityId.NONE || species.forms.some(f => f.ability1 !== AbilityId.NONE);
        const hasAb2 =
          (species.ability2 !== AbilityId.NONE && species.ability2 !== species.ability1)
          || species.forms.some(f => f.ability2 !== AbilityId.NONE && f.ability2 !== f.ability1);
        const hasHidden =
          species.abilityHidden !== AbilityId.NONE || species.forms.some(f => f.abilityHidden !== AbilityId.NONE);

        if (hasAb1) {
          const ab1Id = species.ability1 === AbilityId.NONE ? (species.forms[0]?.ability1 ?? 0) : species.ability1;
          abilities.push({ bit: AbilityAttr.ABILITY_1, ...lookupAbility(ab1Id) });
        }
        if (hasAb2) {
          const ab2Id =
            species.ability2 !== AbilityId.NONE && species.ability2 !== species.ability1
              ? species.ability2
              : (species.forms.find(f => f.ability2 !== AbilityId.NONE && f.ability2 !== f.ability1)?.ability2 ?? 0);
          abilities.push({ bit: AbilityAttr.ABILITY_2, ...lookupAbility(ab2Id) });
        }
        if (hasHidden) {
          const haId =
            species.abilityHidden === AbilityId.NONE
              ? (species.forms.find(f => f.abilityHidden !== AbilityId.NONE)?.abilityHidden ?? 0)
              : species.abilityHidden;
          abilities.push({ bit: AbilityAttr.ABILITY_HIDDEN, ...lookupAbility(haId) });
        }

        const passiveId = speciesDataRegistry.getPassive(sid, 0);
        passive = lookupAbility(passiveId);

        const moves = speciesEggMoves[sid];
        if (Array.isArray(moves)) {
          eggMoves = moves
            .map((moveId, idx) => (moveId && moveId !== MoveId.NONE ? { bit: 1 << idx, ...lookupMove(moveId) } : null))
            .filter((x): x is { bit: number; zh: string; en: string } => x !== null);
        }
      }

      return {
        id: sid,
        zh: zhName,
        en: enName,
        isStarter,
        starterCost,
        fullAttr: fullAttr.toString(),
        genderMask: genderMask.toString(),
        defaultGenderBit: defaultGenderBit.toString(),
        formsMask: formsMask.toString(),
        hasVariants: species.hasVariants(),
        obtainableForms: species.forms.length > 1 ? species.forms.filter(f => !f.isUnobtainable).length : 1,
        abilities,
        passive,
        eggMoves,
      };
    })
    .sort((a, b) => a.id - b.id);

  const outPath = path.join(repoRoot, "selfhost/backend/species_catalog.json");
  fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), species: speciesList }), "utf-8");
  console.log(
    JSON.stringify({
      ok: true,
      totalSpecies: speciesList.length,
      starters: speciesList.filter(s => s.isStarter).length,
      bytes: fs.statSync(outPath).size,
      sample384: speciesList.find(s => s.id === 384),
    }),
  );
}

await main();
