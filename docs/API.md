# `room-relay` v2 API Reference

Game-agnostic room-code signaling, WebRTC ICE/TURN credential minting, open-lobby discovery, and optional per-game WebSocket binary relay hosted on Cloudflare Workers + SQLite Durable Objects.

For client resilience rules (keeping P2P alive on signaling drops, auto-reconnect, open-lobby keepalives), see [BEST_PRACTICES.md](./BEST_PRACTICES.md).

Base URL: `https://room-relay.<your-subdomain>.workers.dev`

---

## Game IDs & Room Codes

- **`:game`**: Lowercase identifier matching `/^[a-z0-9][a-z0-9_-]{0,31}$/` (e.g. `no-asteroids`, `sts2`). Rooms, open lobbies, and presence are strictly isolated per `:game`.
- **`:code`**: 5-character uppercase alphanumeric room code (excludes `0`, `O`, `1`, `I`). Validation accepts `/^[A-Za-z0-9]{4,10}$/` and normalizes to uppercase.

---

## Public REST Endpoints

### `GET /health`
Health check.
```json
{ "ok": true, "service": "room-relay", "version": 2 }
```

---

### `GET /api/v2/turn/status`
Public, read-only TURN status (no secrets exposed). Clients can use this to show maintenance/limit notices.
```json
{
  "turnEnabled": true,
  "turnConfigured": true,
  "turnPaused": false,
  "pauseReason": null,
  "resetAt": null,
  "message": null,
  "checkedAt": "2026-12-23T23:00:00.000Z"
}
```
Possible `pauseReason` values when `turnPaused: true`:
- `"bandwidth"` — Monthly egress threshold reached (resets at `resetAt`, 1st of next UTC month).
- `"mint_cap_daily"` — Daily credential-mint cap hit (resets at next UTC midnight).
- `"mint_cap_monthly"` — Monthly credential-mint cap hit (resets at 1st of next UTC month).
- `"manual"` — Paused manually from `/admin`.

---

### `GET /api/v2/:game/ice`
Returns STUN servers plus short-lived (4h) Cloudflare Calls TURN credentials if TURN is enabled for `:game`, configured on the Worker, and not paused. Otherwise gracefully falls back to public STUN.
```json
{
  "iceServers": [
    { "urls": "stun:stun.l.google.com:19302" },
    { "urls": "stun:stun.cloudflare.com:3478" }
  ],
  "turnEnabled": true,
  "turnPaused": false,
  "pauseReason": null,
  "resetAt": null,
  "message": null
}
```
If TURN is disabled for the game via `/admin`: `turnEnabled: false`, `pauseReason: "disabled_for_game"`.

---

### `POST /api/v2/:game/rooms`
Reserves a new room code. Server-side policy strictly controls `allowRelay` and caps `maxPlayers`.

Optional JSON body:
```json
{
  "maxPlayers": 8,
  "meta": { "mode": "coop" }
}
```
Response (`201 Created`):
```json
{
  "code": "K7P2X",
  "game": "no-asteroids",
  "wsUrl": "wss://room-relay.<your-subdomain>.workers.dev/ws/no-asteroids/K7P2X",
  "maxPlayers": 8,
  "allowRelay": false
}
```

---

### `GET /api/v2/:game/rooms/:code`
Checks whether a room currently has an active host.
```json
{
  "active": true,
  "code": "K7P2X",
  "game": "no-asteroids",
  "hostName": "Alice",
  "players": 2,
  "maxPlayers": 8,
  "allowRelay": false,
  "meta": {}
}
```

---

### `GET /api/v2/:game/lobbies`
Lists **only** rooms where the host explicitly enabled `set_open` (`open: true`), excluding full (`members >= max`) and stale (>10 min) entries.
```json
{
  "rows": [
    {
      "code": "K7P2X",
      "name": "Alice",
      "host": "76591234567890123",
      "day": 1,
      "left": 0,
      "members": 2,
      "max": 8,
      "lock": false,
      "lang": "en"
    }
  ],
  "capped": false
}
```

---

### `POST /api/v2/:game/invite`
Sends a short-lived room invite (2-minute TTL) to a friend's player ID. Delivered automatically on that player's next `/presence` call.
```json
{
  "toId": "76591234567890123",
  "fromId": "76599876543210987",
  "fromName": "Alice",
  "code": "K7P2X"
}
```
Response: `{ "ok": true }`

