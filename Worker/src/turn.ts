import type { Env } from "./config";
import type { RoomDurableObject } from "./roomDo";

export type TurnPauseReason = "bandwidth" | "mint_cap_daily" | "mint_cap_monthly" | "manual" | null;

export interface TurnQuotaState {
  monthKey: string; // YYYY-MM (UTC)
  dayKey: string; // YYYY-MM-DD (UTC)
  mintsMonth: number;
  mintsToday: number;
  usedBytes: number | null;
  turnPaused: boolean;
  pauseReason: TurnPauseReason;
  resetAt: string | null;
  checkedAt: string | null;
}

export const TURN_TTL_SECONDS = 14_400; // 4 hours so shutoffs take effect quickly

export function utcKeys(now = new Date()): { monthKey: string; dayKey: string; nextDayIso: string; nextMonthIso: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const monthKey = `${y}-${String(m + 1).padStart(2, "0")}`;
  const dayKey = `${monthKey}-${String(d).padStart(2, "0")}`;
  const nextDayIso = new Date(Date.UTC(y, m, d + 1, 0, 0, 0)).toISOString();
  const nextMonthIso = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0)).toISOString();
  return { monthKey, dayKey, nextDayIso, nextMonthIso };
}

export function turnLimits(env: Env): { limitBytes: number; dailyMintCap: number; monthlyMintCap: number } {
  const limitGb = Math.max(1, Number(env.TURN_LIMIT_GB ?? "800") || 800);
  const dailyMintCap = Math.max(1, Number(env.TURN_DAILY_MINT_CAP ?? "100") || 100);
  const monthlyMintCap = Math.max(1, Number(env.TURN_MONTHLY_MINT_CAP ?? "1500") || 1500);
  return {
    limitBytes: Math.floor(limitGb * 1024 * 1024 * 1024),
    dailyMintCap,
    monthlyMintCap,
  };
}

export function formatResetMessage(reason: TurnPauseReason, resetAt: string | null): string | null {
  if (!reason) return null;
  const dateLabel = resetAt
    ? new Date(resetAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : "later";
  if (reason === "manual") return "TURN relay is temporarily paused by the administrator.";
  if (reason === "mint_cap_daily") return `Daily TURN relay limit reached. Please try again on ${dateLabel} (UTC).`;
  return `TURN relay monthly limit reached. Please try again on ${dateLabel} (UTC).`;
}

export function turnStatusStub(env: Env): DurableObjectStub<RoomDurableObject> {
  return env.ROOMS.get(env.ROOMS.idFromName("__turn__"));
}

export async function fetchTurnUsageBytes(env: Env): Promise<number | null> {
  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN) return null;
  const now = new Date();
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0)).toISOString();
  const end = now.toISOString();
  const query = `
    query ($accountTag: String!, $start: Time!, $end: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          realtimeTurnAdaptiveGroups(limit: 1, filter: { datetime_geq: $start, datetime_leq: $end }) {
            sum {
              egressBytes
            }
          }
        }
      }
    }
  `;
  try {
    const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query,
        variables: { accountTag: env.CF_ACCOUNT_ID, start: startOfMonth, end },
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: {
        viewer?: {
          accounts?: Array<{
            realtimeTurnAdaptiveGroups?: Array<{ sum?: { egressBytes?: number } }>;
          }>;
        };
      };
    };
    const bytes = json?.data?.viewer?.accounts?.[0]?.realtimeTurnAdaptiveGroups?.[0]?.sum?.egressBytes;
    return typeof bytes === "number" && Number.isFinite(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

export const DEFAULT_STUN_SERVERS: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

export async function fetchIceServers(env: Env): Promise<Array<{ urls: string | string[]; username?: string; credential?: string }>> {
  if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) {
    return DEFAULT_STUN_SERVERS;
  }
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.TURN_API_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
      },
    );
    if (!res.ok) return DEFAULT_STUN_SERVERS;
    const data = (await res.json()) as { iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }> };
    if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
      return [...DEFAULT_STUN_SERVERS, ...data.iceServers];
    }
  } catch {
    // Fall back to public STUN servers if TURN API is temporarily unavailable.
  }
  return DEFAULT_STUN_SERVERS;
}
