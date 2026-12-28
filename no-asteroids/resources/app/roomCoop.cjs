"use strict";

const MAX_PLAYERS = 8;
const MAX_FRAME_BYTES = 49152;
const JOIN_TIMEOUT_MS = 25000;
const PING_INTERVAL_MS = 25000;
const ROOM_CODE_RE = /^[A-Z0-9]{4,10}$/;
const NAME_STORAGE_KEY = "na_room_relay_name";
const ID_STORAGE_KEY = "na_room_relay_id";
const FRIENDS_STORAGE_KEY = "na_room_relay_friends";
const MAX_NAME_LEN = 32;
const LOCAL_ID_RE = /^\d{17}$/;

function makeLocalId() {
  try {
    const stored = globalThis.localStorage?.getItem(ID_STORAGE_KEY);
    if (stored && LOCAL_ID_RE.test(stored)) return stored;
  } catch {}
  // Persistent 17-digit numeric ID so the game's native Add Friend / Crew Wallet "FRIENDS" policy work Steam-free.
  let digits = "7659";
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    const buf = new Uint8Array(13);
    globalThis.crypto.getRandomValues(buf);
    for (let i = 0; i < 13; i++) digits += String(buf[i] % 10);
  } else {
    for (let i = 0; i < 13; i++) digits += String(Math.floor(Math.random() * 10));
  }
  try {
    globalThis.localStorage?.setItem(ID_STORAGE_KEY, digits);
  } catch {}
  return digits;
}

