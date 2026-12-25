import { TerrainType } from "#data/terrain";
import { SpeciesId } from "#enums/species-id";
import { TrainerType } from "#enums/trainer-type";
import { WeatherType } from "#enums/weather-type";

export const storyRoutes = [
  {
    key: "mirror",
    hero: "dawn",
    mentor: TrainerType.MISTY,
    team: [SpeciesId.PIPLUP, SpeciesId.BUNEARY, SpeciesId.PACHIRISU, SpeciesId.MAMOSWINE],
    boss: SpeciesId.GIRATINA,
    bonus: "types",
  },
  {
    key: "portal",
    hero: "serena",
    mentor: TrainerType.KORRINA,
    team: [SpeciesId.FENNEKIN, SpeciesId.PANCHAM, SpeciesId.EEVEE, SpeciesId.SYLVEON],
    boss: SpeciesId.HOOPA,
    bonus: "mega",
  },
  {
    key: "eclipse",
    hero: "lillie",
    mentor: TrainerType.ROXANNE,
    team: [SpeciesId.ALOLA_VULPIX, SpeciesId.CLEFAIRY, SpeciesId.COMFEY, SpeciesId.TOGEDEMARU],
    boss: SpeciesId.NECROZMA,
    bonus: "forms",
  },
  {
    key: "fossil",
    hero: "iris",
    mentor: TrainerType.MAYLENE,
    team: [SpeciesId.AXEW, SpeciesId.DRILBUR, SpeciesId.EMOLGA, SpeciesId.DRAGONITE],
    boss: SpeciesId.KYUREM,
    bonus: "fusion",
  },
  {
    key: "memory",
    hero: "chloe",
    mentor: TrainerType.WHITNEY,
    team: [SpeciesId.EEVEE, SpeciesId.YAMPER, SpeciesId.GALAR_PONYTA, SpeciesId.LEAFEON],
    boss: SpeciesId.MEWTWO,
    bonus: "mega",
  },
  {
    key: "crystal",
    hero: "liko",
    mentor: TrainerType.IONO,
    team: [SpeciesId.SPRIGATITO, SpeciesId.HATENNA, SpeciesId.PAWMI, SpeciesId.WATTREL],
    boss: SpeciesId.TERAPAGOS,
    bonus: "tera",
  },
  {
    key: "sky",
    hero: "may",
    mentor: TrainerType.NESSA,
    team: [SpeciesId.TORCHIC, SpeciesId.BEAUTIFLY, SpeciesId.SKITTY, SpeciesId.MUNCHLAX],
    boss: SpeciesId.RAYQUAZA,
    bonus: "mega",
  },
  {
    key: "storm",
    hero: "rosa",
    mentor: TrainerType.ELESA,
    team: [SpeciesId.SNIVY, SpeciesId.MINCCINO, SpeciesId.PIDOVE, SpeciesId.AUDINO],
    boss: SpeciesId.LUGIA,
    bonus: "weather",
  },
  {
    key: "blade",
    hero: "hilda",
    mentor: TrainerType.SABRINA,
    team: [SpeciesId.TEPIG, SpeciesId.LILLIPUP, SpeciesId.BLITZLE, SpeciesId.TYNAMO],
    boss: SpeciesId.ZACIAN,
    bonus: "types",
  },
  {
    key: "cycle",
    hero: "gloria",
    mentor: TrainerType.ERIKA,
    team: [SpeciesId.SCORBUNNY, SpeciesId.WOOLOO, SpeciesId.ROOKIDEE, SpeciesId.TOXEL],
    boss: SpeciesId.ETERNATUS,
    bonus: "dynamax",
  },
] as const;

export type StoryRoute = (typeof storyRoutes)[number];

export function isTwoStageStoryBoss(speciesId: SpeciesId): boolean {
  return speciesId === SpeciesId.ETERNATUS || speciesId === SpeciesId.HOOPA;
}

export const storyRouteFieldEffects = {
  mirror: { weather: WeatherType.FOG, terrain: TerrainType.PSYCHIC },
  portal: { weather: WeatherType.SANDSTORM, terrain: TerrainType.PSYCHIC },
  eclipse: { weather: WeatherType.SUNNY, terrain: TerrainType.PSYCHIC },
  fossil: { weather: WeatherType.SNOW, terrain: TerrainType.MISTY },
  memory: { weather: WeatherType.FOG, terrain: TerrainType.ELECTRIC },
  crystal: { terrain: TerrainType.MISTY },
  sky: { weather: WeatherType.STRONG_WINDS, terrain: TerrainType.GRASSY },
  storm: { weather: WeatherType.RAIN, terrain: TerrainType.MISTY },
  blade: { weather: WeatherType.SUNNY, terrain: TerrainType.GRASSY },
  cycle: {},
} satisfies Record<StoryRoute["key"], { weather?: WeatherType; terrain?: TerrainType }>;
