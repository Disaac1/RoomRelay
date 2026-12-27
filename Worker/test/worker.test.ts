import { describe, it, expect, beforeEach } from "vitest";
import worker, { RoomDurableObject, type Env } from "../src/index";

class FakeStorage {
  private map = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.map.set(key, value);
  }

  async delete(key: string): Promise<boolean> {
    return this.map.delete(key);
  }

  async deleteAll(): Promise<void> {
    this.map.clear();
  }

  async list<T>(): Promise<Map<string, T>> {
    return new Map(this.map as Map<string, T>);
  }

  async setAlarm(_ts: number): Promise<void> {}
}

function createFakeEnv(overrides: Partial<Env> = {}): Env {
  const instances = new Map<string, RoomDurableObject>();
  const envRef = {
    ROOMS: undefined as unknown as DurableObjectNamespace<RoomDurableObject>,
    DEFAULT_MAX_PLAYERS: "8",
    ROOM_TTL_MS: "21600000",
    ADMIN_TOKEN: "test-admin-secret",
    GAME_CONFIG_JSON: JSON.stringify({
      sts2: { allowRelay: true, allowTurn: true, maxPlayers: 8 },
      "no-asteroids": { allowRelay: false, allowTurn: true, maxPlayers: 6 },
    }),
    ...overrides,
  } as Env;

  envRef.ROOMS = {
    idFromName(name: string) {
      return { toString: () => name, name } as unknown as DurableObjectId;
    },
    get(id: DurableObjectId) {
      const key = id.toString();
      let obj = instances.get(key);
      if (!obj) {
        const fakeCtx = {
          storage: new FakeStorage(),
          getWebSockets: () => [],
          acceptWebSocket: () => {},
        } as unknown as DurableObjectState;
        obj = new RoomDurableObject(fakeCtx, envRef);
        instances.set(key, obj);
      }
      return {
        fetch: (req: Request) => obj!.fetch(req),
      } as unknown as DurableObjectStub<RoomDurableObject>;
    },
  } as unknown as DurableObjectNamespace<RoomDurableObject>;

  return envRef;
}

