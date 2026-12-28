export const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>room-relay Admin</title>
<style>
  :root {
    --bg: #0f1218;
    --panel: #171c26;
    --border: #2a3242;
    --text: #e6ebf5;
    --muted: #8b96ad;
    --accent: #eab308;
    --accent-hover: #facc15;
    --green: #22c55e;
    --red: #ef4444;
    --input: #0c0f15;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    padding: 32px 16px;
  }
  .wrap { max-width: 760px; margin: 0 auto; }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 24px;
    gap: 12px;
    flex-wrap: wrap;
  }
  h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
  .badge {
    font-size: 12px;
    color: var(--accent);
    border: 1px solid rgba(234,179,8,0.4);
    background: rgba(234,179,8,0.08);
    padding: 3px 8px;
    border-radius: 999px;
    margin-left: 8px;
    vertical-align: middle;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 20px;
    margin-bottom: 16px;
  }
  .card h2 {
    margin: 0 0 14px;
    font-size: 14px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  input[type="text"], input[type="password"], input[type="number"] {
    background: var(--input);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 10px;
    font-size: 14px;
    outline: none;
  }
  input:focus { border-color: var(--accent); }
  button {
    background: #232b3b;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 14px;
    font-size: 14px;
    cursor: pointer;
    font-weight: 500;
  }
  button:hover { border-color: var(--muted); }
  button.primary {
    background: var(--accent);
    color: #111;
    border-color: var(--accent);
    font-weight: 600;
  }
  button.primary:hover { background: var(--accent-hover); }
  button.danger {
    background: transparent;
    color: var(--red);
    border-color: rgba(239,68,68,0.35);
    padding: 6px 10px;
  }
  button.danger:hover { background: rgba(239,68,68,0.12); }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  label.field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
  table { width: 100%; border-collapse: collapse; }
  th, td {
    text-align: left;
    padding: 10px 8px;
    border-bottom: 1px solid var(--border);
    font-size: 14px;
  }
  th { color: var(--muted); font-weight: 500; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
  tr:last-child td { border-bottom: none; }
  .game-id { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-weight: 600; }
  .switch {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    user-select: none;
  }
  .switch input { width: 16px; height: 16px; accent-color: var(--green); cursor: pointer; }
  .status {
    font-size: 13px;
    margin-top: 12px;
    min-height: 20px;
  }
  .status.ok { color: var(--green); }
  .status.err { color: var(--red); }
  .hidden { display: none; }
  .hint { font-size: 12px; color: var(--muted); margin-top: 8px; }
  .spacer { flex: 1; }
  @media (max-width: 560px) { .grid2 { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div><h1>room-relay<span class="badge">v2 admin</span></h1></div>
    <div class="row">
      <button id="refreshBtn" class="hidden" type="button">Refresh</button>
      <button id="logoutBtn" class="hidden" type="button">Lock</button>
    </div>
  </header>

  <section id="loginCard" class="card">
    <h2>Admin Token Required</h2>
    <form id="loginForm" class="row">
      <input id="tokenInput" type="password" placeholder="Enter ADMIN_TOKEN" style="flex:1;min-width:220px" autocomplete="off" required />
      <button class="primary" type="submit">Unlock</button>
    </form>
    <p class="hint">Set this secret once with <code>npx wrangler secret put ADMIN_TOKEN</code>. Stored only in this tab's <code>sessionStorage</code>.</p>
    <div id="loginStatus" class="status"></div>
  </section>

  <main id="adminApp" class="hidden">
    <section class="card">
      <h2>Game Policies</h2>
      <table>
        <thead>
          <tr>
            <th>Game ID</th>
            <th>WS Relay</th>
            <th>TURN</th>
            <th>Max Players</th>
            <th></th>
          </tr>
        </thead>
        <tbody id="gamesBody"></tbody>
      </table>
      <form id="addGameForm" class="row" style="margin-top:16px">
        <input id="newGameId" type="text" placeholder="new-game-id (a-z, 0-9, -, _)" style="flex:1;min-width:160px" pattern="[a-z0-9][a-z0-9_-]{0,31}" required />
        <label class="switch" title="Worker WebSocket binary relay (for non-WebRTC games like StS2)"><input id="newGameRelay" type="checkbox" /> WS Relay</label>
        <label class="switch" title="Cloudflare Calls TURN fallback for WebRTC games"><input id="newGameTurn" type="checkbox" checked /> TURN</label>
        <input id="newGameMax" type="number" min="2" max="254" value="8" style="width:90px" />
        <button type="submit">+ Add Game</button>
      </form>
      <p class="hint" style="margin-top:12px">
        <strong>WS Relay</strong> routes raw binary packets through the Worker WebSocket (100k req/day free tier) — used by non-WebRTC games like <code>sts2</code>.<br />
        <strong>TURN</strong> mints short-lived Cloudflare Calls TURN credentials (1 TB/mo free tier, auto-pauses at 800 GB) — used by WebRTC games like <code>no-asteroids</code> when direct P2P is blocked by NAT.
      </p>
    </section>

    <section class="card">
      <div class="row" style="margin-bottom:12px">
        <h2 style="margin:0">TURN Usage &amp; Status</h2>
        <span id="turnBadge" class="badge" style="margin-left:0">Loading...</span>
        <span class="spacer"></span>
        <button id="turnRefreshBtn" type="button">Check Usage Now</button>
        <button id="turnToggleBtn" type="button">Pause TURN</button>
      </div>
      <div style="margin-bottom:12px">
        <div class="row" style="font-size:13px;margin-bottom:6px">
          <span>Bandwidth (this month)</span>
          <span class="spacer"></span>
          <span id="turnBwText">—</span>
        </div>
        <div style="height:8px;background:var(--input);border:1px solid var(--border);border-radius:999px;overflow:hidden">
          <div id="turnBwBar" style="height:100%;width:0%;background:var(--green);transition:width 0.25s"></div>
        </div>
      </div>
      <div class="grid2" style="font-size:13px">
        <div>Mints today: <strong id="turnMintsDay">—</strong></div>
        <div>Mints this month: <strong id="turnMintsMonth">—</strong></div>
      </div>
      <p id="turnMeta" class="hint" style="margin-top:10px"></p>
      <div id="turnStatus" class="status"></div>
    </section>

    <section class="card">
      <div class="row" style="margin-bottom:12px">
        <h2 style="margin:0">Activity &amp; Suggested Games</h2>
        <span class="spacer"></span>
        <button id="statsRefreshBtn" type="button">Refresh Stats</button>
        <button id="statsClearBtn" type="button">Clear</button>
      </div>
      <div id="suggestedBox" class="hidden" style="margin-bottom:14px;padding:10px 12px;border:1px solid rgba(234,179,8,0.45);background:rgba(234,179,8,0.08);border-radius:8px">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.05em;color:var(--accent);margin-bottom:8px;font-weight:600">Unlisted Games Detected — Add to Policies?</div>
        <div id="suggestedList" class="row"></div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Game ID</th>
            <th>Rooms</th>
            <th>Connects</th>
            <th>Errors</th>
            <th>Last Seen</th>
          </tr>
        </thead>
        <tbody id="statsBody">
          <tr><td colspan="5" style="color:var(--muted)">No activity recorded yet.</td></tr>
        </tbody>
      </table>
      <div id="statsStatus" class="status"></div>
    </section>

    <section class="card">
      <h2>Release Versions (Update Checks)</h2>
      <p class="hint" style="margin-top:0;margin-bottom:12px">Clients check <code>GET /api/v2/&lt;game&gt;/version</code> on launch. Set <strong>Min</strong> above an old version to mark an update as required.</p>
      <div id="versionsList" style="display:flex;flex-direction:column;gap:12px"></div>
    </section>

    <section class="card">
      <h2>Global Defaults</h2>
      <div class="grid2">
        <label class="field">
          Default Max Players (for unlisted games)
          <input id="defaultMaxPlayers" type="number" min="2" max="254" value="8" />
        </label>
        <label class="field">
          Room TTL (hours)
          <input id="roomTtlHours" type="number" min="0.1" max="168" step="0.5" value="6" />
        </label>
      </div>
      <div class="row" style="margin-top:18px">
        <button id="saveBtn" class="primary" type="button">Save Changes</button>
        <button id="resetBtn" type="button">Reset to Env Defaults</button>
        <span class="spacer"></span>
      </div>
      <div id="appStatus" class="status"></div>
      <p class="hint">Changes take effect immediately across all rooms with no redeploy. Unlisted games default to <strong>WS Relay: off</strong> and <strong>TURN: on</strong>.</p>
    </section>
  </main>
</div>

<script>
(() => {
  const TOKEN_KEY = "room_relay_admin_token";
  let state = { policies: {}, defaultMaxPlayers: 8, roomTtlMs: 21600000 };

  const loginCard = document.getElementById("loginCard");
  const adminApp = document.getElementById("adminApp");
  const loginForm = document.getElementById("loginForm");
  const tokenInput = document.getElementById("tokenInput");
  const loginStatus = document.getElementById("loginStatus");
  const appStatus = document.getElementById("appStatus");
  const gamesBody = document.getElementById("gamesBody");
  const addGameForm = document.getElementById("addGameForm");
  const newGameId = document.getElementById("newGameId");
  const newGameRelay = document.getElementById("newGameRelay");
  const newGameTurn = document.getElementById("newGameTurn");
  const newGameMax = document.getElementById("newGameMax");
  const defaultMaxPlayers = document.getElementById("defaultMaxPlayers");
  const roomTtlHours = document.getElementById("roomTtlHours");
  const saveBtn = document.getElementById("saveBtn");
  const resetBtn = document.getElementById("resetBtn");
  const refreshBtn = document.getElementById("refreshBtn");
  const logoutBtn = document.getElementById("logoutBtn");
  const turnBadge = document.getElementById("turnBadge");
  const turnBwText = document.getElementById("turnBwText");
  const turnBwBar = document.getElementById("turnBwBar");
  const turnMintsDay = document.getElementById("turnMintsDay");
  const turnMintsMonth = document.getElementById("turnMintsMonth");
  const turnMeta = document.getElementById("turnMeta");
  const turnStatus = document.getElementById("turnStatus");
  const turnRefreshBtn = document.getElementById("turnRefreshBtn");
  const turnToggleBtn = document.getElementById("turnToggleBtn");
  const statsBody = document.getElementById("statsBody");
  const suggestedBox = document.getElementById("suggestedBox");
  const suggestedList = document.getElementById("suggestedList");
  const statsRefreshBtn = document.getElementById("statsRefreshBtn");
  const statsClearBtn = document.getElementById("statsClearBtn");
  const statsStatus = document.getElementById("statsStatus");
  const versionsList = document.getElementById("versionsList");
  let turnPausedNow = false;

  function renderStats(d) {
    const suggested = Array.isArray(d.suggested) ? d.suggested : [];
    suggestedList.innerHTML = "";
    if (suggested.length > 0) {
      suggestedBox.classList.remove("hidden");
      for (const s of suggested) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "primary";
        btn.style.padding = "4px 10px";
        btn.style.fontSize = "13px";
        btn.textContent = "+ Add " + s.id + " (" + (s.rooms + s.connects) + " hits)";
        btn.addEventListener("click", () => {
          state.policies[s.id] = { allowRelay: false, allowTurn: true, maxPlayers: state.defaultMaxPlayers || 8 };
          render();
          setStatus(appStatus, "Added '" + s.id + "' — review settings and click Save Changes.", "ok");
        });
        suggestedList.appendChild(btn);
      }
    } else {
      suggestedBox.classList.add("hidden");
    }

    const games = d.games || {};
    const ids = Object.keys(games).sort();
    statsBody.innerHTML = "";
    if (ids.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.style.color = "var(--muted)";
      td.textContent = "No activity recorded yet.";
      tr.appendChild(td);
      statsBody.appendChild(tr);
      return;
    }
    for (const id of ids) {
      const g = games[id];
      const tr = document.createElement("tr");
      const cols = [id, g.rooms || 0, g.connects || 0, g.errors || 0, g.lastSeen ? new Date(g.lastSeen).toLocaleString() : "—"];
      cols.forEach((val, idx) => {
        const td = document.createElement("td");
        if (idx === 0) td.className = "game-id";
        td.textContent = String(val);
        tr.appendChild(td);
      });
      statsBody.appendChild(tr);
    }
  }

  async function loadStats() {
    try {
      const d = await api("/api/v2/admin/stats");
      renderStats(d);
    } catch (err) {
      setStatus(statsStatus, err.message, "err");
    }
  }

  function renderTurn(d) {
    if (!d.turnConfigured) {
      turnBadge.textContent = "Not Configured";
      turnBadge.style.color = "var(--muted)";
      turnToggleBtn.disabled = true;
    } else if (d.turnPaused) {
      turnBadge.textContent = "Paused";
      turnBadge.style.color = "var(--red)";
      turnToggleBtn.disabled = false;
      turnToggleBtn.textContent = "Resume TURN";
    } else {
      turnBadge.textContent = "Active";
      turnBadge.style.color = "var(--green)";
      turnToggleBtn.disabled = false;
      turnToggleBtn.textContent = "Pause TURN";
    }
    turnPausedNow = !!d.turnPaused;
    const limitGb = (d.limitBytes || (800 * 1024 * 1024 * 1024)) / (1024 * 1024 * 1024);
    const usedGb = typeof d.usedBytes === "number" ? d.usedBytes / (1024 * 1024 * 1024) : null;
    turnBwText.textContent = usedGb === null ? ("— / " + limitGb.toFixed(0) + " GB") : (usedGb.toFixed(2) + " GB / " + limitGb.toFixed(0) + " GB");
    const pct = usedGb === null ? 0 : Math.min(100, (usedGb / limitGb) * 100);
    turnBwBar.style.width = pct.toFixed(1) + "%";
    turnBwBar.style.background = pct >= 85 ? "var(--red)" : pct >= 60 ? "var(--accent)" : "var(--green)";
    turnMintsDay.textContent = (d.mintsToday ?? 0) + " / " + (d.dailyMintCap ?? 100);
    turnMintsMonth.textContent = (d.mintsMonth ?? 0) + " / " + (d.monthlyMintCap ?? 1500);
    const parts = [];
    if (d.message) parts.push(d.message);
    if (d.checkedAt) parts.push("Last checked: " + new Date(d.checkedAt).toLocaleString());
    else parts.push("Bandwidth check runs hourly via Cron Trigger (or click Check Usage Now).");
    turnMeta.textContent = parts.join(" • ");
  }

  async function loadTurn() {
    try {
      const d = await api("/api/v2/admin/turn");
      renderTurn(d);
    } catch (err) {
      setStatus(turnStatus, err.message, "err");
    }
    await loadStats();
  }

  function setStatus(el, msg, kind = "") {
    el.textContent = msg;
    el.className = "status" + (kind ? " " + kind : "");
  }

  function getToken() {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: {
        "content-type": "application/json",
        "authorization": "Bearer " + getToken(),
        ...(opts.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
    return data;
  }

  function render() {
    gamesBody.innerHTML = "";
    const ids = Object.keys(state.policies).sort();
    for (const id of ids) {
      const p = state.policies[id];
      const tr = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.className = "game-id";
      tdId.textContent = id;

      const tdRelay = document.createElement("td");
      const lbl = document.createElement("label");
      lbl.className = "switch";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = !!p.allowRelay;
      chk.addEventListener("change", () => { state.policies[id].allowRelay = chk.checked; });
      const span = document.createElement("span");
      span.textContent = chk.checked ? "Enabled" : "Disabled";
      chk.addEventListener("change", () => { span.textContent = chk.checked ? "Enabled" : "Disabled"; });
      lbl.append(chk, span);
      tdRelay.appendChild(lbl);

      const tdTurn = document.createElement("td");
      const tLbl = document.createElement("label");
      tLbl.className = "switch";
      const tChk = document.createElement("input");
      tChk.type = "checkbox";
      tChk.checked = p.allowTurn !== false;
      const tSpan = document.createElement("span");
      tSpan.textContent = tChk.checked ? "Enabled" : "Disabled";
      tChk.addEventListener("change", () => {
        state.policies[id].allowTurn = tChk.checked;
        tSpan.textContent = tChk.checked ? "Enabled" : "Disabled";
      });
      tLbl.append(tChk, tSpan);
      tdTurn.appendChild(tLbl);

      const tdMax = document.createElement("td");
      const num = document.createElement("input");
      num.type = "number";
      num.min = "2";
      num.max = "254";
      num.value = String(p.maxPlayers ?? state.defaultMaxPlayers);
      num.style.width = "90px";
      num.addEventListener("input", () => {
        const v = Math.max(2, Math.min(254, Math.floor(Number(num.value) || 2)));
        state.policies[id].maxPlayers = v;
      });
      tdMax.appendChild(num);

      const tdDel = document.createElement("td");
      tdDel.style.textAlign = "right";
      const del = document.createElement("button");
      del.type = "button";
      del.className = "danger";
      del.textContent = "Remove";
      del.addEventListener("click", () => {
        delete state.policies[id];
        render();
      });
      tdDel.appendChild(del);

      tr.append(tdId, tdRelay, tdTurn, tdMax, tdDel);
      gamesBody.appendChild(tr);
    }

    defaultMaxPlayers.value = String(state.defaultMaxPlayers);
    roomTtlHours.value = String(Math.round((state.roomTtlMs / 3600000) * 100) / 100);

    if (versionsList) {
      versionsList.innerHTML = "";
      for (const id of ids) {
        const p = state.policies[id];
        const box = document.createElement("div");
        box.style.cssText = "padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:rgba(0,0,0,0.18)";
        const title = document.createElement("div");
        title.className = "game-id";
        title.style.marginBottom = "8px";
        title.textContent = id;
        const grid = document.createElement("div");
        grid.className = "grid2";
        grid.style.gap = "8px";
        const mkField = (label, key, placeholder) => {
          const lbl = document.createElement("label");
          lbl.className = "field";
          lbl.textContent = label;
          const inp = document.createElement("input");
          inp.type = "text";
          inp.placeholder = placeholder;
          inp.value = p[key] || "";
          inp.addEventListener("input", () => {
            state.policies[id][key] = inp.value.trim();
          });
          lbl.appendChild(inp);
          return lbl;
        };
        grid.append(
          mkField("Latest Version", "latestVersion", "e.g. 0.1.1"),
          mkField("Min Version (required)", "minVersion", "e.g. 0.1.0"),
          mkField("Download URL (https://)", "downloadUrl", "https://github.com/.../Mod.zip"),
          mkField("Release Notes", "releaseNotes", "Short 1-line summary"),
        );
        box.append(title, grid);
        versionsList.appendChild(box);
      }
    }
  }

  async function loadConfig() {
    const data = await api("/api/v2/admin/config");
    state = {
      policies: data.policies || {},
      defaultMaxPlayers: data.defaultMaxPlayers || 8,
      roomTtlMs: data.roomTtlMs || 21600000,
    };
    loginCard.classList.add("hidden");
    adminApp.classList.remove("hidden");
    refreshBtn.classList.remove("hidden");
    logoutBtn.classList.remove("hidden");
    render();
    setStatus(appStatus, data.source === "stored" ? "Loaded saved admin config." : "Using built-in / env defaults.", "ok");
    await loadTurn();
  }

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = tokenInput.value.trim();
    if (!token) return;
    sessionStorage.setItem(TOKEN_KEY, token);
    setStatus(loginStatus, "Checking token...");
    try {
      await loadConfig();
      tokenInput.value = "";
      setStatus(loginStatus, "");
    } catch (err) {
      sessionStorage.removeItem(TOKEN_KEY);
      setStatus(loginStatus, err.message, "err");
    }
  });

  addGameForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = newGameId.value.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
      setStatus(appStatus, "Invalid game ID format.", "err");
      return;
    }
    state.policies[id] = {
      allowRelay: newGameRelay.checked,
      allowTurn: newGameTurn.checked,
      maxPlayers: Math.max(2, Math.min(254, Math.floor(Number(newGameMax.value) || state.defaultMaxPlayers))),
    };
    newGameId.value = "";
    newGameRelay.checked = false;
    newGameTurn.checked = true;
    render();
    setStatus(appStatus, "Added " + id + " — click Save Changes to apply.", "ok");
  });

  saveBtn.addEventListener("click", async () => {
    try {
      saveBtn.disabled = true;
      setStatus(appStatus, "Saving...");
      const payload = {
        policies: state.policies,
        defaultMaxPlayers: Math.max(2, Math.min(254, Math.floor(Number(defaultMaxPlayers.value) || 8))),
        roomTtlMs: Math.max(60000, Math.round((Number(roomTtlHours.value) || 6) * 3600000)),
      };
      const data = await api("/api/v2/admin/config", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      state = {
        policies: data.policies,
        defaultMaxPlayers: data.defaultMaxPlayers,
        roomTtlMs: data.roomTtlMs,
      };
      render();
      setStatus(appStatus, "Saved — live immediately.", "ok");
    } catch (err) {
      setStatus(appStatus, err.message, "err");
    } finally {
      saveBtn.disabled = false;
    }
  });

  resetBtn.addEventListener("click", async () => {
    if (!confirm("Clear saved overrides and revert to worker env/code defaults?")) return;
    try {
      const data = await api("/api/v2/admin/config", { method: "DELETE" });
      state = {
        policies: data.policies,
        defaultMaxPlayers: data.defaultMaxPlayers,
        roomTtlMs: data.roomTtlMs,
      };
      render();
      setStatus(appStatus, "Reverted to env/code defaults.", "ok");
    } catch (err) {
      setStatus(appStatus, err.message, "err");
    }
  });

  refreshBtn.addEventListener("click", async () => {
    try {
      await loadConfig();
    } catch (err) {
      setStatus(appStatus, err.message, "err");
    }
  });

  statsRefreshBtn.addEventListener("click", async () => {
    setStatus(statsStatus, "");
    await loadStats();
  });

  statsClearBtn.addEventListener("click", async () => {
    if (!confirm("Clear recorded game activity stats?")) return;
    try {
      const d = await api("/api/v2/admin/stats", { method: "DELETE" });
      renderStats(d);
      setStatus(statsStatus, "Stats cleared.", "ok");
    } catch (err) {
      setStatus(statsStatus, err.message, "err");
    }
  });

  turnRefreshBtn.addEventListener("click", async () => {
    try {
      turnRefreshBtn.disabled = true;
      setStatus(turnStatus, "Checking Cloudflare Analytics...");
      const d = await api("/api/v2/admin/turn", { method: "POST", body: JSON.stringify({ action: "refresh" }) });
      renderTurn(d);
      setStatus(turnStatus, d.usedBytes === null ? "Analytics returned no data yet." : "Usage updated.", "ok");
    } catch (err) {
      setStatus(turnStatus, err.message, "err");
    } finally {
      turnRefreshBtn.disabled = false;
    }
  });

  turnToggleBtn.addEventListener("click", async () => {
    const action = turnPausedNow ? "resume" : "pause";
    try {
      turnToggleBtn.disabled = true;
      const d = await api("/api/v2/admin/turn", { method: "POST", body: JSON.stringify({ action }) });
      renderTurn(d);
      setStatus(turnStatus, action === "pause" ? "TURN paused." : "TURN resumed.", "ok");
    } catch (err) {
      setStatus(turnStatus, err.message, "err");
    } finally {
      turnToggleBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener("click", () => {
    sessionStorage.removeItem(TOKEN_KEY);
    adminApp.classList.add("hidden");
    refreshBtn.classList.add("hidden");
    logoutBtn.classList.add("hidden");
    loginCard.classList.remove("hidden");
    setStatus(loginStatus, "");
  });

  if (getToken()) {
    loadConfig().catch(() => {
      sessionStorage.removeItem(TOKEN_KEY);
    });
  }
})();
</script>
</body>
</html>
`;
