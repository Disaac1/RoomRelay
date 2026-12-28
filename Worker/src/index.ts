import { DurableObject } from "cloudflare:workers";
import { ADMIN_HTML } from "./adminHtml";
import { HOME_HTML } from "./homeHtml";

export interface Env {
  ROOMS: DurableObjectNamespace<RoomDurableObject>;
  DEFAULT_MAX_PLAYERS?: string;
  ROOM_TTL_MS?: string;
  /** Optional JSON override for per-game server-side policy. */
  GAME_CONFIG_JSON?: string;
  /** Secret token required for /api/v2/admin/* endpoints. Set via `wrangler secret put ADMIN_TOKEN`. */
  ADMIN_TOKEN?: string;
  /** Optional Cloudflare Calls TURN secrets (set via `wrangler secret put`). */
  TURN_KEY_ID?: string;
  TURN_API_TOKEN?: string;
  /** Optional Cloudflare Analytics credentials for hourly TURN bandwidth monitoring. */
  CF_ACCOUNT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
  /** Optional overrides for TURN guardrails (defaults: 800 GB/mo, 100 mints/day, 1500 mints/mo). */
  TURN_LIMIT_GB?: string;
  TURN_DAILY_MINT_CAP?: string;
  TURN_MONTHLY_MINT_CAP?: string;
}

type TurnPauseReason = "bandwidth" | "mint_cap_daily" | "mint_cap_monthly" | "manual" | null;

interface TurnQuotaState {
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

const TURN_TTL_SECONDS = 14_400; // 4 hours so shutoffs take effect quickly

function utcKeys(now = new Date()): { monthKey: string; dayKey: string; nextDayIso: string; nextMonthIso: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const monthKey = `${y}-${String(m + 1).padStart(2, "0")}`;
  const dayKey = `${monthKey}-${String(d).padStart(2, "0")}`;
  const nextDayIso = new Date(Date.UTC(y, m, d + 1, 0, 0, 0)).toISOString();
  const nextMonthIso = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0)).toISOString();
  return { monthKey, dayKey, nextDayIso, nextMonthIso };
}

function turnLimits(env: Env): { limitBytes: number; dailyMintCap: number; monthlyMintCap: number } {
  const limitGb = Math.max(1, Number(env.TURN_LIMIT_GB ?? "800") || 800);
  const dailyMintCap = Math.max(1, Number(env.TURN_DAILY_MINT_CAP ?? "100") || 100);
  const monthlyMintCap = Math.max(1, Number(env.TURN_MONTHLY_MINT_CAP ?? "1500") || 1500);
  return {
    limitBytes: Math.floor(limitGb * 1024 * 1024 * 1024),
    dailyMintCap,
    monthlyMintCap,
  };
}

function formatResetMessage(reason: TurnPauseReason, resetAt: string | null): string | null {
  if (!reason) return null;
  const dateLabel = resetAt
    ? new Date(resetAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : "later";
  if (reason === "manual") return "TURN relay is temporarily paused by the administrator.";
  if (reason === "mint_cap_daily") return `Daily TURN relay limit reached. Please try again on ${dateLabel} (UTC).`;
  return `TURN relay monthly limit reached. Please try again on ${dateLabel} (UTC).`;
}

function turnStatusStub(env: Env): DurableObjectStub<RoomDurableObject> {
  return env.ROOMS.get(env.ROOMS.idFromName("__turn__"));
}

async function fetchTurnUsageBytes(env: Env): Promise<number | null> {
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

const DEFAULT_STUN_SERVERS: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

async function fetchIceServers(env: Env): Promise<Array<{ urls: string | string[]; username?: string; credential?: string }>> {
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

interface DynamicConfig {
  policies: Record<string, GamePolicy>;
  defaultMaxPlayers: number;
  roomTtlMs: number;
}

interface GamePolicy {
  allowRelay: boolean;
  allowTurn: boolean;
  maxPlayers: number;
  latestVersion?: string;
  minVersion?: string;
  downloadUrl?: string;
  releaseNotes?: string;
}

interface RoomConfig {
  code: string;
  game: string;
  maxPlayers: number;
  allowRelay: boolean;
  meta: Record<string, string | number | boolean>;
}

interface LobbyEntry {
  code: string;
  name: string;
  host: string;
  day: number;
  left: number;
  members: number;
  max: number;
  lock?: boolean;
  lang?: string;
  country?: string;
  updatedAt: number;
}

interface LobbyMeta {
  day: number;
  left: number;
  lock: boolean;
  lang?: string;
}

interface PendingInvite {
  code: string;
  fromId: string;
  fromName: string;
  expiresAt: number;
}

const LOBBIES_MAX = 50;
const LOBBY_STALE_MS = 10 * 60 * 1000;
const LOBBY_REFRESH_MS = 2 * 60 * 1000;
const PRESENCE_STALE_MS = 5 * 60 * 1000;
const INVITE_TTL_MS = 2 * 60 * 1000;

interface PeerMeta {
  role: "host" | "client";
  slot: number; // 0 = host, 1..254 = client
  peerId: string;
  name: string;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // excludes 0, O, 1, I
const CODE_LENGTH = 5;
const MAX_PACKET_BYTES = 65_536; // 1-byte slot header + up to 64 KB payload
const MAX_META_BYTES = 1_024;
const HOST_GRACE_MS = 45_000;
const GAME_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ROOM_CODE_RE = /^[A-Za-z0-9]{4,10}$/;
const ADMIN_CONFIG_DO_NAME = "__admin_config__";
const ADMIN_CONFIG_CACHE_MS = 5_000;

interface GameStatEntry {
  rooms: number;
  connects: number;
  errors: number;
  p2p?: number;
  relay?: number;
  relayBytes?: number;
  relayFrames?: number;
  lastSeen: string;
}

interface AdminStats {
  games: Record<string, GameStatEntry>;
}

interface ActiveRoomEntry {
  code: string;
  game: string;
  hostName: string;
  players: number;
  maxPlayers: number;
  isOpen: boolean;
  mode: "p2p" | "relay" | "unknown";
  relayBytes: number;
  createdAt: number;
  updatedAt: number;
}

function recordGameStat(
  env: Env,
  ctx: ExecutionContext | undefined,
  game: string,
  kind: "room" | "connect" | "error" | "p2p" | "relay" | "relay_traffic",
  isUnknown: boolean,
  extra?: { bytes?: number; frames?: number },
): void {
  if (isUnknown) {
    console.warn(`[unknown_game] game=${game} kind=${kind}`);
  }
  const task = (async () => {
    try {
      const stub = env.ROOMS.get(env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));
      await stub.fetch(
        new Request("https://internal/admin-stats", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ game, kind, bytes: extra?.bytes, frames: extra?.frames }),
        }),
      );
    } catch {
      // Never fail a gameplay request for telemetry.
    }
  })();
  if (ctx) {
    ctx.waitUntil(task);
  }
}

let cachedDynamicConfig: { value: DynamicConfig; expiresAt: number } | null = null;

/**
 * Built-in server-side per-game configuration.
 * `allowRelay` is strictly enforced here and can never be chosen by clients.
 */
const DEFAULT_GAME_POLICIES: Record<string, Partial<GamePolicy>> = {
  sts2: { allowRelay: true, allowTurn: false, maxPlayers: 8 },
  "no-asteroids": { allowRelay: false, allowTurn: true, maxPlayers: 8 },
  crack: { allowRelay: true, allowTurn: false, maxPlayers: 8 },
};

function clampPlayers(value: unknown, fallback: number): number {
  const n = Number(value);
  return Math.max(2, Math.min(254, Number.isFinite(n) ? Math.floor(n) : fallback));
}

