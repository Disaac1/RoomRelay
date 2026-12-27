"use strict";

const path = require("node:path");
const { contextBridge, ipcRenderer } = require("electron");
const { createRoomCoopBridge } = require("./roomCoop.cjs");

const origPreloadArg = process.argv.find((a) => a.startsWith("--na-orig-preload="));
const origPreload = origPreloadArg
  ? origPreloadArg.slice("--na-orig-preload=".length)
  : path.resolve(__dirname, "..", "game.asar", "build", "electron", "preload.cjs");

const config = ipcRenderer.sendSync("coop:config") || {
  serverUrl: "https://room-relay.YOUR-SUBDOMAIN.workers.dev",
  game: "no-asteroids",
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ],
};

function showTurnPausedPopup(message) {
  if (typeof document === "undefined") return;
  const existing = document.getElementById("coop-relay-turn-popup");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "coop-relay-turn-popup";
  overlay.style.cssText = [
    "position:fixed",
    "inset:0",
    "z-index:99999",
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "background:rgba(0,0,0,0.65)",
    "font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
  ].join(";");

  const box = document.createElement("div");
  box.style.cssText = [
    "max-width:420px",
    "width:90%",
    "background:#171c26",
    "border:1px solid #eab308",
    "border-radius:10px",
    "padding:20px 22px",
    "color:#e6ebf5",
    "box-shadow:0 16px 40px rgba(0,0,0,0.6)",
  ].join(";");

  const title = document.createElement("div");
  title.textContent = "Direct Connection Failed";
  title.style.cssText = "font-size:15px;font-weight:700;color:#eab308;margin-bottom:8px;letter-spacing:0.04em;text-transform:uppercase;";

  const body = document.createElement("div");
  body.textContent = message || "Direct P2P connection failed and the TURN relay is currently at its limit.";
  body.style.cssText = "font-size:14px;line-height:1.45;margin-bottom:16px;color:#e6ebf5;";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "OK";
  btn.style.cssText = [
    "background:#eab308",
    "color:#111",
    "border:none",
    "border-radius:6px",
    "padding:8px 18px",
    "font-weight:700",
    "cursor:pointer",
    "float:right",
  ].join(";");
  btn.addEventListener("click", () => overlay.remove());

  box.append(title, body, btn);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

function showInvitePopup(inv) {
  if (typeof document === "undefined" || !inv || !inv.code) return;
  const existing = document.getElementById("coop-relay-invite-popup");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "coop-relay-invite-popup";
  overlay.style.cssText = [
    "position:fixed",
    "inset:0",
    "z-index:99999",
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "background:rgba(0,0,0,0.6)",
    "font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
  ].join(";");

  const box = document.createElement("div");
  box.style.cssText = [
    "max-width:380px",
    "width:90%",
    "background:#171c26",
    "border:1px solid #eab308",
    "border-radius:10px",
    "padding:20px 22px",
    "color:#e6ebf5",
    "box-shadow:0 16px 40px rgba(0,0,0,0.6)",
  ].join(";");

  const title = document.createElement("div");
  title.textContent = "Room Invite";
  title.style.cssText = "font-size:15px;font-weight:700;color:#eab308;margin-bottom:8px;letter-spacing:0.04em;text-transform:uppercase;";

  const body = document.createElement("div");
  body.textContent = `${inv.fromName || "A friend"} invited you to join room ${inv.code}.`;
  body.style.cssText = "font-size:14px;line-height:1.45;margin-bottom:16px;color:#e6ebf5;";

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;justify-content:flex-end;gap:10px;";

  const ignoreBtn = document.createElement("button");
  ignoreBtn.type = "button";
  ignoreBtn.textContent = "Ignore";
  ignoreBtn.style.cssText = [
    "background:#232b3b",
    "color:#e6ebf5",
    "border:1px solid #2a3242",
    "border-radius:6px",
    "padding:8px 14px",
    "font-weight:600",
    "cursor:pointer",
  ].join(";");
  ignoreBtn.addEventListener("click", () => overlay.remove());

  const joinBtn = document.createElement("button");
  joinBtn.type = "button";
  joinBtn.textContent = "Join";
  joinBtn.style.cssText = [
    "background:#eab308",
    "color:#111",
    "border:none",
    "border-radius:6px",
    "padding:8px 18px",
    "font-weight:700",
    "cursor:pointer",
  ].join(";");
  joinBtn.addEventListener("click", () => {
    overlay.remove();
    const codeInput = document.getElementById("coop-code");
    const nativeJoinBtn = document.querySelector("[data-coop='join']");
    if (codeInput && nativeJoinBtn) {
      codeInput.value = inv.code;
      codeInput.dispatchEvent(new Event("input", { bubbles: true }));
      nativeJoinBtn.click();
    } else {
      Promise.resolve(roomCoop.join(inv.code)).catch(() => {});
    }
  });

  actions.append(ignoreBtn, joinBtn);
  box.append(title, body, actions);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

const roomCoop = createRoomCoopBridge(
  config,
  (line) => {
    try {
      ipcRenderer.send("coop:log", String(line));
    } catch {
      // ignore
    }
  },
  (message) => showTurnPausedPopup(message),
  (inv) => showInvitePopup(inv),
);

const safeVoiceStub = {
  rate: () => 0,
  onChange: () => () => {},
  talk: () => {},
  decode: async () => null,
  onData: () => () => {},
};

const safeChatStub = {
  filter: async (text) => (typeof text === "string" ? text.slice(0, 400) : ""),
};

let coopExposed = false;
let voiceExposed = false;
let chatExposed = false;

function captureSteamName(origCoop) {
  if (!origCoop) return;
  try {
    if (typeof origCoop.status === "function") {
      Promise.resolve(origCoop.status())
        .then((s) => {
          if (s && s.name && roomCoop.__setSteamName) roomCoop.__setSteamName(s.name);
        })
        .catch(() => {});
    }
    if (typeof origCoop.onEvent === "function") {
      origCoop.onEvent((ev) => {
        if (ev && ev.type === "status" && ev.status && ev.status.name && roomCoop.__setSteamName) {
          roomCoop.__setSteamName(ev.status.name);
        }
      });
    }
  } catch {
    // Steam may not be running
  }
}

const origExpose = contextBridge.exposeInMainWorld.bind(contextBridge);
contextBridge.exposeInMainWorld = (worldName, api) => {
  if (worldName === "naCoop") {
    coopExposed = true;
    captureSteamName(api);
    return origExpose("naCoop", roomCoop);
  }
  if (worldName === "naVoice") {
    voiceExposed = true;
    const wrapped = {
      rate: () => {
        try {
          return api && typeof api.rate === "function" ? api.rate() : 0;
        } catch {
          return 0;
        }
      },
      onChange: (fn) => (api && typeof api.onChange === "function" ? api.onChange(fn) : () => {}),
      talk: (on) => {
        try {
          if (api && typeof api.talk === "function") api.talk(on);
        } catch {
          // ignore when Steam offline
        }
      },
      decode: async (data) => {
        try {
          return api && typeof api.decode === "function" ? await api.decode(data) : null;
        } catch {
          return null;
        }
      },
      onData: (fn) => (api && typeof api.onData === "function" ? api.onData(fn) : () => {}),
    };
    return origExpose("naVoice", wrapped);
  }
  if (worldName === "naChat") {
    chatExposed = true;
    const wrapped = {
      filter: async (text, addr) => {
        try {
          return api && typeof api.filter === "function"
            ? await api.filter(text, addr)
            : typeof text === "string" ? text.slice(0, 400) : "";
        } catch {
          return typeof text === "string" ? text.slice(0, 400) : "";
        }
      },
    };
    return origExpose("naChat", wrapped);
  }
  return origExpose(worldName, api);
};

require(origPreload);

// Guarantee globals are exposed even if the original preload skipped the Steam co-op block.
if (!coopExposed) origExpose("naCoop", roomCoop);
if (!voiceExposed) origExpose("naVoice", safeVoiceStub);
if (!chatExposed) origExpose("naChat", safeChatStub);

// Inject a native-looking Player Name input inside the Co-op modal.
function installNameInputObserver() {
  const INPUT_ID = "coop-relay-name";
  const WRAP_ID = "coop-relay-name-wrap";

  function mountIfNeeded() {
    const side = document.querySelector(".coop-side");
    if (!side) return;
    if (document.getElementById(WRAP_ID)) return;

    const wrap = document.createElement("div");
    wrap.id = WRAP_ID;
    wrap.style.cssText = "display:flex;flex-direction:column;gap:6px;margin-bottom:10px;";

    const label = document.createElement("label");
    label.htmlFor = INPUT_ID;
    label.textContent = "NAME";
    label.style.cssText = "font-size:11px;letter-spacing:0.12em;opacity:0.75;font-weight:700;";

    const input = document.createElement("input");
    input.id = INPUT_ID;
    input.type = "text";
    input.maxLength = 32;
    input.placeholder = "Miner";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.style.cssText = [
      "width:100%",
      "box-sizing:border-box",
      "padding:8px 10px",
      "border-radius:6px",
      "border:1px solid rgba(255,255,255,0.16)",
      "background:rgba(0,0,0,0.35)",
      "color:#fff",
      "font:inherit",
      "outline:none",
    ].join(";");

    Promise.resolve(roomCoop.status())
      .then((s) => {
        if (document.activeElement !== input && s && typeof s.name === "string") {
          input.value = s.name;
        }
      })
      .catch(() => {});

    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        input.blur();
      }
    });
    input.addEventListener("input", () => {
      if (roomCoop.__setPlayerName) roomCoop.__setPlayerName(input.value, false);
    });
    input.addEventListener("blur", () => {
      if (roomCoop.__setPlayerName) {
        input.value = roomCoop.__setPlayerName(input.value, true);
      }
    });

    wrap.appendChild(label);
    wrap.appendChild(input);
    side.insertBefore(wrap, side.firstChild);
  }

  function mountFriendButtons() {
    const seats = document.querySelectorAll(".coop-seats .seat:not(.me)");
    for (const seat of seats) {
      if (seat.querySelector(".coop-relay-star")) continue;
      const idEl = seat.querySelector("[data-id]");
      const whoEl = seat.querySelector(".who");
      const id = idEl ? idEl.getAttribute("data-id") : null;
      if (!id || !/^\d{17}$/.test(id) || !whoEl) continue;

      const isFriend = roomCoop.__isFriend && roomCoop.__isFriend(id);
      // Avoid duplicating the game's native "+" Add Friend button when not yet friends.
      if (!isFriend && seat.querySelector("[data-coop='befriend']")) continue;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "coop-relay-star";
      const updateStar = () => {
        const isF = roomCoop.__isFriend && roomCoop.__isFriend(id);
        btn.textContent = isF ? "★" : "☆";
        btn.title = isF ? "Unfriend" : "Mark as friend";
        btn.setAttribute("aria-label", btn.title);
        btn.style.color = isF ? "#f5b942" : "rgba(255,255,255,0.45)";
      };
      btn.style.cssText = [
        "background:none",
        "border:none",
        "cursor:pointer",
        "font-size:15px",
        "line-height:1",
        "padding:0 4px",
        "margin-left:auto",
      ].join(";");
      updateStar();
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        if (roomCoop.__toggleFriend) {
          roomCoop.__toggleFriend(id, whoEl.textContent || "Miner");
          updateStar();
        }
      });
      seat.appendChild(btn);
    }
  }

  const observer = new MutationObserver(() => {
    mountIfNeeded();
    mountFriendButtons();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  mountIfNeeded();
  mountFriendButtons();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", installNameInputObserver, { once: true });
  } else {
    installNameInputObserver();
  }
}
