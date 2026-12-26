import { ApiBase } from "#api/api-base";

export interface DuoPlayer {
  username: string;
  starter: number | null;
  submitted: boolean;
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

export interface DuoRoom {
  code: string;
  seat: 0 | 1;
  players: [DuoPlayer, DuoPlayer | null];
  round: number;
  battle: DuoBattle | null;
}

export type DuoAction =
  { move: "attack" | "skill"; target: number } | { move: "guard" | "aid" | "cheer" } | { upgrade: string };

export type DuoRequest =
  | { type: "state" | "create" }
  | { type: "join" | "leave"; code: string }
  | { type: "ready"; code: string; starter: number }
  | { type: "action"; code: string; round: number; action: DuoAction };

class DuoApi extends ApiBase {
  async send({ type, ...body }: DuoRequest, signal: AbortSignal): Promise<DuoRoom | null> {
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
