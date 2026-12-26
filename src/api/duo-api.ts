import { ApiBase } from "#api/api-base";
import type { PlayerGender } from "#enums/player-gender";

export interface DuoPlayer {
  username: string;
  /** Snapshotted when the duel team was locked. Older rooms may omit it. */
  gender?: PlayerGender;
  starter: number | null;
  submitted: boolean;
  ready?: boolean;
}

export interface Fighter {
  species: number;
  name: string;
  hp: number;
  maxHp: number;
  power: number;
}

export interface Ally extends Fighter {
  starter: number;
  skill: string;
  skillHint: string;
  cooldown: number;
}

export interface DuoBattle {
  phase: "battle" | "reward" | "won" | "lost";
  wave: number;
  waveName: string;
  turn: number;
  allies: Ally[];
  enemies: (Fighter & { target: number })[];
  log: string[];
  upgrades: { id: string; name: string; description: string }[];
}

export interface DuelItem {
  id: string;
  kind: "held" | "mega" | "gigantamax";
  name: string;
  description: string;
  sprite?: string;
  formName?: string;
}

export interface DuelFighter extends Fighter {
  item: DuelItem;
  consumed?: boolean;
  sprite?: string;
  backSprite?: string;
  element: string;
  skill: string;
  skillHint: string;
  skillDamage: number;
  attackDamage: number;
  cooldown: number;
}

export interface DuelBattle {
  engine?: "classic";
  phase: "battle" | "won" | "draw";
  winner: 0 | 1 | null;
  active: [number, number];
  teams: [DuelFighter[], DuelFighter[]];
  turn: number;
  pressure: number;
  log: string[];
}

export interface NativeAction {
  move: "fight" | "switch" | "auto" | "finish";
  index: number;
  state: string;
}

export interface NativeBattle {
  engine: "native";
  phase: "battle" | "won" | "draw";
  winner: 0 | 1 | null;
  seed: string;
  turn: number;
  rosters: { species: number; item: DuelItem; moves: number[] }[][];
  history: [NativeAction, NativeAction][];
  desync?: boolean;
}

interface RoomInfo {
  code: string;
  seat: 0 | 1;
  players: [DuoPlayer, DuoPlayer | null];
  round: number;
}

export type DuelRoom = RoomInfo & {
  mode: "duel";
  public: boolean;
  draft: { team: number[]; offers: DuelItem[][] } | null;
  battle: DuelBattle | NativeBattle | null;
};
export interface PublicLobby {
  code: string;
  host: string;
}
export type DuoRoom = DuelRoom | (RoomInfo & { mode: "coop"; battle: DuoBattle | null });

export interface TeamPreset {
  slot: number;
  name: string;
  team: number[];
  forms?: number[];
  moves?: number[][];
}

export type TeamRequest =
  { type: "teams" } | ({ type: "save-team" } & TeamPreset) | { type: "delete-team"; slot: number };

export type DuelAction = { move: "attack" | "skill" | "guard" } | { move: "switch"; index: number };

export type DuoAction =
  { move: "attack" | "skill"; target: number } | { move: "guard" | "aid" | "cheer" } | { upgrade: string };

export type DuoRequest =
  | { type: "state" }
  | { type: "create"; mode?: "duel" | "coop"; public?: boolean }
  | { type: "join" | "leave"; code: string }
  | { type: "ready"; code: string; starter: number }
  | { type: "ready"; code: string; team: number[]; forms?: number[]; moves?: number[][]; gender?: PlayerGender }
  | { type: "equip"; code: string; items: string[] }
  | { type: "action"; code: string; round: number; action: DuoAction | DuelAction | NativeAction };

class DuoApi extends ApiBase {
  async send(request: DuoRequest, signal: AbortSignal): Promise<DuoRoom | null>;
  async send(request: TeamRequest, signal: AbortSignal): Promise<{ teams: TeamPreset[] }>;
  async send(request: { type: "lobbies" }, signal: AbortSignal): Promise<{ lobbies: PublicLobby[] }>;
  async send({ type, ...body }: DuoRequest | TeamRequest | { type: "lobbies" }, signal: AbortSignal) {
    const response = await this.doFetch(`/coop/${type}`, { method: "POST", signal, body: JSON.stringify(body) });
    if (response.status === 401) {
      throw new Error("login_required");
    }
    const result = await response.json();
    if (!response.ok || !Object.hasOwn(result, "room")) {
      throw new Error(result.error ?? "unavailable");
    }
    return result.room;
  }
}

export const duoApi = new DuoApi(import.meta.env.VITE_SERVER_URL ?? "http://localhost:8001");
