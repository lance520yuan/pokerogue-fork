import { TerrainType } from "#data/terrain";
import { SpeciesId } from "#enums/species-id";
import { TrainerType } from "#enums/trainer-type";
import { WeatherType } from "#enums/weather-type";

export const storyRoutes = [
  {
    key: "mirror",
    hero: "dawn",
    mentor: TrainerType.MISTY,
    team: [SpeciesId.PIPLUP, SpeciesId.BUNEARY, SpeciesId.PACHIRISU, SpeciesId.SWINUB],
    midTeam: [SpeciesId.PIPLUP, SpeciesId.BUNEARY, SpeciesId.PACHIRISU, SpeciesId.PILOSWINE],
    finalTeam: [SpeciesId.PIPLUP, SpeciesId.BUNEARY, SpeciesId.PACHIRISU, SpeciesId.MAMOSWINE],
    boss: SpeciesId.GIRATINA,
    bonus: "types",
  },
  {
    key: "portal",
    hero: "serena",
    mentor: TrainerType.KORRINA,
    team: [SpeciesId.FENNEKIN, SpeciesId.PANCHAM, SpeciesId.EEVEE, SpeciesId.COTTONEE],
    midTeam: [SpeciesId.BRAIXEN, SpeciesId.PANCHAM, SpeciesId.SYLVEON, SpeciesId.COTTONEE],
    finalTeam: [SpeciesId.BRAIXEN, SpeciesId.PANCHAM, SpeciesId.SYLVEON, SpeciesId.WHIMSICOTT],
    boss: SpeciesId.HOOPA,
    bonus: "mega",
  },
  {
    key: "eclipse",
    hero: "lillie",
    mentor: TrainerType.ROXANNE,
    team: [SpeciesId.ALOLA_VULPIX, SpeciesId.CLEFFA, SpeciesId.CUTIEFLY, SpeciesId.COMFEY],
    midTeam: [SpeciesId.ALOLA_VULPIX, SpeciesId.CLEFAIRY, SpeciesId.RIBOMBEE, SpeciesId.COMFEY],
    finalTeam: [SpeciesId.ALOLA_VULPIX, SpeciesId.CLEFAIRY, SpeciesId.RIBOMBEE, SpeciesId.MAGEARNA],
    boss: SpeciesId.NECROZMA,
    bonus: "forms",
  },
  {
    key: "fossil",
    hero: "iris",
    mentor: TrainerType.MAYLENE,
    team: [SpeciesId.AXEW, SpeciesId.DRILBUR, SpeciesId.EMOLGA, SpeciesId.DRAGONITE],
    midTeam: [SpeciesId.FRAXURE, SpeciesId.EXCADRILL, SpeciesId.EMOLGA, SpeciesId.DRAGONITE],
    finalTeam: [SpeciesId.HAXORUS, SpeciesId.EXCADRILL, SpeciesId.EMOLGA, SpeciesId.DRAGONITE],
    boss: SpeciesId.KYUREM,
    bonus: "fusion",
  },
  {
    key: "memory",
    hero: "chloe",
    mentor: TrainerType.WHITNEY,
    team: [SpeciesId.EEVEE, SpeciesId.YAMPER, SpeciesId.GALAR_PONYTA, SpeciesId.SMEARGLE],
    midTeam: [SpeciesId.EEVEE, SpeciesId.YAMPER, SpeciesId.GALAR_PONYTA, SpeciesId.SMEARGLE],
    finalTeam: [SpeciesId.EEVEE, SpeciesId.YAMPER, SpeciesId.GALAR_PONYTA, SpeciesId.SMEARGLE],
    boss: SpeciesId.MEWTWO,
    bonus: "mega",
  },
  {
    key: "crystal",
    hero: "liko",
    mentor: TrainerType.IONO,
    team: [SpeciesId.SPRIGATITO, SpeciesId.HATENNA, SpeciesId.CHARCADET, SpeciesId.PAWMI],
    midTeam: [SpeciesId.FLORAGATO, SpeciesId.HATTREM, SpeciesId.CHARCADET, SpeciesId.PAWMI],
    finalTeam: [SpeciesId.MEOWSCARADA, SpeciesId.HATTERENE, SpeciesId.ARMAROUGE, SpeciesId.PAWMI],
    boss: SpeciesId.TERAPAGOS,
    bonus: "tera",
  },
  {
    key: "sky",
    hero: "may",
    mentor: TrainerType.NESSA,
    team: [SpeciesId.TORCHIC, SpeciesId.BEAUTIFLY, SpeciesId.SKITTY, SpeciesId.MUNCHLAX],
    midTeam: [SpeciesId.COMBUSKEN, SpeciesId.BEAUTIFLY, SpeciesId.SKITTY, SpeciesId.MUNCHLAX],
    finalTeam: [SpeciesId.BLAZIKEN, SpeciesId.BEAUTIFLY, SpeciesId.SKITTY, SpeciesId.MUNCHLAX],
    boss: SpeciesId.DARKRAI,
    bonus: "mega",
  },
  {
    key: "storm",
    hero: "rosa",
    mentor: TrainerType.ELESA,
    team: [SpeciesId.SNIVY, SpeciesId.OSHAWOTT, SpeciesId.DEERLING, SpeciesId.DELIBIRD],
    midTeam: [SpeciesId.SERVINE, SpeciesId.DEWOTT, SpeciesId.DEERLING, SpeciesId.DELIBIRD],
    finalTeam: [SpeciesId.SERPERIOR, SpeciesId.DEWOTT, SpeciesId.DEERLING, SpeciesId.DELIBIRD],
    boss: SpeciesId.ZYGARDE,
    bonus: "weather",
  },
  {
    key: "blade",
    hero: "hilda",
    mentor: TrainerType.SABRINA,
    team: [SpeciesId.TEPIG, SpeciesId.SANDILE, SpeciesId.BLITZLE, SpeciesId.VICTINI],
    midTeam: [SpeciesId.PIGNITE, SpeciesId.KROKOROK, SpeciesId.ZEBSTRIKA, SpeciesId.VICTINI],
    finalTeam: [SpeciesId.EMBOAR, SpeciesId.KROOKODILE, SpeciesId.ZEBSTRIKA, SpeciesId.VICTINI],
    boss: SpeciesId.YVELTAL,
    bonus: "types",
  },
  {
    key: "cycle",
    hero: "gloria",
    mentor: TrainerType.ERIKA,
    team: [SpeciesId.SCORBUNNY, SpeciesId.SOBBLE, SpeciesId.ROOKIDEE, SpeciesId.TOXEL],
    midTeam: [SpeciesId.RABOOT, SpeciesId.DRIZZILE, SpeciesId.CORVISQUIRE, SpeciesId.TOXEL],
    finalTeam: [SpeciesId.CINDERACE, SpeciesId.INTELEON, SpeciesId.CORVIKNIGHT, SpeciesId.TOXTRICITY],
    boss: SpeciesId.ETERNATUS,
    bonus: "dynamax",
  },
] as const;

