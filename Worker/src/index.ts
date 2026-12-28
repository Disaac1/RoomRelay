import { ADMIN_HTML } from "./adminHtml";
import { HOME_HTML } from "./homeHtml";
import {
  ADMIN_CONFIG_CACHE_MS,
  ADMIN_CONFIG_DO_NAME,
  ROOM_CODE_RE,
  checkAdminAuth,
  generateRoomCode,
  getEffectiveConfig,
  getEnvBaseConfig,
  jsonResponse,
  normalizeCode,
  normalizeGame,
  recordGameStat,
  resolvePolicyFromConfig,
  sanitizeDynamicConfig,
  sanitizeMeta,
  setCachedDynamicConfig,
  type AdminStats,
  type DynamicConfig,
  type Env,
  type RoomConfig,
} from "./config";
import {
  DEFAULT_STUN_SERVERS,
  fetchIceServers,
  fetchTurnUsageBytes,
  formatResetMessage,
  turnLimits,
  turnStatusStub,
  type TurnQuotaState,
} from "./turn";
import { RoomDurableObject } from "./roomDo";

export type { Env } from "./config";
export { RoomDurableObject };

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
          sha256: p.sha256 ?? null,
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
        setCachedDynamicConfig({ value: clean, expiresAt: Date.now() + ADMIN_CONFIG_CACHE_MS });
        return jsonResponse({ source: "stored", ...clean });
      }

      if (request.method === "DELETE") {
        await stub.fetch(new Request("https://internal/admin-config", { method: "DELETE" }));
        const base = getEnvBaseConfig(env);
        setCachedDynamicConfig({ value: base, expiresAt: Date.now() + ADMIN_CONFIG_CACHE_MS });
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
        sha256: policy.sha256 ?? null,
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