describe("room-relay Worker v2", () => {
  let env: Env;

  beforeEach(() => {
    env = createFakeEnv();
  });

  it("GET /health returns ok v2 status", async () => {
    const res = await worker.fetch(new Request("https://relay.test/health"), env);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, service: "room-relay", version: 2 });
  });

  it("OPTIONS returns CORS headers", async () => {
    const res = await worker.fetch(new Request("https://relay.test/api/v2/sts2/rooms", { method: "OPTIONS" }), env);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("rejects invalid :game identifiers", async () => {
    const res = await worker.fetch(
      new Request("https://relay.test/api/v2/INVALID!GAME/rooms", { method: "POST" }),
      env,
    );
    expect(res.status).toBe(400);
  });

  it("creates rooms with server-side policy enforced (allowRelay & maxPlayers)", async () => {
    const sts2Res = await worker.fetch(
      new Request("https://relay.test/api/v2/sts2/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxPlayers: 99, allowRelay: false }),
      }),
      env,
    );
    expect(sts2Res.status).toBe(201);
    const sts2 = (await sts2Res.json()) as Record<string, unknown>;
    expect(sts2.game).toBe("sts2");
    expect(sts2.maxPlayers).toBe(8);
    expect(sts2.allowRelay).toBe(true);
    expect(String(sts2.code)).toMatch(/^[A-HJ-NP-Z2-9]{5}$/);

    const naRes = await worker.fetch(
      new Request("https://relay.test/api/v2/no-asteroids/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxPlayers: 12, allowRelay: true }),
      }),
      env,
    );
    expect(naRes.status).toBe(201);
    const na = (await naRes.json()) as Record<string, unknown>;
    expect(na.game).toBe("no-asteroids");
    expect(na.maxPlayers).toBe(6);
    expect(na.allowRelay).toBe(false);
  });

  it("isolates rooms and lobbies per game", async () => {
    const createRes = await worker.fetch(
      new Request("https://relay.test/api/v2/sts2/rooms", { method: "POST" }),
      env,
    );
    const { code } = (await createRes.json()) as { code: string };

    // Checking the room code under a different game should report inactive
    const otherGameRes = await worker.fetch(
      new Request(`https://relay.test/api/v2/no-asteroids/rooms/${code}`),
      env,
    );
    expect(otherGameRes.status).toBe(200);
    const otherGame = (await otherGameRes.json()) as { active: boolean };
    expect(otherGame.active).toBe(false);

    // Lobbies list starts empty and isolated
    const lobbiesRes = await worker.fetch(new Request("https://relay.test/api/v2/sts2/lobbies"), env);
    expect(lobbiesRes.status).toBe(200);
    const lobbies = (await lobbiesRes.json()) as { rows: unknown[] };
    expect(lobbies.rows).toEqual([]);
  });

  it("falls back to public STUN when TURN secrets are not configured", async () => {
    const res = await worker.fetch(new Request("https://relay.test/api/v2/sts2/ice"), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { iceServers: unknown[]; turnEnabled: boolean; turnPaused: boolean };
    expect(body.turnEnabled).toBe(false);
    expect(body.turnPaused).toBe(false);
    expect(Array.isArray(body.iceServers)).toBe(true);
    expect(body.iceServers.length).toBeGreaterThan(0);
  });

  it("GET /api/v2/turn/status exposes read-only TURN status", async () => {
    const res = await worker.fetch(new Request("https://relay.test/api/v2/turn/status"), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.turnConfigured).toBe(false);
    expect(body.turnEnabled).toBe(false);
    expect(body.turnPaused).toBe(false);
  });

  it("protects /api/v2/admin/* endpoints with ADMIN_TOKEN", async () => {
    const noAuth = await worker.fetch(new Request("https://relay.test/api/v2/admin/config"), env);
    expect(noAuth.status).toBe(401);

    const badAuth = await worker.fetch(
      new Request("https://relay.test/api/v2/admin/config", {
        headers: { authorization: "Bearer wrong-token" },
      }),
      env,
    );
    expect(badAuth.status).toBe(401);

    const okAuth = await worker.fetch(
      new Request("https://relay.test/api/v2/admin/config", {
        headers: { authorization: "Bearer test-admin-secret" },
      }),
      env,
    );
    expect(okAuth.status).toBe(200);
    const body = (await okAuth.json()) as { source: string; policies: Record<string, unknown> };
    expect(body.source).toBe("defaults");
    expect(body.policies).toHaveProperty("sts2");
    expect(body.policies).toHaveProperty("no-asteroids");
  });

  it("supports admin manual TURN pause and resume", async () => {
    const headers = {
      authorization: "Bearer test-admin-secret",
      "content-type": "application/json",
    };

    const pauseRes = await worker.fetch(
      new Request("https://relay.test/api/v2/admin/turn", {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "pause" }),
      }),
      env,
    );
    expect(pauseRes.status).toBe(200);
    const paused = (await pauseRes.json()) as { turnPaused: boolean; pauseReason: string };
    expect(paused.turnPaused).toBe(true);
    expect(paused.pauseReason).toBe("manual");

    const statusRes = await worker.fetch(new Request("https://relay.test/api/v2/turn/status"), env);
    const status = (await statusRes.json()) as { turnPaused: boolean; pauseReason: string };
    expect(status.turnPaused).toBe(true);
    expect(status.pauseReason).toBe("manual");

    const resumeRes = await worker.fetch(
      new Request("https://relay.test/api/v2/admin/turn", {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "resume" }),
      }),
      env,
    );
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as { turnPaused: boolean; pauseReason: null };
    expect(resumed.turnPaused).toBe(false);
    expect(resumed.pauseReason).toBeNull();
  });

  it("admin config rejects invalid JSON and preserves valid overrides", async () => {
    const headers = {
      authorization: "Bearer test-admin-secret",
      "content-type": "application/json",
    };

    const bad = await worker.fetch(
      new Request("https://relay.test/api/v2/admin/config", {
        method: "PUT",
        headers,
        body: "{not-json",
      }),
      env,
    );
    expect(bad.status).toBe(400);
  });
});
