import { DurableObject } from "cloudflare:workers";
import {
  ADMIN_CONFIG_DO_NAME,
  HOST_GRACE_MS,
  INVITE_TTL_MS,
  LOBBIES_MAX,
  LOBBY_REFRESH_MS,
  LOBBY_STALE_MS,
  MAX_PACKET_BYTES,
  PRESENCE_STALE_MS,
  ROOM_CODE_RE,
  getEffectiveConfig,
  jsonResponse,
  normalizeCode,
  normalizeGame,
  recordGameStat,
  resolvePolicyFromConfig,
  type ActiveRoomEntry,
  type AdminStats,
  type DynamicConfig,
  type Env,
  type LobbyEntry,
  type LobbyMeta,
  type PeerMeta,
  type PendingInvite,
  type RoomConfig,
} from "./config";
import {
  formatResetMessage,
  turnLimits,
  utcKeys,
  type TurnQuotaState,
} from "./turn";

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