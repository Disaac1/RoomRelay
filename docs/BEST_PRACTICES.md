# RoomRelay Networking Best Practices

Companion guide to [API.md](./API.md). Every game mod using `room-relay` **must** follow these rules so long sessions survive Cloudflare edge recycles, brief ISP blips, and NAT resets without kicking players.

---

## Core Principle: Decouple Signaling from Gameplay

The Cloudflare Worker WebSocket is the **signaling channel** (room codes, STUN/ICE exchange, open-lobby discovery, and optional fallback relay). Once two peers establish **Direct P2P** (UDP hole-punch or WebRTC DataChannel), gameplay traffic flows directly between them.

> **Never tear down a healthy Direct P2P connection just because the signaling WebSocket dropped.**

---

## Mandatory Rules for Every Client Mod

### 1. Never Kill Active P2P on `peer_left`
When the host receives `{ "type": "peer_left", "slot": N }` from the Worker:
- **If the peer is on `DirectP2P`:** **Do not** dispose their UDP socket or WebRTC `RTCPeerConnection`. Log it and let the game's own transport timeout (Mirror/KCP, UnityTransport, WebRTC DataChannel `onclose`) decide whether the player actually left.
- **If the peer is on `WebSocketRelay` only:** Dispose the relay `PeerBridge` immediately (since there is no direct path left).

### 2. Never Kick Guests on Signaling `socket.onclose`
When a client's signaling WebSocket closes unexpectedly:
- **Do not** call `cleanupSession()` / `ReturnToMenu()` if `DirectP2P` is active.
- Only treat `{ "type": "host_left" }` (sent after the Worker's 45s host-disconnect grace window) or a genuine game-transport disconnect as the host leaving.

### 3. Always Auto-Reconnect the Signaling WebSocket
Both **host** and **client** must automatically reconnect on unexpected WebSocket close (not manual leave/dispose):
- Save the last connection parameters (`serverUrl`, `roomCode`, `role`, `peerId`, `name`).
- Reconnect with capped exponential backoff: `1s → 2s → 4s → 8s → 15s` (capped at `15s`).
- Guard against concurrent reconnect loops (e.g. `Interlocked.CompareExchange` / boolean flag) and stop cleanly on manual disconnect or disposal.
- Do **not** dispose active `DirectP2P` sockets while reconnecting.

### 4. Re-publish Open Lobbies on Host Reconnect
If the host enabled a public lobby (`set_open: true`):
- Store `isPublicLobby` (and any `day` / `left` / `lock` / `lang` metadata) locally on the host.
- Immediately after a successful WebSocket reconnect, re-send `{ "type": "set_open", "open": true, ... }`.
- Server-side, the Worker refreshes `updatedAt` on host `ping` (throttled to every 2 minutes) so open lobbies never fall off `LOBBY_STALE_MS` (10 min) during active sessions.

### 5. Keepalive Ping Every ~25 Seconds
- Send `{ "type": "ping" }` every **25 seconds** while connected.
- Keeps presence alive (`/presence`, 5 min TTL), refreshes open-lobby listings, and reduces idle NAT/proxy drops.

### 6. Clean Intentional Disconnect
When the user intentionally leaves or quits:
- Set a `_manualDisconnect` / `_disposing` flag **before** closing the WebSocket so the reconnect loop never fires.
- If **host**, send `{ "type": "close_room" }` before closing so clients get `host_left` immediately instead of waiting 45s.

### 7. UI & Input Rules (Unity / Electron Mods)
- **Unique Peer IDs:** Generate a unique per-instance ID (avoid relying solely on SteamID, since cracked/emulator configs often share the same default SteamID).
- **Display Name Override:** Always allow setting a custom display name on both host and join menus **before** spawning into the session.
- **Connection Badge:** Surface whether the session is **`P2P`** or **`RELAY`** somewhere visible (e.g. Players panel / overlay).
- **Input System Check:** On Unity 6 games, verify whether Legacy `Input` or `Unity.InputSystem` (`Keyboard.current`) is active before binding hotkeys.
- **Bundled JSON:** Prefer the game's already-bundled serializer (e.g. `Newtonsoft.Json` in Unity Mono) to avoid shipping extra dependency DLLs.

---

## Worker-Side Rules

- `alarm()` must **never** expire a room while `sockets.length > 0` (always reschedule `Date.now() + roomTtlMs`).
- Host `ping` must refresh the open-lobby index (`syncLobbyIndex`) if `isOpen === true`, throttled (e.g. `LOBBY_REFRESH_MS = 2 min`) to avoid unnecessary Durable Object writes.
- Always run `.\dev.ps1 worker-test` before deploying (`.\dev.ps1 worker-deploy`).

---

## Reference Audit (Current Repo Status)

| Project | `peer_left` keeps P2P alive | Guest WS drop keeps P2P alive | WS auto-reconnect | Re-sends `set_open` on reconnect |
|---|---|---|---|---|
| **Worker** (`Worker/`) | N/A | N/A | N/A | ✅ Live (refreshes on host `ping` every 2 min) |
| **Shared C# Client** (`shared/csharp/RoomRelay.Client/`) | ✅ Fixed | ✅ Fixed | ✅ Infinite backoff (`1s→15s`) | ✅ Fixed |
| **CRACK** (`games/crack/`) | ✅ Uses shared client | ✅ Uses shared client | ✅ Uses shared client | ✅ Uses shared client |
| **BOMBANANA!** (`games/bombanana/`) | ✅ Uses shared client | ✅ Uses shared client | ✅ Uses shared client | ✅ Uses shared client |
| **Slay the Spire 2** (`games/sts2/`) | ✅ Uses shared client | ✅ Uses shared client | ✅ Uses shared client | ✅ Uses shared client |
| **No Asteroids** (`games/no-asteroids/`) | ⚠️ WebRTC DataChannel owns lifetime | ✅ Fixed | ⚠️ Host only (WebRTC stays live for guest) | ⚠️ Verify on host reconnect |

All C# mods share [`shared/csharp/RoomRelay.Client/`](../shared/csharp/RoomRelay.Client) (covered by [`shared/csharp/RoomRelay.Client.Tests/`](../shared/csharp/RoomRelay.Client.Tests)) so future networking fixes apply to every C# game at once.