function getEnvBaseConfig(env: Env): DynamicConfig {
  const defaultMaxPlayers = clampPlayers(env.DEFAULT_MAX_PLAYERS ?? "8", 8);
  const roomTtlMs = Math.max(60_000, Number(env.ROOM_TTL_MS ?? "21600000") || 21_600_000);
  let merged: Record<string, Partial<GamePolicy>> = { ...DEFAULT_GAME_POLICIES };

  if (env.GAME_CONFIG_JSON) {
    try {
      const parsed = JSON.parse(env.GAME_CONFIG_JSON) as Record<string, Partial<GamePolicy>>;
      if (parsed && typeof parsed === "object") {
        merged = { ...merged, ...parsed };
      }
    } catch {
      // Fall back to built-in policies if env override is invalid JSON.
    }
  }

  const policies: Record<string, GamePolicy> = {};
  for (const [rawId, entry] of Object.entries(merged)) {
    const id = normalizeGame(rawId);
    if (!id || !entry || typeof entry !== "object") continue;
    policies[id] = {
      allowRelay: entry.allowRelay === true,
      allowTurn: entry.allowTurn !== false,
      maxPlayers: clampPlayers(entry.maxPlayers ?? defaultMaxPlayers, defaultMaxPlayers),
    };
  }
  return { policies, defaultMaxPlayers, roomTtlMs };
}

function sanitizeDynamicConfig(raw: unknown, fallback: DynamicConfig): DynamicConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid config object");
  }
  const obj = raw as Record<string, unknown>;
  const defaultMaxPlayers = clampPlayers(obj.defaultMaxPlayers ?? fallback.defaultMaxPlayers, fallback.defaultMaxPlayers);
  const rawTtl = Number(obj.roomTtlMs ?? fallback.roomTtlMs);
  const roomTtlMs = Math.max(60_000, Math.min(7 * 86_400_000, Number.isFinite(rawTtl) ? Math.floor(rawTtl) : fallback.roomTtlMs));
  const policies: Record<string, GamePolicy> = {};

  if (obj.policies && typeof obj.policies === "object" && !Array.isArray(obj.policies)) {
    for (const [rawId, entry] of Object.entries(obj.policies as Record<string, unknown>)) {
      const id = normalizeGame(rawId);
      if (!id || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      const safeStr = (v: unknown, max: number) =>
        typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, max) : undefined;
      const safeUrl = (v: unknown) => {
        const s = safeStr(v, 512);
        return s && /^https:\/\//i.test(s) ? s : undefined;
      };
      policies[id] = {
        allowRelay: e.allowRelay === true,
        allowTurn: e.allowTurn !== false,
        maxPlayers: clampPlayers(e.maxPlayers ?? defaultMaxPlayers, defaultMaxPlayers),
        ...(safeStr(e.latestVersion, 32) ? { latestVersion: safeStr(e.latestVersion, 32) } : {}),
        ...(safeStr(e.minVersion, 32) ? { minVersion: safeStr(e.minVersion, 32) } : {}),
        ...(safeUrl(e.downloadUrl) ? { downloadUrl: safeUrl(e.downloadUrl) } : {}),
        ...(safeStr(e.releaseNotes, 240) ? { releaseNotes: safeStr(e.releaseNotes, 240) } : {}),
      };
    }
  }
  return { policies, defaultMaxPlayers, roomTtlMs };
}

async function getEffectiveConfig(env: Env, forceRefresh = false): Promise<DynamicConfig> {
  if (!forceRefresh && cachedDynamicConfig && Date.now() < cachedDynamicConfig.expiresAt) {
    return cachedDynamicConfig.value;
  }
  try {
    const stub = env.ROOMS.get(env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));
    const res = await stub.fetch(new Request("https://internal/admin-config", { method: "GET" }));
    if (res.ok) {
      const data = (await res.json()) as { stored?: DynamicConfig | null };
      if (data.stored) {
        cachedDynamicConfig = { value: data.stored, expiresAt: Date.now() + ADMIN_CONFIG_CACHE_MS };
        return data.stored;
      }
    }
  } catch {
    // Fall back to env/code defaults if config DO read fails.
  }
  const base = getEnvBaseConfig(env);
  cachedDynamicConfig = { value: base, expiresAt: Date.now() + ADMIN_CONFIG_CACHE_MS };
  return base;
}

function resolvePolicyFromConfig(game: string, cfg: DynamicConfig): GamePolicy {
  const entry = cfg.policies[game];
  return {
    allowRelay: entry?.allowRelay === true,
    allowTurn: entry?.allowTurn !== false,
    maxPlayers: clampPlayers(entry?.maxPlayers ?? cfg.defaultMaxPlayers, cfg.defaultMaxPlayers),
    ...(entry?.latestVersion ? { latestVersion: entry.latestVersion } : {}),
    ...(entry?.minVersion ? { minVersion: entry.minVersion } : {}),
    ...(entry?.downloadUrl ? { downloadUrl: entry.downloadUrl } : {}),
    ...(entry?.releaseNotes ? { releaseNotes: entry.releaseNotes } : {}),
  };
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function checkAdminAuth(request: Request, env: Env): Response | null {
  if (!env.ADMIN_TOKEN) {
    return jsonResponse(
      { error: "ADMIN_TOKEN secret is not configured. Run: npx wrangler secret put ADMIN_TOKEN" },
      503,
    );
  }
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || !timingSafeEqual(token, env.ADMIN_TOKEN)) {
    return jsonResponse({ error: "Invalid admin token" }, 401);
  }
  return null;
}

function resolveGamePolicy(game: string, env: Env): GamePolicy {
  return resolvePolicyFromConfig(game, getEnvBaseConfig(env));
}

function generateRoomCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function normalizeGame(raw: string): string | null {
  const game = raw.trim().toLowerCase();
  return GAME_ID_RE.test(game) ? game : null;
}