---

### `POST /api/v2/:game/presence`
Lightweight lookup of which friend IDs are currently connected to any room for `:game` (5-minute TTL updated on join, `ping`, and disconnect). Optionally pass `selfId` to mark yourself online and pop any pending invites in the same request.

Request:
```json
{ "ids": ["76591234567890123"], "selfId": "76599876543210987" }
```
Response:
```json
{
  "online": ["76591234567890123"],
  "invites": [
    { "code": "K7P2X", "fromId": "76599876543210987", "fromName": "Alice" }
  ]
}
```

---

## WebSocket Signaling Protocol

Connect to:
```
wss://<host>/ws/:game/:code?role=host|client&peerId=<id>&name=<displayName>
```
- `slot: 0` is always the host; clients are assigned `slot: 1..254`.
- Host has a **45-second grace window** on unexpected disconnect before clients receive `host_left`.
- Send `{ "type": "ping" }` every ~25 seconds while connected (keeps presence alive and prevents idle drops).

### Server → Client JSON Messages
- `room_ready`: `{ type, game, code, role, slot, peerId, maxPlayers, allowRelay }`
- `peer_joined` *(host only)*: `{ type, slot, peerId, name }`
- `peer_left` *(host only)*: `{ type, slot, peerId }`
- `host_reconnecting`: `{ type, graceMs }`
- `host_reconnected`: `{ type }`
- `host_left`: `{ type }`
- `pong`: `{ type, ts }`
- `error`: `{ type, message }`

### Client → Server JSON Messages
- `ping`: `{ "type": "ping" }`
- `signal` *(pass-through for SDP, ICE candidates, STUN endpoints, kick notices, etc.)*:
  - Client → Host: `{ "type": "signal", "toSlot": 0, ...payload }`
  - Host → Client: `{ "type": "signal", "toSlot": <slot>, ...payload }` (or `toPeerId`)
  - Server injects `fromSlot`, `fromPeerId`, `fromName`.
- `set_open` *(host only)*: `{ "type": "set_open", "open": true, "day": 1, "left": 0, "lock": false, "lang": "en" }`

### Optional Binary WebSocket Relay (when `allowRelay: true` for `:game`)
Max frame size: `65,536` bytes (`1`-byte slot header + payload).
- Client → Host: send `[0x00, ...payload]`; host receives `[clientSlot, ...payload]`.
- Host → Client: send `[targetSlot, ...payload]`; target client receives `[0x00, ...payload]`.
- Ignored server-side when `allowRelay: false`.

---

## Admin Endpoints (Bearer `ADMIN_TOKEN`)

Web UI: `GET /admin`

- `GET /api/v2/admin/config` — Read current game policies & global defaults.
- `PUT /api/v2/admin/config` — Save `{ policies, defaultMaxPlayers, roomTtlMs }` (`allowRelay`, `allowTurn`, `maxPlayers` per game).
- `DELETE /api/v2/admin/config` — Reset to built-in/env defaults.
- `GET /api/v2/admin/turn` — Read live TURN bandwidth usage, mint counters, and pause state.
- `POST /api/v2/admin/turn` — Body `{ "action": "pause" | "resume" | "refresh" }`.

---

## Worker Secrets & Env Vars

| Name | Type | Purpose |
|---|---|---|
| `ADMIN_TOKEN` | Secret | Protects `/api/v2/admin/*` and `/admin` |
| `TURN_KEY_ID` | Secret | Cloudflare Calls TURN Key ID |
| `TURN_API_TOKEN` | Secret | Cloudflare Calls TURN API Token |
| `CF_ACCOUNT_ID` | Secret | Cloudflare Account ID (for hourly GraphQL usage check) |
| `CF_ANALYTICS_TOKEN` | Secret | Read-only Account Analytics token |
| `TURN_LIMIT_GB` | Var | Monthly TURN auto-pause threshold (default: `800`) |
| `TURN_DAILY_MINT_CAP` | Var | Daily TURN credential mint cap (default: `100`) |
| `TURN_MONTHLY_MINT_CAP` | Var | Monthly TURN credential mint cap (default: `1500`) |
| `DEFAULT_MAX_PLAYERS` | Var | Default max players for unlisted games (default: `8`) |
| `ROOM_TTL_MS` | Var | Idle room cleanup TTL in ms (default: `21600000` / 6h) |
