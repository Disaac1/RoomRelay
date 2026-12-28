# RoomRelay

Monorepo for the shared `room-relay` Cloudflare Worker and game-specific room-relay mods.

## Structure

- [`Worker/`](./Worker) — Shared Cloudflare Worker (`room-relay`, Durable Objects SQLite-backed, deployed at `https://room-relay.disaac1.workers.dev`)
- [`shared/csharp/`](./shared/csharp) — Shared pure C# client (`RoomRelay.Client`) and xUnit test suite (`RoomRelay.Client.Tests`)
- [`docs/API.md`](./docs/API.md) — Room Relay v2 API contract
- [`docs/BEST_PRACTICES.md`](./docs/BEST_PRACTICES.md) — Client/server networking rules, reconnect patterns, and repo audit
- [`games/sts2/`](./games/sts2) — Slay the Spire 2 Harmony mod (`Sts2RoomRelay`) and modpack packager
- [`games/no-asteroids/`](./games/no-asteroids) — No Asteroids Electron mod (`resources/app/` loader, preload, WebRTC/relay shim, and install/uninstall scripts)
- [`games/bombanana/`](./games/bombanana) — BOMBANANA! BepInEx 6 (IL2CPP) mod (`UnityTransport` + `room-relay`, in-game username override)
- [`games/crack/`](./games/crack) — CRACK BepInEx 5 (Mono) mod (Mirror `KcpTransport` + `room-relay`, shared C# client, update checker)
- [`games/over-the-hill/`](./games/over-the-hill) — Helper scripts for *over the hill* (`set-username.bat`, `README_FRIENDS.txt`)

## Quick Commands

Use [`dev.ps1`](./dev.ps1) from the repo root:

```powershell
.\dev.ps1 worker-dev                        # Run Worker locally on http://localhost:8787
.\dev.ps1 worker-test                       # Typecheck + Vitest unit tests
.\dev.ps1 client-test                       # Run shared C# client xUnit tests
.\dev.ps1 worker-deploy                     # Typecheck -> test -> wrangler deploy -> smoke check
.\dev.ps1 smoke                             # Probe live /health and /api/v2/turn/status

.\dev.ps1 sts2-install                      # Build Release + install DLL/json (no zip, preserves config.json)
.\dev.ps1 sts2-pack                         # Package mod-only zip
.\dev.ps1 sts2-pack -IncludeInstalledMods   # Package mod + local & Steam Workshop mods
.\dev.ps1 sts2-publish                      # Pack + publish GitHub Release (sts2-v<ver>)

.\dev.ps1 na-install                        # Copy mod files directly (no zip, preserves room-relay.json)
.\dev.ps1 na-pack                           # Package NoAsteroids-RoomRelay-Mod.zip
.\dev.ps1 na-publish                        # Pack + publish GitHub Release (no-asteroids-v<ver>)

.\dev.ps1 bombanana-install                 # Build Release + install to BepInEx\plugins\BombananaRoomRelay
.\dev.ps1 bombanana-pack                    # Package BombananaRoomRelay-Mod.zip & Pack.zip
.\dev.ps1 bombanana-publish                 # Pack + publish GitHub Release (bombanana-v<ver>)

.\dev.ps1 crack-install                     # Build Release + install to BepInEx\plugins\CrackRoomRelay
.\dev.ps1 crack-pack                        # Package CrackRoomRelay-Mod.zip & Pack.zip
.\dev.ps1 crack-publish                     # Pack + publish GitHub Release (crack-v<ver>)
```

Override game paths with `-Sts2Dir` / `STS2_DIR` and `-NoAsteroidsDir` / `NO_ASTEROIDS_DIR`.