export type StoryRoute = (typeof storyRoutes)[number];
export type StoryDecision = "protect" | "pursue";

export function getStoryDialogueKey(route: StoryRoute, waveIndex: number, decision?: StoryDecision): string {
  const phase = waveIndex === 5 ? "mentor" : `wave${waveIndex}`;
  if (decision && (waveIndex === 95 || waveIndex === 195)) {
    const outcome = decision === "protect" ? "Protect" : "Pursue";
    return `storyRoute:${phase}${outcome}.${route.key}`;
  }
  return `storyRoute:${phase}.${route.key}`;
}

export function getStoryRouteTeam(route: StoryRoute, waveIndex: number): readonly SpeciesId[] {
  if (waveIndex >= 135) {
    return route.finalTeam;
  }
  if (waveIndex >= 55) {
    return route.midTeam;
  }
  return route.team;
}

export function isTwoStageStoryBoss(speciesId: SpeciesId): boolean {
  return storyRoutes.some(route => route.boss === speciesId);
}

export function getStoryBossPhaseCount(speciesId: SpeciesId): number {
  return speciesId === SpeciesId.MEWTWO ? 3 : 2;
}

export function getStoryBossFormKey(speciesId: SpeciesId, phase: number): string | null {
  if (phase === 2) {
    return speciesId === SpeciesId.MEWTWO ? "mega-y" : null;
  }
  switch (speciesId) {
    case SpeciesId.GIRATINA:
      return "origin";
    case SpeciesId.HOOPA:
      return "unbound";
    case SpeciesId.NECROZMA:
      return "ultra";
    case SpeciesId.KYUREM:
      return "black";
    case SpeciesId.MEWTWO:
      return "mega-x";
    case SpeciesId.TERAPAGOS:
      return "terastal";
    case SpeciesId.DARKRAI:
      return "mega";
    case SpeciesId.ZYGARDE:
      return "complete";
    case SpeciesId.ETERNATUS:
      return "eternamax";
    default:
      return null;
  }
}

export const storyRouteFieldEffects = {
  mirror: { weather: WeatherType.FOG, terrain: TerrainType.PSYCHIC },
  portal: { weather: WeatherType.SANDSTORM, terrain: TerrainType.PSYCHIC },
  eclipse: { weather: WeatherType.SUNNY, terrain: TerrainType.PSYCHIC },
  fossil: { weather: WeatherType.SNOW, terrain: TerrainType.MISTY },
  memory: { weather: WeatherType.FOG, terrain: TerrainType.ELECTRIC },
  crystal: { terrain: TerrainType.MISTY },
  sky: { weather: WeatherType.FOG, terrain: TerrainType.PSYCHIC },
  storm: { weather: WeatherType.SANDSTORM, terrain: TerrainType.GRASSY },
  blade: { weather: WeatherType.FOG, terrain: TerrainType.PSYCHIC },
  cycle: {},
} satisfies Record<StoryRoute["key"], { weather?: WeatherType; terrain?: TerrainType }>;

export function getStoryBossTerrain(route: StoryRoute, decision?: StoryDecision): TerrainType | undefined {
  const effects = storyRouteFieldEffects[route.key];
  const terrain = "terrain" in effects ? effects.terrain : undefined;
  if (decision === "protect") {
    return TerrainType.MISTY;
  }
  if (decision === "pursue" && (terrain === TerrainType.MISTY || terrain === undefined)) {
    return TerrainType.PSYCHIC;
  }
  return terrain;
}