function readStoredFriends() {
  try {
    const raw = globalThis.localStorage?.getItem(FRIENDS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
  return {};
  }
}

function writeStoredFriends(map) {
  try {
    globalThis.localStorage?.setItem(FRIENDS_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function cleanPlayerName(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, MAX_NAME_LEN).trim();
}

function readStoredName() {
  try {
    return cleanPlayerName(globalThis.localStorage?.getItem(NAME_STORAGE_KEY) || "");
  } catch {
    return "";
  }
}

function writeStoredName(name) {
  try {
    if (name) globalThis.localStorage?.setItem(NAME_STORAGE_KEY, name);
    else globalThis.localStorage?.removeItem(NAME_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function makeUuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function toUint8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return new Uint8Array(input);
}

function createRoomCoopBridge(config, logFn, onTurnPaused, onInvite) {
  const log = (msg) => {
    try {
      if (typeof logFn === "function") logFn(msg);
    } catch {}
  };
  let turnPauseMessage = null;
  let turnPopupShown = false;
  const serverUrl = String(config?.serverUrl || "").trim().replace(/\/+$/, "");
  const game = String(config?.game || "no-asteroids").trim().toLowerCase();
  const defaultIceServers = Array.isArray(config?.iceServers) && config.iceServers.length > 0
    ? config.iceServers
    : [{ urls: "stun:stun.l.google.com:19302" }];
  let sessionIceServers = defaultIceServers;
  const forceTurnOnly = config?.forceTurn === true;

  async function refreshIceServers() {
    try {
      const res = await fetch(`${serverUrl}/api/v2/${encodeURIComponent(game)}/ice`);
      if (!res.ok) {
        log(`ICE config HTTP ${res.status}; using local fallback`);
        sessionIceServers = defaultIceServers;
        return;
      }
      const data = await res.json();
      if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
        sessionIceServers = data.iceServers;
        turnPauseMessage = data.turnPaused && data.message ? String(data.message) : null;
        turnPopupShown = false;
        log(`Loaded ICE servers (turnEnabled=${Boolean(data.turnEnabled)}, turnPaused=${Boolean(data.turnPaused)}, forceTurn=${forceTurnOnly}, count=${data.iceServers.length})`);
        if (turnPauseMessage) {
          log(`TURN paused: ${turnPauseMessage}`);
        }
      }
    } catch (err) {
      log(`ICE config fetch failed: ${err?.message || err}; using local fallback`);
      sessionIceServers = defaultIceServers;
    }
  }

  const localId = makeLocalId();
  let storedFriends = readStoredFriends();
  let customName = readStoredName();
  let steamName = "";
  let rev = 1;
  let storageOffline = false;
  let ws = null;
  let pingTimer = null;
  let manualClose = false;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let activeHostCode = "";
  let activeHostWsUrl = "";
  let allowRelay = false;
  let locked = false;
  let isOpen = false;
  let openMeta = { day: 1, left: 0, lang: "" };
  let mySlot = -1;
  let hostPeerId = "";

  /** @type {Map<string, string>} */
  const banned = new Map();
  /** @type {Set<(event: any) => void>} */
  const listeners = new Set();
  /** @type {Map<string, PeerEntry>} */
  const peersById = new Map();
  /** @type {Map<number, string>} */
  const peerIdBySlot = new Map();

  function resolvedName() {
    return customName || steamName || cleanPlayerName(config?.playerName) || "Miner";
  }

  let status = {
    role: "offline",
    transport: null,
    id: localId,
    name: resolvedName(),
    host: "",
    code: "",
    peers: [],
    steam: true,
    rev,
  };

  function kickedList() {
    if (banned.size === 0) return undefined;
    return [...banned].reverse().map(([id, name]) => ({ id, name }));
  }

  async function friendsList() {
    const entries = Object.entries(storedFriends).filter(([id]) => LOCAL_ID_RE.test(id));
    if (entries.length === 0) return [];
    let onlineSet = new Set();
    try {
      if (serverUrl && !serverUrl.includes("YOUR-SUBDOMAIN")) {
        const res = await fetch(`${serverUrl}/api/v2/${encodeURIComponent(game)}/presence`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: entries.map(([id]) => id), selfId: localId }),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.online)) onlineSet = new Set(data.online);
          if (Array.isArray(data?.invites) && typeof onInvite === "function") {
            for (const inv of data.invites) {
              if (inv && inv.code && inv.code !== status.code) {
                log(`Received invite from ${inv.fromName || "Miner"} to ${inv.code}`);
                try {
                  onInvite(inv);
                } catch {}
              }
            }
          }
        }
      }
    } catch {
      // fall back to local status
    }
    const out = [];
    for (const [id, entry] of entries) {
      const peer = peersById.get(id);
      const name = cleanPlayerName(peer?.name || entry?.name) || "Miner";
      const state = peer ? "game" : onlineSet.has(id) ? "online" : "offline";
      out.push({ id, name, state });
    }
    return out;
  }

  function addFriend(id, nameHint) {
    if (typeof id !== "string" || !LOCAL_ID_RE.test(id) || id === localId) return false;
    const peer = peersById.get(id);
    const name = cleanPlayerName(nameHint || peer?.name || storedFriends[id]?.name) || "Miner";
    storedFriends = { ...storedFriends, [id]: { id, name } };
    writeStoredFriends(storedFriends);
    setStatus({});
    return true;
  }

  function removeFriend(id) {
    if (!id || !(id in storedFriends)) return false;
    const next = { ...storedFriends };
    delete next[id];
    storedFriends = next;
    writeStoredFriends(storedFriends);
    setStatus({});
    return true;
  }

  function toggleFriend(id, nameHint) {
    if (typeof id !== "string" || !LOCAL_ID_RE.test(id) || id === localId) return false;
    if (id in storedFriends) {
      removeFriend(id);
      return false;
    }
    addFriend(id, nameHint);
    return true;
  }

  function setSteamName(raw) {
    const cleaned = cleanPlayerName(raw);
    if (!cleaned || cleaned === steamName) return;
    steamName = cleaned;
    if (!customName && cleaned !== status.name) {
      setStatus({ name: cleaned });
    }
  }

  function setPlayerName(raw, commit = true) {
    const cleaned = cleanPlayerName(raw);
    customName = cleaned;
    writeStoredName(cleaned);
    const next = resolvedName();
    if (commit && next !== status.name) {
      setStatus({ name: next });
    } else if (!commit) {
      status = { ...status, name: next };
    }
    return next;
  }

  function emit(event) {
    for (const fn of listeners) {
      try {
        fn(event);
      } catch (err) {
        console.warn("[room-relay] listener error:", err);
      }
    }
  }

  function setStatus(patch) {
    rev += 1;
    status = { ...status, ...patch, rev };
    emit({ type: "status", status });
    return status;
  }

  function activePeersList() {
    const out = [];
    for (const p of peersById.values()) {
      if (p.open || (allowRelay && p.relayReady)) {
        out.push({ id: p.id, name: p.name });
      }
    }
    return out;
  }

  function syncPeers() {
    setStatus({ peers: activePeersList(), waiting: false });
  }

  function sendJson(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  function closePeer(peerId) {
    const entry = peersById.get(peerId);
    if (!entry) return;
    peersById.delete(peerId);
    if (entry.slot > 0) peerIdBySlot.delete(entry.slot);
    try {
      entry.reliable?.close();
    } catch {}
    try {
      entry.unreliable?.close();
    } catch {}
    try {
      entry.pc?.close();
    } catch {}
  }

  function cleanupSession(reason) {
    manualClose = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempts = 0;
    activeHostCode = "";
    activeHostWsUrl = "";
    banned.clear();
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    const oldWs = ws;
    ws = null;
    if (oldWs) {
      try {
        oldWs.onclose = null;
        oldWs.onerror = null;
        oldWs.onmessage = null;
        oldWs.close(1000, reason || "leave");
      } catch {}
    }
    for (const id of [...peersById.keys()]) {
      closePeer(id);
    }
    peerIdBySlot.clear();
    allowRelay = false;
    isOpen = false;
    mySlot = -1;
    hostPeerId = "";
  }

  function ensureServerConfigured() {
    if (!serverUrl || serverUrl.includes("YOUR-SUBDOMAIN")) {
      throw new Error("coop:invalid");
    }
  }

  function toWsUrl(httpUrl, pathAndQuery) {
    const wsBase = httpUrl.startsWith("https://")
      ? "wss://" + httpUrl.slice("https://".length)
      : httpUrl.startsWith("http://")
        ? "ws://" + httpUrl.slice("http://".length)
        : httpUrl;
    return `${wsBase}${pathAndQuery}`;
  }

  function attachDataChannel(entry, channel, kind) {
    channel.binaryType = "arraybuffer";
    if (kind === "reliable") entry.reliable = channel;
    else entry.unreliable = channel;

    channel.onopen = () => {
      if (kind === "reliable") {
        entry.open = true;
        syncPeers();
        entry.onReady?.();
      }
    };
    channel.onclose = () => {
      if (kind === "reliable" && entry.open) {
        entry.open = false;
        if (status.role === "guest" && entry.id === hostPeerId) {
          cleanupSession("hostLeft");
          setStatus({ role: "offline", transport: null, host: "", code: "", peers: [], error: "coop:hostLeft" });
        } else {
          closePeer(entry.id);
          syncPeers();
        }
      }
    };
    channel.onmessage = (ev) => {
      const data = toUint8(ev.data);
      if (data.byteLength > 0 && data.byteLength <= MAX_FRAME_BYTES) {
        emit({ type: "data", from: entry.id, data });
      }
    };
  }

  function createPeerEntry(peerId, slot, name, isHostSide, onReady) {
    const pc = new RTCPeerConnection({
      iceServers: sessionIceServers,
      ...(forceTurnOnly ? { iceTransportPolicy: "relay" } : {}),
    });
    const entry = {
      id: peerId,
      slot,
      name: name || "Miner",
      pc,
      reliable: null,
      unreliable: null,
      open: false,
      relayReady: false,
      onReady: onReady || null,
    };

    peersById.set(peerId, entry);
    if (slot > 0) peerIdBySlot.set(slot, peerId);

    pc.onicecandidate = (ev) => {
      if (!ev.candidate) return;
      const typMatch = /\btyp\s+(\w+)/.exec(ev.candidate.candidate || "");
      if (typMatch) log(`ICE candidate (${peerId}): ${typMatch[1]}`);
      sendJson({
        type: "signal",
        toSlot: isHostSide ? slot : 0,
        kind: "candidate",
        candidate: ev.candidate,
      });
    };

    async function logSelectedRoute() {
      try {
        const stats = await pc.getStats();
        let activePair = null;
        for (const report of stats.values()) {
          if (report.type === "transport" && report.selectedCandidatePairId) {
            activePair = stats.get(report.selectedCandidatePairId);
            break;
          }
        }
        if (!activePair) {
          for (const report of stats.values()) {
            if (report.type === "candidate-pair" && report.state === "succeeded" && report.nominated) {
              activePair = report;
              break;
            }
          }
        }
        if (!activePair) return;
        const local = stats.get(activePair.localCandidateId);
        const remote = stats.get(activePair.remoteCandidateId);
        const lType = local?.candidateType || "unknown";
        const rType = remote?.candidateType || "unknown";
        const isRelay = lType === "relay" || rType === "relay";
        const mode = isRelay ? "TURN RELAY" : "DIRECT P2P";
        log(`Active ICE route (${peerId}): local=${lType} <-> remote=${rType} [${mode}]`);
      } catch (err) {
        log(`getStats failed (${peerId}): ${err?.message || err}`);
      }
    }

    pc.oniceconnectionstatechange = () => {
      const st = pc.iceConnectionState;
      log(`ICE state (${peerId}): ${st}`);
      if (st === "connected" || st === "completed") {
        void logSelectedRoute();
      }
      if (st === "failed" && turnPauseMessage && !turnPopupShown) {
        turnPopupShown = true;
        try {
          if (typeof onTurnPaused === "function") onTurnPaused(turnPauseMessage);
        } catch {}
      }
      if (st === "failed" || st === "disconnected") {
        if (allowRelay && ws && ws.readyState === WebSocket.OPEN) {
          entry.relayReady = true;
          syncPeers();
          entry.onReady?.();
        }
      }
      if (st === "closed" && entry.open) {
        entry.open = false;
        if (status.role === "guest" && entry.id === hostPeerId) {
          cleanupSession("hostLeft");
          setStatus({ role: "offline", transport: null, host: "", code: "", peers: [], error: "coop:hostLeft" });
        } else {
          closePeer(entry.id);
          syncPeers();
        }
      }
    };

    if (isHostSide) {
      const reliable = pc.createDataChannel("reliable", { ordered: true });
      const unreliable = pc.createDataChannel("unreliable", { ordered: false, maxRetransmits: 0 });
      attachDataChannel(entry, reliable, "reliable");
      attachDataChannel(entry, unreliable, "unreliable");
    } else {
      pc.ondatachannel = (ev) => {
        if (ev.channel.label === "reliable") {
          attachDataChannel(entry, ev.channel, "reliable");
        } else if (ev.channel.label === "unreliable") {
          attachDataChannel(entry, ev.channel, "unreliable");
        }
      };
    }

    return entry;
  }

  async function handleHostSignal(msg) {
    const slot = msg.fromSlot;
    const peerId = msg.fromPeerId;
    if (!slot || !peerId) return;
    const entry = peersById.get(peerId);
    if (!entry) return;

    if (msg.kind === "answer" && msg.sdp) {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
    } else if (msg.kind === "candidate" && msg.candidate) {
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
      } catch (err) {
        console.warn("[room-relay] addIceCandidate (host):", err);
      }
    }
  }

  async function handleGuestSignal(msg, resolveJoin) {
    if (msg.kind === "kicked") {
      log(`Kicked by host from room ${status.code}`);
      cleanupSession("kicked");
      setStatus({ role: "offline", transport: null, host: "", code: "", peers: [], error: "coop:kicked", waiting: false });
      return;
    }
    const fromId = msg.fromPeerId || "host";
    if (!hostPeerId) hostPeerId = fromId;
    let entry = peersById.get(hostPeerId);
    if (!entry) {
      entry = createPeerEntry(hostPeerId, 0, msg.fromName || "Host", false, resolveJoin);
      setStatus({ host: hostPeerId });
    }

    if (msg.kind === "offer" && msg.sdp) {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      sendJson({ type: "signal", toSlot: 0, kind: "answer", sdp: answer });
    } else if (msg.kind === "candidate" && msg.candidate) {
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
      } catch (err) {
        console.warn("[room-relay] addIceCandidate (guest):", err);
      }
    }
  }

  function startPing() {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      sendJson({ type: "ping" });
    }, PING_INTERVAL_MS);
  }

  function handleBinaryRelay(arrayBuffer) {
    if (!allowRelay) return;
    const view = new Uint8Array(arrayBuffer);
    if (view.byteLength < 2 || view.byteLength > MAX_FRAME_BYTES + 1) return;
    const fromSlot = view[0];
    const payload = view.slice(1);
    const fromId = status.role === "host" ? peerIdBySlot.get(fromSlot) : hostPeerId;
    if (fromId) {
      emit({ type: "data", from: fromId, data: payload });
    }
  }

  function scheduleHostReconnect() {
    if (manualClose || !activeHostWsUrl || reconnectAttempts >= 5) {
      if (!manualClose && ws === null) {
        log("Host signaling WS reconnect exhausted");
      }
      return;
    }
    reconnectAttempts += 1;
    const delayMs = Math.min(10000, reconnectAttempts * 2000);
    log(`Host signaling WS dropped; reconnecting attempt ${reconnectAttempts}/5 in ${delayMs}ms`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (manualClose || status.role !== "host" || !activeHostWsUrl) return;
      const wsUrl = `${activeHostWsUrl}?role=host&peerId=${encodeURIComponent(localId)}&name=${encodeURIComponent(status.name)}`;
      const socket = new WebSocket(wsUrl);
      socket.binaryType = "arraybuffer";
      ws = socket;
      attachHostSocketHandlers(socket, () => {
        reconnectAttempts = 0;
        log(`Host signaling WS reconnected to room ${activeHostCode}`);
        if (isOpen) {
          sendJson({
            type: "set_open",
            open: true,
            day: openMeta.day,
            left: openMeta.left,
            lang: openMeta.lang,
            lock: locked,
          });
        }
      }, () => {});
    }, delayMs);
  }

  function attachHostSocketHandlers(socket, onReady, onFail) {
    socket.onmessage = async (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        handleBinaryRelay(ev.data);
        return;
      }
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "room_ready") {
        mySlot = msg.slot ?? 0;
        allowRelay = msg.allowRelay === true;
        startPing();
        onReady();
      } else if (msg.type === "peer_joined") {
        if (banned.has(msg.peerId)) {
          log(`Rejected banned peer ${msg.peerId}`);
          sendJson({ type: "signal", toSlot: msg.slot, kind: "kicked" });
          return;
        }
        if (locked || peersById.size >= MAX_PLAYERS - 1) return;
        log(`Peer joining: ${msg.name || "Miner"} (${msg.peerId}, slot ${msg.slot})`);
        const entry = createPeerEntry(msg.peerId, msg.slot, msg.name, true);
        try {
          const offer = await entry.pc.createOffer();
          await entry.pc.setLocalDescription(offer);
          sendJson({ type: "signal", toSlot: msg.slot, kind: "offer", sdp: offer });
        } catch (err) {
          log(`createOffer failed (${msg.peerId}): ${err?.message || err}`);
          closePeer(msg.peerId);
        }
      } else if (msg.type === "signal") {
        await handleHostSignal(msg);
      } else if (msg.type === "peer_left") {
        log(`Peer left: ${msg.peerId}`);
        if (msg.peerId && peersById.has(msg.peerId)) {
          closePeer(msg.peerId);
          syncPeers();
        }
      }
    };

    socket.onerror = () => {
      log("Host signaling WS error");
      onFail(new Error("coop:closed"));
    };
    socket.onclose = (ev) => {
      log(`Host signaling WS closed (code ${ev?.code}, reason: ${ev?.reason || "none"})`);
      if (ws === socket) {
        ws = null;
        if (!manualClose && status.role === "host") {
          scheduleHostReconnect();
        }
      }
    };
  }

  async function host() {
    if (storageOffline) throw new Error("coop:closed");
    ensureServerConfigured();
    cleanupSession("new host");
    manualClose = false;

    const createUrl = `${serverUrl}/api/v2/${encodeURIComponent(game)}/rooms`;
    log(`Hosting room via ${createUrl}`);
    await refreshIceServers();
    let res;
    try {
      res = await fetch(createUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxPlayers: MAX_PLAYERS }),
      });
    } catch (err) {
      log(`Room create fetch failed: ${err?.message || err}`);
      throw new Error("coop:closed");
    }
    if (!res.ok) {
      log(`Room create HTTP ${res.status}`);
      throw new Error(res.status === 429 ? "coop:busy" : "coop:closed");
    }
    const created = await res.json();
    const code = String(created.code || "").trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code) || !created.wsUrl) {
      log("Invalid room create response from Worker");
      throw new Error("coop:invalid");
    }
    allowRelay = created.allowRelay === true;
    activeHostCode = code;
    activeHostWsUrl = created.wsUrl;
    log(`Room created: ${code} (allowRelay=${allowRelay})`);

    const wsUrl = `${created.wsUrl}?role=host&peerId=${encodeURIComponent(localId)}&name=${encodeURIComponent(status.name)}`;
    const socket = new WebSocket(wsUrl);
    socket.binaryType = "arraybuffer";
    ws = socket;

    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(() => {
        log("Host WS room_ready timeout");
        cleanupSession("timeout");
        done(reject, new Error("coop:timeout"));
      }, JOIN_TIMEOUT_MS);

      attachHostSocketHandlers(socket, () => done(resolve), (err) => done(reject, err));
    });

    return setStatus({
      role: "host",
      transport: "steam",
      id: localId,
      host: localId,
      code,
      peers: [],
      kicked: kickedList(),
      open: false,
      error: undefined,
      waiting: false,
      held: undefined,
      steam: true,
    });
  }

  async function join(rawCode) {
    if (storageOffline) throw new Error("coop:closed");
    ensureServerConfigured();
    if (typeof rawCode !== "string") throw new Error("coop:invalid");
    const code = rawCode.trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code)) throw new Error("coop:invalid");

    cleanupSession("new join");
    manualClose = false;

    // Pre-check status so HTTP 404/403 map cleanly to coop:* errors.
    log(`Joining room ${code} via ${serverUrl}`);
    await refreshIceServers();
    let statusRes;
    try {
      statusRes = await fetch(`${serverUrl}/api/v2/${encodeURIComponent(game)}/rooms/${encodeURIComponent(code)}`);
    } catch (err) {
      log(`Join status fetch failed (${code}): ${err?.message || err}`);
      throw new Error("coop:closed");
    }
    if (!statusRes.ok) {
      log(`Join status HTTP ${statusRes.status} (${code})`);
      throw new Error("coop:closed");
    }
    const info = await statusRes.json();
    if (!info || !info.active) {
      throw new Error("coop:closed");
    }
    if (info.maxPlayers && info.players >= info.maxPlayers) {
      throw new Error("coop:full");
    }

    const wsUrl = toWsUrl(
      serverUrl,
      `/ws/${encodeURIComponent(game)}/${encodeURIComponent(code)}?role=client&peerId=${encodeURIComponent(localId)}&name=${encodeURIComponent(status.name)}`,
    );

    setStatus({
      role: "guest",
      transport: "steam",
      id: localId,
      host: "",
      code,
      peers: [],
      error: undefined,
      waiting: true,
      steam: true,
    });

    const socket = new WebSocket(wsUrl);
    socket.binaryType = "arraybuffer";
    ws = socket;

    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };

      const timer = setTimeout(() => {
        cleanupSession("timeout");
        setStatus({ role: "offline", transport: null, host: "", code: "", peers: [], error: "coop:timeout", waiting: false });
        done(reject, new Error("coop:timeout"));
      }, JOIN_TIMEOUT_MS);

      socket.onmessage = async (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          handleBinaryRelay(ev.data);
          return;
        }
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === "room_ready") {
          mySlot = msg.slot ?? -1;
          allowRelay = msg.allowRelay === true;
          startPing();
        } else if (msg.type === "signal") {
          await handleGuestSignal(msg, () => done(resolve));
        } else if (msg.type === "host_left") {
          cleanupSession("hostLeft");
          setStatus({ role: "offline", transport: null, host: "", code: "", peers: [], error: "coop:hostLeft", waiting: false });
          done(reject, new Error("coop:hostLeft"));
        } else if (msg.type === "host_reconnecting") {
          setStatus({ waiting: true });
        } else if (msg.type === "host_reconnected") {
          setStatus({ waiting: false });
        }
      };

      socket.onerror = () => {
        done(reject, new Error("coop:closed"));
      };
      socket.onclose = () => {
        if (ws === socket) {
          if (status.role === "guest" && status.transport === "webrtc") {
            log("Signaling WS closed while on WebRTC P2P; keeping peer connection alive");
            ws = null;
            if (pingTimer) {
              clearInterval(pingTimer);
              pingTimer = null;
            }
            return;
          }
          cleanupSession("socket closed");
          setStatus({ role: "offline", transport: null, host: "", code: "", peers: [], error: "coop:hostLeft", waiting: false });
        }
        done(reject, new Error("coop:closed"));
      };
    });

    return status;
  }

  async function send(to, data, reliable) {
    const entry = peersById.get(to);
    if (!entry) return;
    const bytes = toUint8(data);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_FRAME_BYTES) return;

    const channel = reliable ? entry.reliable : entry.unreliable;
    if (channel && channel.readyState === "open") {
      channel.send(bytes);
      return;
    }

    if (allowRelay && ws && ws.readyState === WebSocket.OPEN) {
      const framed = new Uint8Array(bytes.byteLength + 1);
      framed[0] = status.role === "host" ? entry.slot : 0;
      framed.set(bytes, 1);
      ws.send(framed);
    }
  }

  // Send one lightweight presence ping on startup so friends see you online immediately.
  if (serverUrl && !serverUrl.includes("YOUR-SUBDOMAIN")) {
    const presenceUrl = `${serverUrl}/api/v2/${encodeURIComponent(game)}/presence`;
    fetch(presenceUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [], selfId: localId }),
    }).catch(() => {});

    if (typeof globalThis.addEventListener === "function") {
      globalThis.addEventListener("beforeunload", () => {
        try {
          const payload = JSON.stringify({ ids: [], selfId: localId, online: false });
          if (globalThis.navigator && typeof globalThis.navigator.sendBeacon === "function") {
            const blob = new Blob([payload], { type: "application/json" });
            globalThis.navigator.sendBeacon(presenceUrl, blob);
          } else {
            fetch(presenceUrl, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: payload,
              keepalive: true,
            }).catch(() => {});
          }
        } catch {}
      });
    }
  }

  return {
    note: () => {},
    status: async () => status,
    storageOffline: async (offline) => {
      storageOffline = offline === true;
      if (storageOffline) {
        cleanupSession("storage offline");
        setStatus({ role: "offline", transport: null, host: "", code: "", peers: [], waiting: false });
      }
    },
    host: () => host(),
    join: (code) => join(code),
    invite: async () => false,
    leave: async () => {
      cleanupSession("leave");
      return setStatus({
        role: "offline",
        transport: null,
        host: "",
        code: "",
        peers: [],
        error: undefined,
        waiting: false,
        held: undefined,
      });
    },
    hold: async () => {
      cleanupSession("hold");
      return setStatus({
        role: "offline",
        transport: null,
        host: "",
        code: "",
        peers: [],
        held: true,
      });
    },
    send,
    friends: async () => friendsList(),
    faces: async () => ({}),
    inviteFriend: async (id) => {
      if (status.role !== "host" || !status.code || typeof id !== "string" || !LOCAL_ID_RE.test(id)) {
        return false;
      }
      if (banned.delete(id)) {
        setStatus({ kicked: kickedList() });
      }
      try {
        ensureServerConfigured();
        const res = await fetch(`${serverUrl}/api/v2/${encodeURIComponent(game)}/invite`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            toId: id,
            fromId: localId,
            fromName: status.name,
            code: status.code,
          }),
        });
        log(`Invited friend ${id} to ${status.code} (HTTP ${res.status})`);
        return res.ok;
      } catch (err) {
        log(`Invite failed for ${id}: ${err?.message || err}`);
        return false;
      }
    },
    befriend: async (id) => addFriend(id),
    lobbies: async () => {
      try {
        ensureServerConfigured();
        const res = await fetch(`${serverUrl}/api/v2/${encodeURIComponent(game)}/lobbies`);
        if (!res.ok) return { rows: [], capped: false };
        const data = await res.json();
        const rows = Array.isArray(data?.rows) ? data.rows : [];
  return {
          rows: rows.filter((r) => r && r.code && r.code !== status.code),
          capped: data?.capped === true,
        };
      } catch {
  return { rows: [], capped: false };
      }
    },
    setOpen: async (open, day, left, lang) => {
      const next = open === true;
      isOpen = next;
      openMeta = {
        day: Number(day) || 1,
        left: Number(left) || 0,
        lang: typeof lang === "string" ? lang : "",
      };
      if (status.role === "host") {
        sendJson({
          type: "set_open",
          open: next,
          day: openMeta.day,
          left: openMeta.left,
          lang: openMeta.lang,
          lock: locked,
        });
      }
      return next !== !!status.open ? setStatus({ open: next }) : status;
    },
    setLock: async (lock) => {
      locked = lock === true;
      if (status.role === "host" && isOpen) {
        sendJson({
          type: "set_open",
          open: true,
          day: openMeta.day,
          left: openMeta.left,
          lang: openMeta.lang,
          lock: locked,
        });
      }
      return status;
    },
    kick: async (id) => {
      if (status.role === "host" && typeof id === "string") {
        const entry = peersById.get(id);
        const name = cleanPlayerName(entry?.name) || "Miner";
        banned.set(id, name);
        if (entry && entry.slot > 0) {
          sendJson({ type: "signal", toSlot: entry.slot, kind: "kicked" });
        }
        log(`Kicked and banned ${name} (${id})`);
        closePeer(id);
        setStatus({ peers: activePeersList(), kicked: kickedList(), waiting: false });
      }
    },
    unkick: async (id) => {
      if (status.role === "host" && typeof id === "string" && banned.delete(id)) {
        log(`Unbanned ${id}`);
        return setStatus({ kicked: kickedList() });
      }
      return status;
    },
    onEvent: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    __setSteamName: setSteamName,
    __setPlayerName: setPlayerName,
    __addFriend: addFriend,
    __removeFriend: removeFriend,
    __toggleFriend: toggleFriend,
    __isFriend: (id) => Boolean(id && id in storedFriends),
  };
}

module.exports = { createRoomCoopBridge, cleanPlayerName };
