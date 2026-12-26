import { ApiBase } from "#api/api-base";
import { bypassLogin } from "#constants/app-constants";
import { VoucherType } from "#enums/voucher-type";

export interface VoucherGrant {
  day?: number;
  voucherType: VoucherType;
  count: number;
  pulls: number;
}

export interface RewardsStatusResponse {
  today: string;
  timezone: string;
  nextResetEpoch: number;
  checkin: {
    claimedToday: boolean;
    streak: number;
    nextDay: number;
    totalCheckins: number;
    schedule: VoucherGrant[];
  };
  tap: {
    claimsToday: number;
    dailyLimit: number;
    tapsPerClaim: number;
    totalClaims: number;
    nextReward: VoucherGrant | null;
  };
}

export interface ClaimCheckinResponse {
  ok: boolean;
  day?: number;
  granted?: VoucherGrant;
  error?: string;
  status: RewardsStatusResponse;
}

export interface ClaimTapResponse {
  ok: boolean;
  claimNumber?: number;
  granted?: VoucherGrant;
  error?: string;
  status: RewardsStatusResponse;
}

const OFFLINE_STORAGE_KEY = "pokerogue_local_voucher_rewards_v1";
const TAP_DAILY_LIMIT = 5;
const TAPS_PER_CLAIM = 10;

const CHECKIN_SCHEDULE: VoucherGrant[] = [
  { day: 1, voucherType: VoucherType.REGULAR, count: 2, pulls: 2 },
  { day: 2, voucherType: VoucherType.REGULAR, count: 3, pulls: 3 },
  { day: 3, voucherType: VoucherType.PLUS, count: 1, pulls: 5 },
  { day: 4, voucherType: VoucherType.REGULAR, count: 4, pulls: 4 },
  { day: 5, voucherType: VoucherType.PLUS, count: 2, pulls: 10 },
  { day: 6, voucherType: VoucherType.PREMIUM, count: 1, pulls: 10 },
  { day: 7, voucherType: VoucherType.GOLDEN, count: 1, pulls: 25 },
];

interface OfflineRewardState {
  lastCheckinDate: string;
  checkinStreak: number;
  totalCheckins: number;
  tapDate: string;
  tapClaimsToday: number;
  totalTapClaims: number;
}

function getLocalDayInfo(): { today: string; yesterday: string; nextResetEpoch: number } {
  const now = new Date();
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
  return {
    today: fmt(now),
    yesterday: fmt(y),
    nextResetEpoch: Math.floor(nextMidnight.getTime() / 1000),
  };
}

function loadOfflineState(): OfflineRewardState {
  try {
    const raw = localStorage.getItem(OFFLINE_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as OfflineRewardState;
    }
  } catch {
    // Ignore corrupt local state and fall back to defaults.
  }
  return {
    lastCheckinDate: "",
    checkinStreak: 0,
    totalCheckins: 0,
    tapDate: "",
    tapClaimsToday: 0,
    totalTapClaims: 0,
  };
}

function buildOfflineStatus(state: OfflineRewardState): RewardsStatusResponse {
  const { today, yesterday, nextResetEpoch } = getLocalDayInfo();
  const claimedToday = state.lastCheckinDate === today;
  let streak = 0;
  let nextDay = 1;
  if (claimedToday) {
    streak = Math.max(1, Math.min(state.checkinStreak, CHECKIN_SCHEDULE.length));
    nextDay = (streak % CHECKIN_SCHEDULE.length) + 1;
  } else if (state.lastCheckinDate === yesterday && state.checkinStreak >= 1 && state.checkinStreak < 7) {
    streak = state.checkinStreak;
    nextDay = streak + 1;
  }
  const claimsToday = state.tapDate === today ? state.tapClaimsToday : 0;
  const nextReward =
    claimsToday < TAP_DAILY_LIMIT
      ? claimsToday + 1 >= TAP_DAILY_LIMIT
        ? { voucherType: VoucherType.PLUS, count: 1, pulls: 5 }
        : { voucherType: VoucherType.REGULAR, count: 1, pulls: 1 }
      : null;
  return {
    today,
    timezone: "Local",
    nextResetEpoch,
    checkin: {
      claimedToday,
      streak,
      nextDay,
      totalCheckins: state.totalCheckins,
      schedule: CHECKIN_SCHEDULE,
    },
    tap: {
      claimsToday,
      dailyLimit: TAP_DAILY_LIMIT,
      tapsPerClaim: TAPS_PER_CLAIM,
      totalClaims: state.totalTapClaims,
      nextReward,
    },
  };
}

export class PokerogueRewardsApi extends ApiBase {
  public async getStatus(): Promise<RewardsStatusResponse | null> {
    if (bypassLogin) {
      return buildOfflineStatus(loadOfflineState());
    }
    try {
      const response = await this.doGet("/rewards/status");
      if (!response.ok) {
        return null;
      }
      return (await response.json()) as RewardsStatusResponse;
    } catch (err) {
      console.warn("Could not fetch voucher rewards status!", err);
      return null;
    }
  }

  public async claimCheckin(): Promise<ClaimCheckinResponse | null> {
    if (bypassLogin) {
      const state = loadOfflineState();
      const { today, yesterday } = getLocalDayInfo();
      if (state.lastCheckinDate === today) {
        return { ok: false, error: "already checked in today", status: buildOfflineStatus(state) };
      }
      const day =
        state.lastCheckinDate === yesterday && state.checkinStreak >= 1 && state.checkinStreak < 7
          ? state.checkinStreak + 1
          : 1;
      const granted = CHECKIN_SCHEDULE[day - 1];
      state.lastCheckinDate = today;
      state.checkinStreak = day;
      state.totalCheckins += 1;
      localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(state));
      return { ok: true, day, granted, status: buildOfflineStatus(state) };
    }
    try {
      const response = await this.doPost("/rewards/checkin", {});
      return (await response.json()) as ClaimCheckinResponse;
    } catch (err) {
      console.warn("Could not claim daily check-in!", err);
      return null;
    }
  }

  public async claimTap(): Promise<ClaimTapResponse | null> {
    if (bypassLogin) {
      const state = loadOfflineState();
      const { today } = getLocalDayInfo();
      const claimsToday = state.tapDate === today ? state.tapClaimsToday : 0;
      if (claimsToday >= TAP_DAILY_LIMIT) {
        return { ok: false, error: "daily tap limit reached", status: buildOfflineStatus(state) };
      }
      const nextClaim = claimsToday + 1;
      const granted: VoucherGrant =
        nextClaim >= TAP_DAILY_LIMIT
          ? { voucherType: VoucherType.PLUS, count: 1, pulls: 5 }
          : { voucherType: VoucherType.REGULAR, count: 1, pulls: 1 };
      state.tapDate = today;
      state.tapClaimsToday = nextClaim;
      state.totalTapClaims += 1;
      localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(state));
      return { ok: true, claimNumber: nextClaim, granted, status: buildOfflineStatus(state) };
    }
    try {
      const response = await this.doPost("/rewards/tap", {});
      return (await response.json()) as ClaimTapResponse;
    } catch (err) {
      console.warn("Could not claim tap voucher!", err);
      return null;
    }
  }
}

export const rewardsApi = new PokerogueRewardsApi(import.meta.env.VITE_SERVER_URL ?? "http://localhost:8001");
