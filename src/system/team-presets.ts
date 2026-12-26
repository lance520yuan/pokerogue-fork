import { duoApi, type TeamPreset, type TeamRequest } from "#api/duo-api";
import { loggedInUser } from "#app/account";
import { bypassLogin } from "#constants/app-constants";

export const TEAM_SLOTS = 7;

export function cloudTeams(): boolean {
  return !bypassLogin && !!loggedInUser?.supportsDuel;
}

function key(): string {
  const owner = bypassLogin ? "guest" : `user/${loggedInUser?.username}`;
  return `team-presets-v1/${owner}`;
}

function validIds(ids: number[], max: number): boolean {
  return (
    Array.isArray(ids)
    && ids.length <= max
    && ids.every(id => Number.isInteger(id) && id > 0)
    && new Set(ids).size === ids.length
  );
}

function validPreset(preset: TeamPreset): boolean {
  return (
    Number.isInteger(preset?.slot)
    && preset.slot >= 0
    && preset.slot <= TEAM_SLOTS
    && typeof preset.name === "string"
    && validIds(preset.team, 6)
    && preset.team.length > 0
    && (preset.forms === undefined || (validIds(preset.forms, 6) && preset.forms.length === preset.team.length))
    && (preset.moves === undefined
      || (Array.isArray(preset.moves)
        && preset.moves.length === preset.team.length
        && preset.moves.every(ids => validIds(ids, 4))))
  );
}

export function cachedTeams(): TeamPreset[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key()) ?? "[]");
    return Array.isArray(stored) ? stored.filter(validPreset) : [];
  } catch {
    return [];
  }
}

function cache(teams: TeamPreset[]): void {
  try {
    localStorage.setItem(key(), JSON.stringify(teams));
  } catch {
    if (!cloudTeams()) {
      throw new Error("storage_full");
    }
  }
}

/** Store starter IDs for solo play alongside optional duel evolutions and movesets. */
export async function teamRequest(request: TeamRequest): Promise<TeamPreset[]> {
  if (request.type === "save-team" && !validPreset(request)) {
    throw new Error("invalid_team");
  }
  if (cloudTeams()) {
    const owner = key();
    const { teams } = await duoApi.send(request, AbortSignal.timeout(10000));
    if (owner !== key()) {
      throw new Error("login_required");
    }
    cache(teams);
    return teams;
  }
  const presets = cachedTeams();
  if (request.type === "teams") {
    return presets;
  }
  const next = presets.filter(preset => preset.slot !== request.slot);
  if (request.type === "save-team") {
    const { type: _type, ...preset } = request;
    next.push(preset);
  }
  next.sort((a, b) => a.slot - b.slot);
  cache(next);
  return next;
}

export function rememberTeam(ids: number[]): void {
  const preset = { slot: 0, name: "上次出战", team: [...ids] };
  if (!validPreset(preset)) {
    return;
  }
  const owner = key();
  teamRequest({ type: "save-team", ...preset }).catch(() => {
    if (cloudTeams() && owner === key()) {
      cache([preset, ...cachedTeams().filter(team => team.slot !== 0)]);
    }
  });
}
