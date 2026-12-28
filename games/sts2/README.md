# STS2 Room Relay

Join **Slay the Spire 2** co-op via **direct IP** or **short room codes** without Steam lobbies or port forwarding.

## Architecture

1. **Direct IP (`ip:port`)** — Connects straight to the host using STS2's built-in ENet transport.
2. **Room Code (`K7QM`)**:
   - Host & client discover their public `IP:port` via **free public STUN** (`stun.l.google.com:19302`, `stun.cloudflare.com:3478`).
   - Both exchange endpoints over the **Cloudflare Worker + Durable Object** signaling WebSocket.
   - Both attempt **direct UDP hole punching** first.
   - If hole punching fails (symmetric NAT / CGNAT), traffic seamlessly falls back to **binary WebSocket relay** through the same Worker (1-byte slot header, zero base64 overhead).

## 1. Deploy the Cloudflare Worker (Free Tier)

```bash
cd worker
npm install
npm run typecheck
npx wrangler login
npm run deploy
```

Note the deployed URL (e.g. `https://sts2-room-relay.<subdomain>.workers.dev`).

`wrangler.toml` already uses `new_sqlite_classes`, which is required for Durable Objects on the **Cloudflare Workers Free tier**.

### Endpoints

- `GET /health` — health check
- `POST /api/rooms` — creates a unique 5-character room code (`{ code, wsUrl }`)
- `GET /ws/:code?role=host|client&peerId=...&name=...` — signaling + binary relay WebSocket

## 2. Build the STS2 Mod

Requires the **.NET 9 SDK** (`winget install Microsoft.DotNet.SDK.9`).

```bash
cd mod
dotnet build -c Release
```

Copy `mod/bin/Release/Sts2RoomRelay.dll` and `mod/bin/Release/mod_manifest.json` into:

```text
<Slay the Spire 2>/mods/Sts2RoomRelay/
```

On first launch the mod creates `<Slay the Spire 2>/mods/Sts2RoomRelay/config.json`. Set `RelayServerUrl` to your deployed Cloudflare Worker URL.

## Current Status

- **Cloudflare Worker (`worker/`):** Complete signaling, room code allocation, and binary WebSocket relay fallback.
- **Mod Networking (`mod/Net/`):** Complete STUN client, WebSocket signaling/relay client, UDP hole puncher, and `LocalTunnelBridge` (localhost ENet UDP ↔ P2P UDP / WS relay).
- **Mod UI (`mod/Patches/MultiplayerMenuPatch.cs`):** Harmony hook scaffold on `NMultiplayerSubmenu._Ready` ready for Godot host/join UI controls wired to STS2's `ENetHost` / `ENetClient`.