function sanitizeMeta(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k.length === 0 || k.length > 32) continue;
    if (typeof v === "string") {
      out[k] = v.slice(0, 128);
    } else if (typeof v === "number" && Number.isFinite(v)) {
      out[k] = v;
    } else if (typeof v === "boolean") {
      out[k] = v;
    }
  }
  try {
    if (new TextEncoder().encode(JSON.stringify(out)).byteLength > MAX_META_BYTES) {
      return {};
    }
  } catch {
    return {};
  }
  return out;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
          "access-control-allow-headers": "content-type, authorization",
        },
      });
    }

    if (url.pathname === "/" && request.method === "GET") {
      return new Response(HOME_HTML, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    if (url.pathname === "/api/v2/catalog" && request.method === "GET") {
      const cfg = await getEffectiveConfig(env);
      const games = Object.entries(cfg.policies)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, p]) => ({
          id,
          allowRelay: p.allowRelay,
          allowTurn: p.allowTurn,
          maxPlayers: p.maxPlayers,
          latestVersion: p.latestVersion ?? null,
          minVersion: p.minVersion ?? null,
          downloadUrl: p.downloadUrl ?? null,
          releaseNotes: p.releaseNotes ?? null,
        }));
      return jsonResponse({ games });
    }

    if (url.pathname === "/health") {
      return jsonResponse({ ok: true, service: "room-relay", version: 2 });
    }

    // Built-in single-file admin web UI
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
      return new Response(ADMIN_HTML, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    // Admin config API (protected by ADMIN_TOKEN secret)
    if (url.pathname === "/api/v2/admin/config") {
      const authErr = checkAdminAuth(request, env);
      if (authErr) return authErr;

      const stub = env.ROOMS.get(env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));

      if (request.method === "GET") {
        const res = await stub.fetch(new Request("https://internal/admin-config", { method: "GET" }));
        const data = (await res.json()) as { stored?: DynamicConfig | null };
        const effective = data.stored ?? getEnvBaseConfig(env);
        return jsonResponse({
          source: data.stored ? "stored" : "defaults",
          ...effective,
        });
      }

      if (request.method === "PUT") {
        let raw: unknown;
        try {
          raw = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body" }, 400);
        }
        let clean: DynamicConfig;
        try {
          clean = sanitizeDynamicConfig(raw, getEnvBaseConfig(env));
        } catch (err) {
          return jsonResponse({ error: (err as Error).message }, 400);
        }
        await stub.fetch(
          new Request("https://internal/admin-config", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(clean),
          }),
        );
        cachedDynamicConfig = { value: clean, expiresAt: Date.now() + ADMIN_CONFIG_CACHE_MS };
        return jsonResponse({ source: "stored", ...clean });
      }

      if (request.method === "DELETE") {
        await stub.fetch(new Request("https://internal/admin-config", { method: "DELETE" }));
        const base = getEnvBaseConfig(env);
        cachedDynamicConfig = { value: base, expiresAt: Date.now() + ADMIN_CONFIG_CACHE_MS };
        return jsonResponse({ source: "defaults", ...base });
      }

      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    // Admin live active rooms list: GET /api/v2/admin/rooms
    if (url.pathname === "/api/v2/admin/rooms" && request.method === "GET") {
      const authErr = checkAdminAuth(request, env);
      if (authErr) return authErr;

      const stub = env.ROOMS.get(env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));
      const res = await stub.fetch(new Request("https://internal/active-rooms", { method: "GET" }));
      return jsonResponse(await res.json());
    }

    // Admin force-close a stuck room: POST /api/v2/admin/rooms/:game/:code/close
    const adminCloseMatch = url.pathname.match(/^\/api\/v2\/admin\/rooms\/([^/]+)\/([^/]+)\/close$/);
    if (adminCloseMatch && request.method === "POST") {
      const authErr = checkAdminAuth(request, env);
      if (authErr) return authErr;

      const game = normalizeGame(adminCloseMatch[1]);
      const code = normalizeCode(adminCloseMatch[2]);
      if (!game || !ROOM_CODE_RE.test(code)) {
        return jsonResponse({ error: "Invalid game or room code" }, 400);
      }
      const roomStub = env.ROOMS.get(env.ROOMS.idFromName(`${game}:${code}`));
      await roomStub.fetch(new Request("https://internal/force-close", { method: "POST" }));
      const statsStub = env.ROOMS.get(env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));
      await statsStub.fetch(
        new Request("https://internal/active-room-remove", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ game, code }),
        }),
      );
      return jsonResponse({ ok: true, game, code });
    }

    // Admin stats & unknown-game suggestions API (protected by ADMIN_TOKEN secret)
    if (url.pathname === "/api/v2/admin/stats") {
      const authErr = checkAdminAuth(request, env);
      if (authErr) return authErr;

      const stub = env.ROOMS.get(env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));
      if (request.method === "GET") {
        const res = await stub.fetch(new Request("https://internal/admin-stats", { method: "GET" }));
        const data = (await res.json()) as AdminStats;
        const cfg = await getEffectiveConfig(env);
        const suggested = Object.entries(data.games ?? {})
          .filter(([id]) => !(id in cfg.policies))
          .map(([id, stat]) => ({ id, ...stat }))
          .sort((a, b) => (b.rooms + b.connects) - (a.rooms + a.connects));
        return jsonResponse({ games: data.games ?? {}, suggested });
      }
      if (request.method === "DELETE") {
        await stub.fetch(new Request("https://internal/admin-stats", { method: "DELETE" }));
        return jsonResponse({ ok: true, games: {}, suggested: [] });
      }
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    // Admin TURN quota & manual pause/resume API (protected by ADMIN_TOKEN secret)
    if (url.pathname === "/api/v2/admin/turn") {
      const authErr = checkAdminAuth(request, env);
      if (authErr) return authErr;

      const stub = turnStatusStub(env);
      const { limitBytes, dailyMintCap, monthlyMintCap } = turnLimits(env);
      const turnConfigured = Boolean(env.TURN_KEY_ID && env.TURN_API_TOKEN);

      if (request.method === "GET") {
        const res = await stub.fetch(new Request("https://internal/turn-state", { method: "GET" }));
        const state = (await res.json()) as TurnQuotaState;
        return jsonResponse({
          turnConfigured,
          limitBytes,
          dailyMintCap,
          monthlyMintCap,
          ...state,
          message: state.turnPaused ? formatResetMessage(state.pauseReason, state.resetAt) : null,
        });
      }

      if (request.method === "POST") {
        let action = "";
        try {
          const body = (await request.json()) as { action?: unknown };
          action = typeof body.action === "string" ? body.action : "";
        } catch {
          return jsonResponse({ error: "Invalid JSON body" }, 400);
        }

        if (action === "refresh") {
          const usedBytes = await fetchTurnUsageBytes(env);
          const res = await stub.fetch(
            new Request("https://internal/turn-usage", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ usedBytes }),
            }),
          );
          const state = (await res.json()) as TurnQuotaState;
          return jsonResponse({
            turnConfigured,
            limitBytes,
            dailyMintCap,
            monthlyMintCap,
            ...state,
            message: state.turnPaused ? formatResetMessage(state.pauseReason, state.resetAt) : null,
          });
        }

        if (action === "pause" || action === "resume") {
          const res = await stub.fetch(
            new Request("https://internal/turn-admin", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ pause: action === "pause" }),
            }),
          );
          const state = (await res.json()) as TurnQuotaState;
          return jsonResponse({
            turnConfigured,
            limitBytes,
            dailyMintCap,
            monthlyMintCap,
            ...state,
            message: state.turnPaused ? formatResetMessage(state.pauseReason, state.resetAt) : null,
          });
        }

        return jsonResponse({ error: "Invalid action (expected pause, resume, or refresh)" }, 400);
      }

      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    // Public TURN quota / pause status: GET /api/v2/turn/status
    if (url.pathname === "/api/v2/turn/status" && request.method === "GET") {
      const turnConfigured = Boolean(env.TURN_KEY_ID && env.TURN_API_TOKEN);
      const stub = turnStatusStub(env);
      const res = await stub.fetch(new Request("https://internal/turn-state", { method: "GET" }));
      const state = (await res.json()) as TurnQuotaState;
      const pauseReason = state.turnPaused ? state.pauseReason : null;
      return jsonResponse({
        turnEnabled: turnConfigured && !state.turnPaused,
        turnConfigured,
        turnPaused: state.turnPaused,
        pauseReason,
        resetAt: state.turnPaused ? state.resetAt : null,
        message: state.turnPaused ? formatResetMessage(pauseReason, state.resetAt) : null,
        checkedAt: state.checkedAt,
      });
    }

    // Fetch short-lived ICE/TURN servers for a game: GET /api/v2/:game/ice
    const iceMatch = url.pathname.match(/^\/api\/v2\/([^/]+)\/ice$/);
    if (iceMatch && request.method === "GET") {
      const game = normalizeGame(iceMatch[1]);
      if (!game) {
        return jsonResponse({ error: "Invalid game identifier" }, 400);
      }
      const cfg = await getEffectiveConfig(env);
      const policy = resolvePolicyFromConfig(game, cfg);
      if (!policy.allowTurn) {
        return jsonResponse({
          iceServers: DEFAULT_STUN_SERVERS,
          turnEnabled: false,
          turnPaused: false,
          pauseReason: "disabled_for_game",
          resetAt: null,
          message: "TURN relay is disabled for this game.",
        });
      }
      const turnConfigured = Boolean(env.TURN_KEY_ID && env.TURN_API_TOKEN);
      if (!turnConfigured) {
        return jsonResponse({
          iceServers: DEFAULT_STUN_SERVERS,
          turnEnabled: false,
          turnPaused: false,
          pauseReason: null,
          resetAt: null,
          message: null,
        });
      }

      const stub = turnStatusStub(env);
      const checkRes = await stub.fetch(new Request("https://internal/turn-mint", { method: "POST" }));
      const state = (await checkRes.json()) as TurnQuotaState & { allowed: boolean };
      if (!state.allowed) {
        return jsonResponse({
          iceServers: DEFAULT_STUN_SERVERS,
          turnEnabled: false,
          turnPaused: true,
          pauseReason: state.pauseReason,
          resetAt: state.resetAt,
          message: formatResetMessage(state.pauseReason, state.resetAt),
        });
      }

      const iceServers = await fetchIceServers(env);
      return jsonResponse({
        iceServers,
        turnEnabled: true,
        turnPaused: false,
        pauseReason: null,
        resetAt: null,
        message: null,
      });
    }

    // Create a new room: POST /api/v2/:game/rooms
    const createMatch = url.pathname.match(/^\/api\/v2\/([^/]+)\/rooms$/);
    if (createMatch && request.method === "POST") {
      const game = normalizeGame(createMatch[1]);
      if (!game) {
        return jsonResponse({ error: "Invalid game identifier" }, 400);
      }

      const effectiveCfg = await getEffectiveConfig(env);
      const policy = resolvePolicyFromConfig(game, effectiveCfg);
      let body: Record<string, unknown> = {};
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        try {
          const parsed = await request.json();
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            body = parsed as Record<string, unknown>;
          }
        } catch {
          return jsonResponse({ error: "Invalid JSON body" }, 400);
        }
      }

      const requestedMax = Number(body.maxPlayers);
      const maxPlayers = Number.isFinite(requestedMax) && requestedMax >= 2
        ? Math.min(policy.maxPlayers, Math.floor(requestedMax))
        : policy.maxPlayers;
      const meta = sanitizeMeta(body.meta);

      for (let attempt = 0; attempt < 5; attempt++) {
        const code = generateRoomCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(`${game}:${code}`));
        const reserveBody: RoomConfig = {
          code,
          game,
          maxPlayers,
          allowRelay: policy.allowRelay, // strictly server-side
          meta,
        };
        const res = await stub.fetch(
          new Request("https://internal/reserve", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(reserveBody),
          }),
        );
        if (res.ok) {
          const effectiveCfg = await getEffectiveConfig(env);
          recordGameStat(env, ctx, game, "room", !(game in effectiveCfg.policies));
          const proto = url.protocol === "https:" ? "wss:" : "ws:";
          return jsonResponse(
            {
              code,
              game,
              wsUrl: `${proto}//${url.host}/ws/${game}/${code}`,
              maxPlayers,
              allowRelay: policy.allowRelay,
            },
            201,
          );
        }
      }
      console.error(`[room_alloc_failed] game=${game}`);
      recordGameStat(env, ctx, game, "error", false);
      return jsonResponse({ error: "Could not allocate a unique room code" }, 503);
    }

    // Send a short-lived room invite to a friend ID: POST /api/v2/:game/invite
    const inviteMatch = url.pathname.match(/^\/api\/v2\/([^/]+)\/invite$/);
    if (inviteMatch && request.method === "POST") {
      const game = normalizeGame(inviteMatch[1]);
      if (!game) {
        return jsonResponse({ error: "Invalid game identifier" }, 400);
      }
      const indexStub = env.ROOMS.get(env.ROOMS.idFromName(`${game}:__lobbies__`));
      return indexStub.fetch(
        new Request("https://internal/invite-send", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: await request.text(),
        }),
      );
    }

    // Lightweight friend presence lookup: POST /api/v2/:game/presence { ids: string[] }
    const presenceMatch = url.pathname.match(/^\/api\/v2\/([^/]+)\/presence$/);
    if (presenceMatch && request.method === "POST") {
      const game = normalizeGame(presenceMatch[1]);
      if (!game) {
        return jsonResponse({ error: "Invalid game identifier" }, 400);
      }
      const indexStub = env.ROOMS.get(env.ROOMS.idFromName(`${game}:__lobbies__`));
      return indexStub.fetch(
        new Request("https://internal/presence-query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: await request.text(),
        }),
      );
    }

    // Public version / update metadata: GET /api/v2/:game/version
    const versionMatch = url.pathname.match(/^\/api\/v2\/([^/]+)\/version$/);
    if (versionMatch && request.method === "GET") {
      const game = normalizeGame(versionMatch[1]);
      if (!game) {
        return jsonResponse({ error: "Invalid game identifier" }, 400);
      }
      const cfg = await getEffectiveConfig(env);
      const policy = resolvePolicyFromConfig(game, cfg);
      return jsonResponse({
        game,
        latestVersion: policy.latestVersion ?? null,
        minVersion: policy.minVersion ?? null,
        downloadUrl: policy.downloadUrl ?? null,
        releaseNotes: policy.releaseNotes ?? null,
      });
    }

    // Public open lobbies list: GET /api/v2/:game/lobbies
    const lobbiesMatch = url.pathname.match(/^\/api\/v2\/([^/]+)\/lobbies$/);
    if (lobbiesMatch && request.method === "GET") {
      const game = normalizeGame(lobbiesMatch[1]);
      if (!game) {
        return jsonResponse({ error: "Invalid game identifier" }, 400);
      }
      const indexStub = env.ROOMS.get(env.ROOMS.idFromName(`${game}:__lobbies__`));
      return indexStub.fetch(new Request(`https://internal/lobbies?game=${encodeURIComponent(game)}`, { method: "GET" }));
    }

    // Room status: GET /api/v2/:game/rooms/:code
    const statusMatch = url.pathname.match(/^\/api\/v2\/([^/]+)\/rooms\/([^/]+)$/);
    if (statusMatch && request.method === "GET") {
      const game = normalizeGame(statusMatch[1]);
      const code = normalizeCode(statusMatch[2]);
      if (!game || !ROOM_CODE_RE.test(code)) {
        return jsonResponse({ error: "Invalid game or room code" }, 400);
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(`${game}:${code}`));
      return stub.fetch(
        new Request(`https://internal/status?game=${encodeURIComponent(game)}&code=${encodeURIComponent(code)}`, {
          method: "GET",
        }),
      );
    }

    // WebSocket upgrade: /ws/:game/:code?role=host|client&peerId=...&name=...
    const wsMatch = url.pathname.match(/^\/ws\/([^/]+)\/([^/]+)$/);
    if (wsMatch) {
      if (request.headers.get("Upgrade") !== "websocket") {
        return jsonResponse({ error: "Expected WebSocket upgrade" }, 426);
      }
      const game = normalizeGame(wsMatch[1]);
      const code = normalizeCode(wsMatch[2]);
      if (!game || !ROOM_CODE_RE.test(code)) {
        return jsonResponse({ error: "Invalid game or room code" }, 400);
      }
      const wsCfg = await getEffectiveConfig(env);
      recordGameStat(env, ctx, game, "connect", !(game in wsCfg.policies));
      const stub = env.ROOMS.get(env.ROOMS.idFromName(`${game}:${code}`));
      const doUrl = new URL(request.url);
      doUrl.pathname = "/ws";
      doUrl.searchParams.set("game", game);
      doUrl.searchParams.set("code", code);
      return stub.fetch(new Request(doUrl.toString(), request));
    }

    return jsonResponse({ error: "Not found" }, 404);
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) return;
    const usedBytes = await fetchTurnUsageBytes(env);
    const stub = turnStatusStub(env);
    await stub.fetch(
      new Request("https://internal/turn-usage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ usedBytes }),
      }),
    );
  },
} satisfies ExportedHandler<Env>;

