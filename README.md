# RoomRelay

Monorepo for the shared `room-relay` Cloudflare Worker and game-specific room-relay mods.

## Structure

- [`Worker/`](./Worker) — Shared Cloudflare Worker (`room-relay`, Durable Objects SQLite-backed, deployed at `https://room-relay.disaac1.workers.dev`)
- [`docs/API.md`](./docs/API.md) — Room Relay v2 API contract
- [`docs/BEST_PRACTICES.md`](./docs/BEST_PRACTICES.md) — Client/server networking rules, reconnect patterns, and repo audit
- [`sts2/`](./sts2) — Slay the Spire 2 Harmony mod (`Sts2RoomRelay`) and modpack packager
- [`no-asteroids/`](./no-asteroids) — No Asteroids Electron mod (`resources/app/` loader, preload, WebRTC/relay shim, and install/uninstall scripts)
- [`bombanana/`](./bombanana) — BOMBANANA! BepInEx 6 (IL2CPP) mod (`UnityTransport` + `room-relay`, in-game username override)
- [`crack/`](./crack) — CRACK BepInEx 5 (Mono) mod (Mirror `KcpTransport` + `room-relay`, F8 overlay, username/ID override)
- [`over-the-hill/`](./over-the-hill) — Helper scripts for *over the hill* (`set-username.bat`, `README_FRIENDS.txt`)

## Quick Commands

Use [`dev.ps1`](./dev.ps1) from the repo root:

```powershell
.\dev.ps1 worker-dev                        # Run Worker locally on http://localhost:8787
.\dev.ps1 worker-test                       # Typecheck + Vitest unit tests
.\dev.ps1 worker-deploy                     # Typecheck -> test -> wrangler deploy -> smoke check
.\dev.ps1 smoke                             # Probe live /health and /api/v2/turn/status

.\dev.ps1 sts2-install                      # Build Release + install DLL/json (no zip, preserves config.json)
.\dev.ps1 sts2-pack                         # Package mod-only zip
.\dev.ps1 sts2-pack -IncludeInstalledMods   # Package mod + local & Steam Workshop mods

.\dev.ps1 na-install                        # Copy mod files directly (no zip, preserves room-relay.json)
.\dev.ps1 na-pack                           # Package NoAsteroids-RoomRelay-Mod.zip

.\dev.ps1 bombanana-install                 # Build Release + install to BepInEx\plugins\BombananaRoomRelay
.\dev.ps1 bombanana-pack                    # Package BombananaRoomRelay-Mod.zip

.\dev.ps1 crack-install                     # Build Release + install to BepInEx\plugins\CrackRoomRelay
.\dev.ps1 crack-pack                        # Package CrackRoomRelay-Mod.zip
```

Override game paths with `-Sts2Dir` / `STS2_DIR` and `-NoAsteroidsDir` / `NO_ASTEROIDS_DIR`.
