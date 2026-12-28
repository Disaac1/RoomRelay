"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const electron = require("electron");

const appDir = __dirname;
const resourcesDir = path.resolve(appDir, "..");
const gameDir = path.resolve(resourcesDir, "..");
const gameAsarPath = path.join(resourcesDir, "game.asar");
const defaultAsarPath = path.join(resourcesDir, "app.asar");
const asarPath = fs.existsSync(gameAsarPath) ? gameAsarPath : defaultAsarPath;
const asarMain = path.join(asarPath, "build", "electron", "main.cjs");
const modPreload = path.join(appDir, "modPreload.cjs");
const configPath = path.join(gameDir, "room-relay.json");
const logPath = path.join(gameDir, "room-relay.log");

function log(line) {
  const msg = `[${new Date().toISOString()}] ${line}\n`;
  try {
    fs.appendFileSync(logPath, msg, "utf8");
  } catch {
    // ignore log write errors
  }
  console.log("[room-relay]", line);
}

const DEFAULT_CONFIG = {
  serverUrl: "https://room-relay.YOUR-SUBDOMAIN.workers.dev",
  game: "no-asteroids",
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ],
};

function loadConfig() {
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_CONFIG };
    return {
      serverUrl: typeof parsed.serverUrl === "string" && parsed.serverUrl.trim()
        ? parsed.serverUrl.trim().replace(/\/+$/, "")
        : DEFAULT_CONFIG.serverUrl,
      game: typeof parsed.game === "string" && /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(parsed.game.trim())
        ? parsed.game.trim().toLowerCase()
        : DEFAULT_CONFIG.game,
      iceServers: Array.isArray(parsed.iceServers) && parsed.iceServers.length > 0
        ? parsed.iceServers
        : DEFAULT_CONFIG.iceServers,
      forceTurn: parsed.forceTurn === true,
    };
  } catch (err) {
    log(`Using default config: ${err && err.message ? err.message : err}`);
    return { ...DEFAULT_CONFIG };
  }
}

// Keep app.getAppPath() pointing at the ASAR so main.cjs resolves all bundled assets/scripts normally.
const origGetAppPath = electron.app.getAppPath.bind(electron.app);
electron.app.getAppPath = () => asarPath;

// Optional multi-instance override for local co-op testing (set NA_MULTI_INSTANCE=1).
if (process.env.NA_MULTI_INSTANCE === "1") {
  electron.app.requestSingleInstanceLock = () => true;
  log("Multi-instance mode enabled (NA_MULTI_INSTANCE=1)");
}

// Expose room-relay config synchronously to the preload script.
const origIpcOn = electron.ipcMain.on.bind(electron.ipcMain);
const origIpcHandle = electron.ipcMain.handle.bind(electron.ipcMain);

origIpcOn("coop:config", (event) => {
  event.returnValue = loadConfig();
});

origIpcOn("coop:log", (_event, line) => {
  if (typeof line === "string" && line.length > 0) {
    log(`coop: ${line.slice(0, 600)}`);
  }
});

// Always report co-op enabled even when Steam is not running.
electron.ipcMain.on = (channel, listener) => {
  if (channel === "coop:enabled") {
    return origIpcOn(channel, (event, ...args) => {
      try {
        listener(event, ...args);
      } catch {
        // ignore original error
      }
      event.returnValue = true;
    });
  }
  return origIpcOn(channel, listener);
};

// Gracefully fall back for voice/chat IPC if Steam isn't running.
electron.ipcMain.handle = (channel, listener) => {
  if (channel === "voice:decode") {
    return origIpcHandle(channel, async (event, ...args) => {
      try {
        return await listener(event, ...args);
      } catch {
        return null;
      }
    });
  }
  if (channel === "chat:filter") {
    return origIpcHandle(channel, async (event, text, ...args) => {
      try {
        return await listener(event, text, ...args);
      } catch {
        return typeof text === "string" ? text.slice(0, 400) : "";
      }
    });
  }
  return origIpcHandle(channel, listener);
};

function patchOptions(options, kind) {
  if (options && options.webPreferences && typeof options.webPreferences.preload === "string") {
    const targetPreload = path.normalize(options.webPreferences.preload);
    if (targetPreload.toLowerCase().endsWith(path.join("build", "electron", "preload.cjs").toLowerCase())) {
      log(`Injecting modPreload.cjs into ${kind} (orig: ${targetPreload})`);
      const nextPrefs = {
        ...options.webPreferences,
        sandbox: false,
        preload: modPreload,
        additionalArguments: [
          ...(Array.isArray(options.webPreferences.additionalArguments) ? options.webPreferences.additionalArguments : []),
          `--na-orig-preload=${targetPreload}`,
        ],
      };
      return { ...options, webPreferences: nextPrefs };
    }
  }
  return options;
}

const OrigBrowserWindow = electron.BrowserWindow;
class PatchedBrowserWindow extends OrigBrowserWindow {
  constructor(options) {
    super(patchOptions(options, "BrowserWindow"));
  }
}
Object.setPrototypeOf(PatchedBrowserWindow, OrigBrowserWindow);

const OrigWebContentsView = electron.WebContentsView;
const PatchedWebContentsView = OrigWebContentsView
  ? class PatchedWebContentsView extends OrigWebContentsView {
      constructor(options) {
        super(patchOptions(options, "WebContentsView"));
      }
    }
  : OrigWebContentsView;
if (OrigWebContentsView) Object.setPrototypeOf(PatchedWebContentsView, OrigWebContentsView);

const patchedElectron = new Proxy(electron, {
  get(target, prop, receiver) {
    if (prop === "BrowserWindow") return PatchedBrowserWindow;
    if (prop === "WebContentsView" && PatchedWebContentsView) return PatchedWebContentsView;
    return Reflect.get(target, prop, receiver);
  },
});

const origModuleLoad = Module._load;
Module._load = function (request) {
  if (request === "electron") {
    return patchedElectron;
  }
  return origModuleLoad.apply(this, arguments);
};

log(`Mod loader active. Loading ${asarMain} (orig appPath: ${origGetAppPath()})`);
require(asarMain);
