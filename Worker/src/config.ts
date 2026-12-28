import type { RoomDurableObject } from "./roomDo";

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


export interface DynamicConfig {
  policies: Record<string, GamePolicy>;
  defaultMaxPlayers: number;
  roomTtlMs: number;
}

export interface GamePolicy {
  allowRelay: boolean;
  allowTurn: boolean;
  maxPlayers: number;
  latestVersion?: string;
  minVersion?: string;
  downloadUrl?: string;
  sha256?: string;
  releaseNotes?: string;
}

export interface RoomConfig {
  code: string;
  game: string;
  maxPlayers: number;
  allowRelay: boolean;
  meta: Record<string, string | number | boolean>;
}

export interface LobbyEntry {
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

export interface LobbyMeta {
  day: number;
  left: number;
  lock: boolean;
  lang?: string;
}

export interface PendingInvite {
  code: string;
  fromId: string;
  fromName: string;
  expiresAt: number;
}

export const LOBBIES_MAX = 50;
export const LOBBY_STALE_MS = 10 * 60 * 1000;
export const LOBBY_REFRESH_MS = 2 * 60 * 1000;
export const PRESENCE_STALE_MS = 5 * 60 * 1000;
export const INVITE_TTL_MS = 2 * 60 * 1000;

export interface PeerMeta {
  role: "host" | "client";
  slot: number; // 0 = host, 1..254 = client
  peerId: string;
  name: string;
}

export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // excludes 0, O, 1, I
export const CODE_LENGTH = 5;
export const MAX_PACKET_BYTES = 65_536; // 1-byte slot header + up to 64 KB payload
export const MAX_META_BYTES = 1_024;
export const HOST_GRACE_MS = 45_000;
export const GAME_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const ROOM_CODE_RE = /^[A-Za-z0-9]{4,10}$/;
export const ADMIN_CONFIG_DO_NAME = "__admin_config__";
export const ADMIN_CONFIG_CACHE_MS = 5_000;

export interface GameStatEntry {
  rooms: number;
  connects: number;
  errors: number;
  p2p?: number;
  relay?: number;
  relayBytes?: number;
  relayFrames?: number;
  lastSeen: string;
}

export interface AdminStats {
  games: Record<string, GameStatEntry>;
}

export interface ActiveRoomEntry {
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

export function recordGameStat(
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
export const DEFAULT_GAME_POLICIES: Record<string, Partial<GamePolicy>> = {
  sts2: { allowRelay: true, allowTurn: false, maxPlayers: 8 },
  "no-asteroids": { allowRelay: false, allowTurn: true, maxPlayers: 8 },
  crack: { allowRelay: true, allowTurn: false, maxPlayers: 8 },
};

export function clampPlayers(value: unknown, fallback: number): number {
  const n = Number(value);
  return Math.max(2, Math.min(254, Number.isFinite(n) ? Math.floor(n) : fallback));
}

export function getEnvBaseConfig(env: Env): DynamicConfig {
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

export function sanitizeDynamicConfig(raw: unknown, fallback: DynamicConfig): DynamicConfig {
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
      const safeSha256 = (v: unknown) => {
        const s = safeStr(v, 64)?.toLowerCase();
        return s && /^[a-f0-9]{64}$/.test(s) ? s : undefined;
      };
      policies[id] = {
        allowRelay: e.allowRelay === true,
        allowTurn: e.allowTurn !== false,
        maxPlayers: clampPlayers(e.maxPlayers ?? defaultMaxPlayers, defaultMaxPlayers),
        ...(safeStr(e.latestVersion, 32) ? { latestVersion: safeStr(e.latestVersion, 32) } : {}),
        ...(safeStr(e.minVersion, 32) ? { minVersion: safeStr(e.minVersion, 32) } : {}),
        ...(safeUrl(e.downloadUrl) ? { downloadUrl: safeUrl(e.downloadUrl) } : {}),
        ...(safeSha256(e.sha256) ? { sha256: safeSha256(e.sha256) } : {}),
        ...(safeStr(e.releaseNotes, 240) ? { releaseNotes: safeStr(e.releaseNotes, 240) } : {}),
      };
    }
  }
  return { policies, defaultMaxPlayers, roomTtlMs };
}

export async function getEffectiveConfig(env: Env, forceRefresh = false): Promise<DynamicConfig> {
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

export function resolvePolicyFromConfig(game: string, cfg: DynamicConfig): GamePolicy {
  const entry = cfg.policies[game];
  return {
    allowRelay: entry?.allowRelay === true,
    allowTurn: entry?.allowTurn !== false,
    maxPlayers: clampPlayers(entry?.maxPlayers ?? cfg.defaultMaxPlayers, cfg.defaultMaxPlayers),
    ...(entry?.latestVersion ? { latestVersion: entry.latestVersion } : {}),
    ...(entry?.minVersion ? { minVersion: entry.minVersion } : {}),
    ...(entry?.downloadUrl ? { downloadUrl: entry.downloadUrl } : {}),
    ...(entry?.sha256 ? { sha256: entry.sha256 } : {}),
    ...(entry?.releaseNotes ? { releaseNotes: entry.releaseNotes } : {}),
  };
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

export function checkAdminAuth(request: Request, env: Env): Response | null {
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

export function resolveGamePolicy(game: string, env: Env): GamePolicy {
  return resolvePolicyFromConfig(game, getEnvBaseConfig(env));
}

export function generateRoomCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function normalizeGame(raw: string): string | null {
  const game = raw.trim().toLowerCase();
  return GAME_ID_RE.test(game) ? game : null;
}

export function sanitizeMeta(raw: unknown): Record<string, string | number | boolean> {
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

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
    },
  });
}

export function setCachedDynamicConfig(v: { value: DynamicConfig; expiresAt: number } | null): void { cachedDynamicConfig = v; }
