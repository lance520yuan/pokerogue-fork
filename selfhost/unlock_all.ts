#!/usr/bin/env -S pnpm exec vite-node
/**
 * Unlock all Pokémon species, forms, shinies (T1/T2/T3), genders, natures, 6x31 IVs,
 * abilities, passive abilities, egg moves, max cost reduction, max candies, and game modes
 * in a PokéRogue SystemSaveData JSON file using the repo's exact SpeciesDataRegistry.
 *
 * Usage:
 *   pnpm exec vite-node selfhost/unlock_all.ts <input.json> <output.json>
 */

import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

// Provide a minimal browser global + 2D canvas stub before importing modules that transitively reference Phaser.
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

const MAX_INT_ATTR_VALUE = 0x80000000n;

function serializeAttr(val: bigint): number | string {
  return val <= MAX_INT_ATTR_VALUE ? Number(val) : val.toString();
}

async function main(): Promise<void> {
  const [, , inPath, outPath] = process.argv;
  if (!inPath || !outPath) {
    console.error("Usage: unlock_all.ts <input.json> <output.json>");
    process.exit(2);
  }

  const [
    { VALUE_REDUCTION_MAX },
    { speciesEggMoves },
    { MAX_STARTER_CANDY_COUNT },
    { initSpeciesDataRegistry },
    { AbilityAttr },
    { AbilityId },
    { MoveId },
    { Nature },
    { Passive },
    { Unlockables },
    registryMod,
    { clearVariantData, variantData },
  ] = await Promise.all([
    import("../src/constants.ts"),
    import("../src/data/balance/moves/egg-moves.ts"),
    import("../src/constants/game-constants.ts"),
    import("../src/data/species-data-registry.ts"),
    import("../src/enums/ability-attr.ts"),
    import("../src/enums/ability-id.ts"),
    import("../src/enums/move-id.ts"),
    import("../src/enums/nature.ts"),
    import("../src/enums/passive.ts"),
    import("../src/enums/unlockables.ts"),
    import("../src/globals/global-species-data-registry.ts"),
    import("../src/sprites/variant.ts"),
  ]);

  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

  // Load both standard and experimental variant masterlists so hasVariants() matches the game.
  clearVariantData();
  const basePath = path.join(repoRoot, "assets/images/pokemon/variant/_masterlist.json");
  const expPath = path.join(repoRoot, "assets/images/pokemon/variant/_exp_masterlist.json");
  const baseData = JSON.parse(fs.readFileSync(basePath, "utf-8"));
  for (const k of Object.keys(baseData)) {
    variantData[k] = baseData[k];
  }
  if (fs.existsSync(expPath)) {
    const expData = JSON.parse(fs.readFileSync(expPath, "utf-8"));
    for (const k of Object.keys(expData)) {
      if (variantData[k] && typeof variantData[k] === "object" && typeof expData[k] === "object") {
        variantData[k] = { ...variantData[k], ...expData[k] };
      } else {
        variantData[k] = expData[k];
      }
    }
  }

  initSpeciesDataRegistry();
  const { speciesDataRegistry } = registryMod;

  const save = JSON.parse(fs.readFileSync(inPath, "utf-8"));
  if (!save || typeof save !== "object" || !save.dexData || !save.starterData) {
    throw new Error("Input JSON does not look like a valid SystemSaveData object");
  }

  let natureMask = 0;
  for (const val of Object.values(Nature)) {
    if (typeof val === "number") {
      natureMask |= 1 << (val + 1);
    }
  }

  let dexUnlocked = 0;
  let starterUnlocked = 0;

  // 1. Unlock every species in dexData (all obtainable forms, genders, shinies T1-T3, all 25 natures, 6x31 IVs)
  for (const species of speciesDataRegistry.getAllSpecies()) {
    const key = String(species.speciesId);
    const fullAttr = species.getFullUnlocksData();
    const existing = save.dexData[key] ?? {
      seenAttr: 0,
      caughtAttr: 0,
      natureAttr: 0,
      seenCount: 0,
      caughtCount: 0,
      hatchedCount: 0,
      ivs: [0, 0, 0, 0, 0, 0],
      ribbons: "0",
    };

    save.dexData[key] = {
      ...existing,
      seenAttr: serializeAttr(fullAttr),
      caughtAttr: serializeAttr(fullAttr),
      natureAttr: natureMask,
      seenCount: Math.max(Number(existing.seenCount) || 0, 1),
      caughtCount: Math.max(Number(existing.caughtCount) || 0, 1),
      hatchedCount: Math.max(Number(existing.hatchedCount) || 0, 1),
      ivs: [31, 31, 31, 31, 31, 31],
      ribbons: existing.ribbons ?? "0",
    };
    dexUnlocked++;
  }

  // 2. Unlock every starter's abilities (1/2/Hidden), passive (unlocked + enabled), all 4 egg moves, max cost reduction, max candies
  for (const speciesId of speciesDataRegistry.getAllStarters()) {
    const key = String(speciesId);
    const species = speciesDataRegistry.getSpecies(speciesId);
    const existing = save.starterData[key] ?? {
      moveset: null,
      eggMoves: 0,
      candyCount: 0,
      friendship: 0,
      abilityAttr: 0,
      passiveAttr: 0,
      valueReduction: 0,
      classicWinCount: 0,
      pity: [0, 0],
    };

    let abilityAttr = 0;
    const hasAb1 = species.ability1 !== AbilityId.NONE || species.forms.some(f => f.ability1 !== AbilityId.NONE);
    const hasAb2 =
      (species.ability2 !== AbilityId.NONE && species.ability2 !== species.ability1)
      || species.forms.some(f => f.ability2 !== AbilityId.NONE && f.ability2 !== f.ability1);
    const hasHidden =
      species.abilityHidden !== AbilityId.NONE || species.forms.some(f => f.abilityHidden !== AbilityId.NONE);

    if (hasAb1) {
      abilityAttr |= AbilityAttr.ABILITY_1;
    }
    if (hasAb2) {
      abilityAttr |= AbilityAttr.ABILITY_2;
    }
    if (hasHidden) {
      abilityAttr |= AbilityAttr.ABILITY_HIDDEN;
    }
    if (abilityAttr === 0) {
      abilityAttr = AbilityAttr.ABILITY_1;
    }

    const moves = speciesEggMoves[speciesId];
    let eggMovesMask = 0;
    if (Array.isArray(moves)) {
      for (let i = 0; i < moves.length; i++) {
        if (moves[i] && moves[i] !== MoveId.NONE) {
          eggMovesMask |= 1 << i;
        }
      }
    } else {
      eggMovesMask = 0b1111;
    }

    save.starterData[key] = {
      ...existing,
      eggMoves: eggMovesMask,
      candyCount: Math.max(Number(existing.candyCount) || 0, MAX_STARTER_CANDY_COUNT),
      friendship: Math.max(Number(existing.friendship) || 0, 255),
      abilityAttr,
      passiveAttr: Passive.UNLOCKED | Passive.ENABLED,
      valueReduction: VALUE_REDUCTION_MAX,
    };
    starterUnlocked++;
  }

  // 3. Unlock all game modes / special unlocks (Endless, Mini Black Hole, Spliced Endless, Eviolite)
  save.unlocks = {
    ...(save.unlocks ?? {}),
    [Unlockables.ENDLESS_MODE]: true,
    [Unlockables.MINI_BLACK_HOLE]: true,
    [Unlockables.SPLICED_ENDLESS_MODE]: true,
    [Unlockables.EVIOLITE]: true,
  };

  // 4. Advance timestamp strictly past existing save so browser localStorage cache refreshes cleanly
  const prevTs = Number(save.timestamp) || 0;
  save.timestamp = Math.max(Date.now(), prevTs + 60_000);

  // 5. Self-validate using the exact invariants from GameData.validateSystemData()
  for (const speciesId of speciesDataRegistry.getAllStarters()) {
    const key = String(speciesId);
    const starterEntry = save.starterData[key];
    const dexEntry = save.dexData[key];
    if (!starterEntry || !dexEntry) {
      throw new Error(`Validation failed: missing entry for starter ${key}`);
    }
    const caughtAttr = BigInt(dexEntry.caughtAttr);
    if (caughtAttr <= 0n || dexEntry.caughtCount <= 0) {
      throw new Error(`Validation failed: starter ${key} has empty dex data`);
    }
    if (dexEntry.natureAttr !== natureMask) {
      throw new Error(`Validation failed: starter ${key} natureAttr mismatch`);
    }
  }

  fs.writeFileSync(outPath, JSON.stringify(save), "utf-8");
  console.log(
    JSON.stringify({
      ok: true,
      dexUnlocked,
      starterUnlocked,
      natureMask,
      unlocks: save.unlocks,
      timestamp: save.timestamp,
      bytes: fs.statSync(outPath).size,
    }),
  );
}

await main();