export class RoomDurableObject extends DurableObject<Env> {
  private readonly roomTtlMs: number;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.roomTtlMs = Math.max(60_000, Number(env.ROOM_TTL_MS ?? "21600000") || 21_600_000);
  }

  private async getConfig(game: string, code: string): Promise<RoomConfig> {
    const stored = await this.ctx.storage.get<RoomConfig>("config");
    if (stored) return stored;
    const effectiveCfg = await getEffectiveConfig(this.env);
    const policy = resolvePolicyFromConfig(game, effectiveCfg);
    return {
      code,
      game,
      maxPlayers: policy.maxPlayers,
      allowRelay: policy.allowRelay,
      meta: {},
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Singleton admin stats storage (uses reserved DO name "__admin_config__")
    if (url.pathname === "/admin-stats") {
      if (request.method === "GET") {
        const stats = (await this.ctx.storage.get<AdminStats>("adminStats")) ?? { games: {} };
        return jsonResponse(stats);
      }
      if (request.method === "POST") {
        const body = (await request.json()) as {
          game?: string;
          kind?: "room" | "connect" | "error" | "p2p" | "relay" | "relay_traffic";
          bytes?: number;
          frames?: number;
        };
        const game = body.game ? normalizeGame(body.game) : null;
        if (!game) return jsonResponse({ ok: false }, 400);
        const stats = (await this.ctx.storage.get<AdminStats>("adminStats")) ?? { games: {} };
        const entry = stats.games[game] ?? { rooms: 0, connects: 0, errors: 0, p2p: 0, relay: 0, relayBytes: 0, relayFrames: 0, lastSeen: "" };
        if (body.kind === "room") entry.rooms += 1;
        else if (body.kind === "connect") entry.connects += 1;
        else if (body.kind === "error") entry.errors += 1;
        else if (body.kind === "p2p") entry.p2p = (entry.p2p ?? 0) + 1;
        else if (body.kind === "relay") entry.relay = (entry.relay ?? 0) + 1;
        else if (body.kind === "relay_traffic") {
          entry.relayBytes = (entry.relayBytes ?? 0) + Math.max(0, Number(body.bytes) || 0);
          entry.relayFrames = (entry.relayFrames ?? 0) + Math.max(0, Number(body.frames) || 0);
        }
        entry.lastSeen = new Date().toISOString();
        stats.games[game] = entry;
        await this.ctx.storage.put("adminStats", stats);
        return jsonResponse({ ok: true });
      }
      if (request.method === "DELETE") {
        await this.ctx.storage.delete("adminStats");
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    // Singleton active room registry (uses reserved DO name "__admin_config__")
    if (url.pathname === "/active-rooms" && request.method === "GET") {
      const map = (await this.ctx.storage.get<Record<string, ActiveRoomEntry>>("activeRooms")) ?? {};
      const now = Date.now();
      let dirty = false;
      const rooms: ActiveRoomEntry[] = [];
      for (const [key, entry] of Object.entries(map)) {
        if (!entry || now - entry.updatedAt > 6 * 3600_000) {
          delete map[key];
          dirty = true;
          continue;
        }
        rooms.push(entry);
      }
      if (dirty) await this.ctx.storage.put("activeRooms", map);
      rooms.sort((a, b) => b.updatedAt - a.updatedAt);
      return jsonResponse({ rooms });
    }
    if (url.pathname === "/active-room-upsert" && request.method === "POST") {
      const entry = (await request.json()) as ActiveRoomEntry;
      if (!entry?.game || !entry?.code) return jsonResponse({ ok: false }, 400);
      const map = (await this.ctx.storage.get<Record<string, ActiveRoomEntry>>("activeRooms")) ?? {};
      const key = `${entry.game}:${entry.code}`;
      const existing = map[key];
      map[key] = {
        ...entry,
        createdAt: existing?.createdAt ?? entry.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      };
      await this.ctx.storage.put("activeRooms", map);
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/active-room-remove" && request.method === "POST") {
      const body = (await request.json()) as { game?: string; code?: string };
      if (!body?.game || !body?.code) return jsonResponse({ ok: false }, 400);
      const map = (await this.ctx.storage.get<Record<string, ActiveRoomEntry>>("activeRooms")) ?? {};
      const key = `${body.game}:${body.code}`;
      if (key in map) {
        delete map[key];
        await this.ctx.storage.put("activeRooms", map);
      }
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/force-close" && request.method === "POST") {
      const sockets = this.ctx.getWebSockets();
      const hostWs = this.findHost(sockets);
      if (hostWs) {
        await this.closeRoomImmediately(hostWs, "Closed by administrator");
      } else {
        for (const peer of sockets) {
          this.sendJson(peer, { type: "host_left" });
          try { peer.close(1000, "Closed by administrator"); } catch { /* ignore */ }
        }
        await this.ctx.storage.deleteAll();
      }
      return jsonResponse({ ok: true });
    }

    // Singleton admin config storage (uses reserved DO name "__admin_config__")
    if (url.pathname === "/admin-config") {
      if (request.method === "GET") {
        const stored = (await this.ctx.storage.get<DynamicConfig>("adminConfig")) ?? null;
        return jsonResponse({ stored });
      }
      if (request.method === "PUT") {
        const cfg = (await request.json()) as DynamicConfig;
        await this.ctx.storage.put("adminConfig", cfg);
        return jsonResponse({ ok: true, stored: cfg });
      }
      if (request.method === "DELETE") {
        await this.ctx.storage.delete("adminConfig");
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    if (url.pathname === "/turn-state" || url.pathname === "/turn-mint" || url.pathname === "/turn-usage" || url.pathname === "/turn-admin") {
      const { monthKey, dayKey, nextDayIso, nextMonthIso } = utcKeys();
      const { limitBytes, dailyMintCap, monthlyMintCap } = turnLimits(this.env);
      const stored = (await this.ctx.storage.get<TurnQuotaState>("turnState")) ?? {
        monthKey,
        dayKey,
        mintsMonth: 0,
        mintsToday: 0,
        usedBytes: null,
        turnPaused: false,
        pauseReason: null,
        resetAt: null,
        checkedAt: null,
      };

      // Auto-reset counters and non-manual pauses on day/month rollover.
      if (stored.monthKey !== monthKey) {
        stored.monthKey = monthKey;
        stored.mintsMonth = 0;
        stored.usedBytes = null;
        if (stored.pauseReason === "bandwidth" || stored.pauseReason === "mint_cap_monthly") {
          stored.turnPaused = false;
          stored.pauseReason = null;
          stored.resetAt = null;
        }
      }
      if (stored.dayKey !== dayKey) {
        stored.dayKey = dayKey;
        stored.mintsToday = 0;
        if (stored.pauseReason === "mint_cap_daily") {
          stored.turnPaused = false;
          stored.pauseReason = null;
          stored.resetAt = null;
        }
      }

      if (url.pathname === "/turn-admin" && request.method === "POST") {
        const { pause } = (await request.json()) as { pause: boolean };
        if (pause) {
          stored.turnPaused = true;
          stored.pauseReason = "manual";
          stored.resetAt = null;
        } else {
          stored.turnPaused = false;
          stored.pauseReason = null;
          stored.resetAt = null;
        }
        await this.ctx.storage.put("turnState", stored);
        return jsonResponse(stored);
      }

      if (url.pathname === "/turn-usage" && request.method === "POST") {
        const { usedBytes } = (await request.json()) as { usedBytes: number | null };
        stored.checkedAt = new Date().toISOString();
        if (typeof usedBytes === "number") {
          stored.usedBytes = usedBytes;
          if (usedBytes >= limitBytes && stored.pauseReason !== "manual") {
            stored.turnPaused = true;
            stored.pauseReason = "bandwidth";
            stored.resetAt = nextMonthIso;
          }
        }
        await this.ctx.storage.put("turnState", stored);
        return jsonResponse(stored);
      }

      if (url.pathname === "/turn-mint" && request.method === "POST") {
        if (stored.turnPaused) {
          await this.ctx.storage.put("turnState", stored);
          return jsonResponse({ ...stored, allowed: false });
        }
        if (stored.mintsToday >= dailyMintCap) {
          stored.turnPaused = true;
          stored.pauseReason = "mint_cap_daily";
          stored.resetAt = nextDayIso;
          await this.ctx.storage.put("turnState", stored);
          return jsonResponse({ ...stored, allowed: false });
        }
        if (stored.mintsMonth >= monthlyMintCap) {
          stored.turnPaused = true;
          stored.pauseReason = "mint_cap_monthly";
          stored.resetAt = nextMonthIso;
          await this.ctx.storage.put("turnState", stored);
          return jsonResponse({ ...stored, allowed: false });
        }
        stored.mintsToday += 1;
        stored.mintsMonth += 1;
        await this.ctx.storage.put("turnState", stored);
        return jsonResponse({ ...stored, allowed: true });
      }

      await this.ctx.storage.put("turnState", stored);
      return jsonResponse(stored);
    }

    if (url.pathname === "/reserve" && request.method === "POST") {
      const existing = await this.ctx.storage.get<RoomConfig>("config");
      if (existing) {
        return jsonResponse({ error: "Already reserved" }, 409);
      }
      const incoming = (await request.json()) as RoomConfig;
      await this.ctx.storage.put("config", incoming);
      await this.ctx.storage.setAlarm(Date.now() + this.roomTtlMs);
      return jsonResponse({ ok: true, code: incoming.code, game: incoming.game });
    }

    if (url.pathname === "/presence-set" && request.method === "POST") {
      const { peerId, online } = (await request.json()) as { peerId: string; online: boolean };
      if (typeof peerId !== "string" || !peerId) return jsonResponse({ ok: false }, 400);
      const map = (await this.ctx.storage.get<Record<string, number>>("presence")) ?? {};
      if (online) map[peerId] = Date.now();
      else delete map[peerId];
      await this.ctx.storage.put("presence", map);
      return jsonResponse({ ok: true });
    }

    if (url.pathname === "/invite-send" && request.method === "POST") {
      let body: { toId?: unknown; fromId?: unknown; fromName?: unknown; code?: unknown } = {};
      try {
        body = (await request.json()) as { toId?: unknown; fromId?: unknown; fromName?: unknown; code?: unknown };
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }
      const toId = typeof body.toId === "string" ? body.toId.trim() : "";
      const fromId = typeof body.fromId === "string" ? body.fromId.trim() : "";
      const fromName = typeof body.fromName === "string" ? body.fromName.trim().slice(0, 32) || "Miner" : "Miner";
      const code = typeof body.code === "string" ? normalizeCode(body.code) : "";
      if (!toId || toId.length > 64 || !ROOM_CODE_RE.test(code)) {
        return jsonResponse({ error: "Invalid invite payload" }, 400);
      }
      const invites = (await this.ctx.storage.get<Record<string, PendingInvite>>("invites")) ?? {};
      invites[toId] = { code, fromId, fromName, expiresAt: Date.now() + INVITE_TTL_MS };
      await this.ctx.storage.put("invites", invites);
      return jsonResponse({ ok: true });
    }

    if (url.pathname === "/presence-query" && request.method === "POST") {
      let body: { ids?: unknown; selfId?: unknown; online?: unknown } = {};
      try {
        body = (await request.json()) as { ids?: unknown; selfId?: unknown; online?: unknown };
      } catch {
        return jsonResponse({ online: [], invites: [] });
      }
      const ids = Array.isArray(body.ids)
        ? body.ids.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64).slice(0, 120)
        : [];
      const selfId = typeof body.selfId === "string" && body.selfId.length > 0 && body.selfId.length <= 64
        ? body.selfId
        : null;
      const map = (await this.ctx.storage.get<Record<string, number>>("presence")) ?? {};
      const now = Date.now();
      let dirty = false;
      if (selfId) {
        if (body.online === false) {
          if (selfId in map) {
            delete map[selfId];
            dirty = true;
          }
        } else {
          map[selfId] = now;
          dirty = true;
        }
      }
      for (const [k, ts] of Object.entries(map)) {
        if (now - ts > PRESENCE_STALE_MS) {
          delete map[k];
          dirty = true;
        }
      }
      if (dirty) await this.ctx.storage.put("presence", map);

      // Pop any pending non-expired invite for selfId.
      const pending: PendingInvite[] = [];
      if (selfId) {
        const invites = (await this.ctx.storage.get<Record<string, PendingInvite>>("invites")) ?? {};
        let invitesDirty = false;
        for (const [targetId, inv] of Object.entries(invites)) {
          if (!inv || now > inv.expiresAt) {
            delete invites[targetId];
            invitesDirty = true;
          }
        }
        if (selfId in invites) {
          pending.push(invites[selfId]);
          delete invites[selfId];
          invitesDirty = true;
        }
        if (invitesDirty) await this.ctx.storage.put("invites", invites);
      }

      const online = ids.filter((id) => id in map);
      return jsonResponse({
        online,
        invites: pending.map(({ code, fromId, fromName }) => ({ code, fromId, fromName })),
      });
    }

    if (url.pathname === "/lobbies" && request.method === "GET") {
      const map = (await this.ctx.storage.get<Record<string, LobbyEntry>>("lobbies")) ?? {};
      const now = Date.now();
      let dirty = false;
      const rows: LobbyEntry[] = [];
      for (const [code, entry] of Object.entries(map)) {
        if (!entry || now - entry.updatedAt > LOBBY_STALE_MS || entry.members >= entry.max) {
          delete map[code];
          dirty = true;
          continue;
        }
        rows.push(entry);
      }
      if (dirty) await this.ctx.storage.put("lobbies", map);
      rows.sort((a, b) => a.day - b.day || a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
      return jsonResponse({
        rows: rows.slice(0, LOBBIES_MAX).map(({ updatedAt: _u, ...rest }) => rest),
        capped: rows.length >= LOBBIES_MAX,
      });
    }

    if (url.pathname === "/lobby-upsert" && request.method === "POST") {
      const entry = (await request.json()) as LobbyEntry;
      const map = (await this.ctx.storage.get<Record<string, LobbyEntry>>("lobbies")) ?? {};
      map[entry.code] = { ...entry, updatedAt: Date.now() };
      await this.ctx.storage.put("lobbies", map);
      return jsonResponse({ ok: true });
    }

    if (url.pathname === "/lobby-remove" && request.method === "POST") {
      const { code } = (await request.json()) as { code: string };
      const map = (await this.ctx.storage.get<Record<string, LobbyEntry>>("lobbies")) ?? {};
      if (code in map) {
        delete map[code];
        await this.ctx.storage.put("lobbies", map);
      }
      return jsonResponse({ ok: true });
    }

    if (url.pathname === "/status" && request.method === "GET") {
      const game = normalizeGame(url.searchParams.get("game") ?? "") ?? "unknown";
      const code = normalizeCode(url.searchParams.get("code") ?? "");
      const config = await this.getConfig(game, code);
      const sockets = this.ctx.getWebSockets();
      const hostWs = this.findHost(sockets);
      if (!hostWs) {
        return jsonResponse({ active: false, code, game });
      }
      const hostMeta = hostWs.deserializeAttachment() as PeerMeta | null;
      return jsonResponse({
        active: true,
        code,
        game,
        hostName: hostMeta?.name ?? "Host",
        players: sockets.length,
        maxPlayers: config.maxPlayers,
        allowRelay: config.allowRelay,
        meta: config.meta,
      });
    }

    if (url.pathname === "/ws") {
      return this.handleWebSocket(url);
    }

    return jsonResponse({ error: "Not found" }, 404);
  }

  private async handleWebSocket(url: URL): Promise<Response> {
    const game = normalizeGame(url.searchParams.get("game") ?? "");
    const code = normalizeCode(url.searchParams.get("code") ?? "");
    if (!game || !ROOM_CODE_RE.test(code)) {
      return jsonResponse({ error: "Invalid game or room code" }, 400);
    }

    const role = url.searchParams.get("role") === "host" ? "host" : "client";
    const peerId = (url.searchParams.get("peerId") || crypto.randomUUID()).slice(0, 64);
    const name = (url.searchParams.get("name") || (role === "host" ? "Host" : "Player")).slice(0, 40);

    const effectiveCfg = await getEffectiveConfig(this.env);
    const policy = resolvePolicyFromConfig(game, effectiveCfg);
    const config = await this.getConfig(game, code);
    // Always enforce current server-side allowRelay policy even for already-open rooms.
    config.allowRelay = policy.allowRelay;

    const sockets = this.ctx.getWebSockets();
    const hostWs = this.findHost(sockets);

    if (role === "host") {
      if (hostWs) {
        return jsonResponse({ error: "Room already has a host" }, 409);
      }
      await this.ctx.storage.put("config", config);
      await this.ctx.storage.delete("hostDisconnectedAt");
      for (const peer of sockets) {
        this.sendJson(peer, { type: "host_reconnected" });
      }
    } else {
      const hostDisconnectedAt = await this.ctx.storage.get<number>("hostDisconnectedAt");
      const inGrace =
        typeof hostDisconnectedAt === "number" && Date.now() - hostDisconnectedAt < HOST_GRACE_MS;
      if (!hostWs && !inGrace) {
        return jsonResponse({ error: "Room not found or host left" }, 404);
      }
      if (sockets.length >= config.maxPlayers) {
        return jsonResponse({ error: "Room is full" }, 403);
      }
    }

    const slot = role === "host" ? 0 : this.allocateSlot(sockets);
    if (slot < 0) {
      return jsonResponse({ error: "No free peer slots" }, 503);
    }

    const pair = new WebSocketPair();
    const clientWs = pair[0];
    const serverWs = pair[1];

    const meta: PeerMeta = { role, slot, peerId, name };
    this.ctx.acceptWebSocket(serverWs, [role, `slot:${slot}`, `peer:${peerId}`]);
    serverWs.serializeAttachment(meta);

    await this.ctx.storage.setAlarm(Date.now() + this.roomTtlMs);
    await this.syncActiveRoom(true);

    this.sendJson(serverWs, {
      type: "room_ready",
      game,
      code,
      role,
      slot,
      peerId,
      maxPlayers: config.maxPlayers,
      allowRelay: config.allowRelay,
    });

    if (role === "client" && hostWs) {
      this.sendJson(hostWs, {
        type: "peer_joined",
        slot,
        peerId,
        name,
      });
      await this.refreshLobbyIfOpen();
    }
    await this.updatePresence(game, peerId, true);

    return new Response(null, { status: 101, webSocket: clientWs });
  }

  private async updatePresence(game: string, peerId: string, online: boolean): Promise<void> {
    if (!game || !peerId) return;
    try {
      const indexStub = this.env.ROOMS.get(this.env.ROOMS.idFromName(`${game}:__lobbies__`));
      await indexStub.fetch(
        new Request("https://internal/presence-set", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ peerId, online }),
        }),
      );
    } catch {
      // non-fatal
    }
  }

  private async refreshLobbyIfOpen(): Promise<void> {
    const isOpen = await this.ctx.storage.get<boolean>("isOpen");
    if (!isOpen) return;
    const meta = (await this.ctx.storage.get<LobbyMeta>("lobbyMeta")) ?? { day: 1, left: 0, lock: false };
    await this.syncLobbyIndex(true, meta);
  }

  private pendingRelayBytes = 0;
  private pendingRelayFrames = 0;
  private totalRoomRelayBytes = 0;
  private roomMode: "p2p" | "relay" | "unknown" = "unknown";

  private async flushRelayTraffic(game: string): Promise<void> {
    if (this.pendingRelayBytes <= 0 && this.pendingRelayFrames <= 0) return;
    const bytes = this.pendingRelayBytes;
    const frames = this.pendingRelayFrames;
    this.pendingRelayBytes = 0;
    this.pendingRelayFrames = 0;
    try {
      const stub = this.env.ROOMS.get(this.env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));
      await stub.fetch(
        new Request("https://internal/admin-stats", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ game, kind: "relay_traffic", bytes, frames }),
        }),
      );
    } catch { /* ignore */ }
  }

  private async syncActiveRoom(alive: boolean): Promise<void> {
    try {
      const stored = await this.ctx.storage.get<RoomConfig>("config");
      if (!stored) return;
      const stub = this.env.ROOMS.get(this.env.ROOMS.idFromName(ADMIN_CONFIG_DO_NAME));
      if (!alive) {
        await this.flushRelayTraffic(stored.game);
        await stub.fetch(
          new Request("https://internal/active-room-remove", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ game: stored.game, code: stored.code }),
          }),
        );
        return;
      }
      const sockets = this.ctx.getWebSockets();
      const hostWs = this.findHost(sockets);
      const hostMeta = hostWs ? (hostWs.deserializeAttachment() as PeerMeta | null) : null;
      const isOpen = (await this.ctx.storage.get<boolean>("isOpen")) === true;
      const entry: ActiveRoomEntry = {
        code: stored.code,
        game: stored.game,
        hostName: (hostMeta?.name || "Host").slice(0, 32),
        players: sockets.length,
        maxPlayers: stored.maxPlayers,
        isOpen,
        mode: this.roomMode,
        relayBytes: this.totalRoomRelayBytes,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await stub.fetch(
        new Request("https://internal/active-room-upsert", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(entry),
        }),
      );
    } catch { /* ignore */ }
  }

  private async syncLobbyIndex(open: boolean, extra?: Partial<LobbyEntry>): Promise<void> {
    const stored = await this.ctx.storage.get<RoomConfig>("config");
    if (!stored) return;
    const indexStub = this.env.ROOMS.get(this.env.ROOMS.idFromName(`${stored.game}:__lobbies__`));
    if (!open) {
      await indexStub.fetch(
        new Request("https://internal/lobby-remove", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: stored.code }),
        }),
      );
      return;
    }
    const sockets = this.ctx.getWebSockets();
    const hostWs = this.findHost(sockets);
    if (!hostWs) return;
    const hostMeta = hostWs.deserializeAttachment() as PeerMeta | null;
    const entry: LobbyEntry = {
      code: stored.code,
      name: (hostMeta?.name || "Miner").slice(0, 32),
      host: hostMeta?.peerId || "",
      day: Math.max(1, Math.min(9999, Math.floor(Number(extra?.day) || 1))),
      left: Math.max(0, Math.min(1e9, Math.ceil(Number(extra?.left) || 0))),
      members: sockets.length,
      max: stored.maxPlayers,
      ...(extra?.lock ? { lock: true } : {}),
      ...(extra?.lang ? { lang: String(extra.lang).slice(0, 12) } : {}),
      updatedAt: Date.now(),
    };
    await indexStub.fetch(
      new Request("https://internal/lobby-upsert", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(entry),
      }),
    );
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const meta = ws.deserializeAttachment() as PeerMeta | null;
    if (!meta) return;

    // Binary frames: raw relayed packets with a 1-byte slot header.
    // Strictly gated by server-side `allowRelay` policy for this game.
    if (message instanceof ArrayBuffer) {
      const stored = await this.ctx.storage.get<RoomConfig>("config");
      const effectiveCfg = await getEffectiveConfig(this.env);
      const allowed = stored ? resolvePolicyFromConfig(stored.game, effectiveCfg).allowRelay : false;
      if (!allowed) return;
      if (message.byteLength < 2 || message.byteLength > MAX_PACKET_BYTES) return;

      this.pendingRelayBytes += message.byteLength;
      this.totalRoomRelayBytes += message.byteLength;
      this.pendingRelayFrames += 1;
      if (stored && this.pendingRelayBytes >= 50_000) {
        await this.flushRelayTraffic(stored.game);
        await this.syncActiveRoom(true);
      }

      const incoming = new Uint8Array(message);
      const sockets = this.ctx.getWebSockets();

      if (meta.role === "client") {
        const hostWs = this.findHost(sockets);
        if (!hostWs) return;
        const outgoing = new Uint8Array(incoming.byteLength);
        outgoing.set(incoming);
        outgoing[0] = meta.slot;
        try {
          hostWs.send(outgoing);
        } catch {
          // Host disconnected; close event will clean up.
        }
      } else {
        const targetSlot = incoming[0];
        const targetWs = this.findBySlot(sockets, targetSlot);
        if (!targetWs) return;
        const outgoing = new Uint8Array(incoming.byteLength);
        outgoing.set(incoming);
        outgoing[0] = 0;
        try {
          targetWs.send(outgoing);
        } catch {
          // Client disconnected; close event will clean up.
        }
      }
      return;
    }

    // Text frames: JSON signaling pass-through (WebRTC SDP/ICE, STUN endpoints, etc.).
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(message);
    } catch {
      this.sendJson(ws, { type: "error", message: "Invalid JSON" });
      return;
    }

    const type = data.type;
    if (type === "ping") {
      const stored = await this.ctx.storage.get<RoomConfig>("config");
      if (stored) await this.updatePresence(stored.game, meta.peerId, true);
      if (meta.role === "host") {
        const isOpen = await this.ctx.storage.get<boolean>("isOpen");
        if (isOpen) {
          const lastRefresh = (await this.ctx.storage.get<number>("lastLobbyRefreshAt")) ?? 0;
          const now = Date.now();
          if (now - lastRefresh >= LOBBY_REFRESH_MS) {
            const lobbyMeta = await this.ctx.storage.get<LobbyMeta>("lobbyMeta");
            await this.ctx.storage.put("lastLobbyRefreshAt", now);
            await this.syncLobbyIndex(true, lobbyMeta);
          }
        }
      }
      this.sendJson(ws, { type: "pong", ts: Date.now() });
      return;
    }

    if (type === "mode_report") {
      const mode = data.mode === "p2p" || data.mode === "relay" ? data.mode : null;
      if (mode) {
        this.roomMode = mode;
        const stored = await this.ctx.storage.get<RoomConfig>("config");
        if (stored) {
          recordGameStat(this.env, undefined, stored.game, mode, false);
          await this.syncActiveRoom(true);
        }
      }
      return;
    }

    if (type === "set_open" && meta.role === "host") {
      const open = data.open === true;
      const lobbyMeta: LobbyMeta = {
        day: typeof data.day === "number" ? data.day : 1,
        left: typeof data.left === "number" ? data.left : 0,
        lock: data.lock === true,
        lang: typeof data.lang === "string" ? data.lang : undefined,
      };
      await this.ctx.storage.put("isOpen", open);
      await this.ctx.storage.put("lobbyMeta", lobbyMeta);
      await this.ctx.storage.put("lastLobbyRefreshAt", Date.now());
      await this.syncLobbyIndex(open, lobbyMeta);
      return;
    }

    if (type === "close_room" && meta.role === "host") {
      await this.closeRoomImmediately(ws, "Host closed the room");
      return;
    }

    const sockets = this.ctx.getWebSockets();

    if (type === "signal" || type === "relay_enable") {
      if (type === "relay_enable") {
        const stored = await this.ctx.storage.get<RoomConfig>("config");
        const effectiveCfg = await getEffectiveConfig(this.env);
        const allowed = stored ? resolvePolicyFromConfig(stored.game, effectiveCfg).allowRelay : false;
        if (!allowed) {
          this.sendJson(ws, { type: "error", message: "Relay disabled for this game" });
          return;
        }
      }

      const payload = {
        ...data,
        fromSlot: meta.slot,
        fromPeerId: meta.peerId,
        fromName: meta.name,
      };

      if (meta.role === "client") {
        const hostWs = this.findHost(sockets);
        if (hostWs) this.sendJson(hostWs, payload);
      } else {
        const toSlot = typeof data.toSlot === "number" ? data.toSlot : -1;
        const toPeerId = typeof data.toPeerId === "string" ? data.toPeerId : "";
        const targetWs =
          toSlot > 0
            ? this.findBySlot(sockets, toSlot)
            : toPeerId
              ? this.findByPeerId(sockets, toPeerId)
              : null;
        if (targetWs) this.sendJson(targetWs, payload);
      }
      return;
    }
  }

  async webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean): Promise<void> {
    await this.handleDisconnect(ws, code === 1000);
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    await this.handleDisconnect(ws, false);
  }

  async alarm(): Promise<void> {
    const sockets = this.ctx.getWebSockets();
    const hostWs = this.findHost(sockets);
    const hostDisconnectedAt = await this.ctx.storage.get<number>("hostDisconnectedAt");

    if (!hostWs && typeof hostDisconnectedAt === "number") {
      if (Date.now() - hostDisconnectedAt >= HOST_GRACE_MS) {
        const stored = await this.ctx.storage.get<RoomConfig>("config");
        console.warn(`[host_grace_expired] game=${stored?.game ?? "?"} code=${stored?.code ?? "?"} peers=${sockets.length}`);
        await this.syncLobbyIndex(false);
        await this.syncActiveRoom(false);
        for (const peer of sockets) {
          this.sendJson(peer, { type: "host_left" });
          try {
            peer.close(1000, "Host did not reconnect in time");
          } catch {
            // ignore
          }
        }
        await this.ctx.storage.deleteAll();
        return;
      }
      await this.ctx.storage.setAlarm(hostDisconnectedAt + HOST_GRACE_MS + 100);
      return;
    }

    if (sockets.length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + this.roomTtlMs);
      return;
    }
    await this.ctx.storage.deleteAll();
  }

  private async closeRoomImmediately(hostWs: WebSocket, reason: string): Promise<void> {
    const sockets = this.ctx.getWebSockets();
    const stored = await this.ctx.storage.get<RoomConfig>("config");
    const hostMeta = hostWs.deserializeAttachment() as PeerMeta | null;
    if (stored && hostMeta) await this.updatePresence(stored.game, hostMeta.peerId, false);

    await this.syncLobbyIndex(false);
    await this.syncActiveRoom(false);
    await this.ctx.storage.put("roomClosed", true);

    for (const peer of sockets) {
      if (peer === hostWs) continue;
      this.sendJson(peer, { type: "host_left", reason });
      try {
        peer.close(1000, reason);
      } catch {
        // ignore
      }
    }
    try {
      hostWs.close(1000, "Room closed");
    } catch {
      // ignore
    }
    await this.ctx.storage.deleteAll();
  }

  private async handleDisconnect(ws: WebSocket, isCleanClose = false): Promise<void> {
    const meta = ws.deserializeAttachment() as PeerMeta | null;
    if (!meta) return;

    const alreadyClosed = await this.ctx.storage.get<boolean>("roomClosed");
    if (alreadyClosed) return;

    const sockets = this.ctx.getWebSockets();
    const stored = await this.ctx.storage.get<RoomConfig>("config");
    if (stored) await this.updatePresence(stored.game, meta.peerId, false);
    if (meta.role === "host") {
      if (isCleanClose) {
        await this.closeRoomImmediately(ws, "Host left the room");
        return;
      }

      await this.syncLobbyIndex(false);
      const now = Date.now();
      await this.ctx.storage.put("hostDisconnectedAt", now);
      await this.ctx.storage.setAlarm(now + HOST_GRACE_MS);

      for (const peer of sockets) {
        if (peer === ws) continue;
        this.sendJson(peer, { type: "host_reconnecting", graceMs: HOST_GRACE_MS });
      }
    } else {
      const hostWs = this.findHost(sockets);
      if (hostWs) {
        this.sendJson(hostWs, {
          type: "peer_left",
          slot: meta.slot,
          peerId: meta.peerId,
        });
      }
      await this.refreshLobbyIfOpen();
    }
  }

  private findHost(sockets: WebSocket[]): WebSocket | null {
    for (const s of sockets) {
      const m = s.deserializeAttachment() as PeerMeta | null;
      if (m?.role === "host") return s;
    }
    return null;
  }

  private findBySlot(sockets: WebSocket[], slot: number): WebSocket | null {
    for (const s of sockets) {
      const m = s.deserializeAttachment() as PeerMeta | null;
      if (m?.slot === slot) return s;
    }
    return null;
  }

  private findByPeerId(sockets: WebSocket[], peerId: string): WebSocket | null {
    for (const s of sockets) {
      const m = s.deserializeAttachment() as PeerMeta | null;
      if (m?.peerId === peerId) return s;
    }
    return null;
  }

  private allocateSlot(sockets: WebSocket[]): number {
    const used = new Set<number>();
    for (const s of sockets) {
      const m = s.deserializeAttachment() as PeerMeta | null;
      if (m && m.slot > 0) used.add(m.slot);
    }
    for (let slot = 1; slot <= 254; slot++) {
      if (!used.has(slot)) return slot;
    }
    return -1;
  }

  private sendJson(ws: WebSocket, obj: unknown): void {
    try {
      ws.send(JSON.stringify(obj));
    } catch {
      // socket already closed
    }
  }
}
