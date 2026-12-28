export const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>room-relay Admin</title>
<style>
  :root {
    --bg: #0b0e14;
    --panel: #131822;
    --panel-2: #0f141d;
    --border: #242d3e;
    --text: #e8edf7;
    --muted: #8a97b0;
    --accent: #f5b921;
    --accent-hover: #ffc940;
    --green: #22c55e;
    --red: #ef4444;
    --blue: #60a5fa;
    --input: #0a0d12;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    padding: 24px 18px 88px;
  }
  .wrap { max-width: 1040px; margin: 0 auto; }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 18px;
    gap: 12px;
    flex-wrap: wrap;
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  h1 { margin: 0; font-size: 21px; letter-spacing: -0.02em; }
  .badge {
    font-size: 11px;
    font-weight: 600;
    color: var(--accent);
    border: 1px solid rgba(245,185,33,0.4);
    background: rgba(245,185,33,0.08);
    padding: 2px 8px;
    border-radius: 999px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .badge.ok { color: var(--green); border-color: rgba(34,197,94,0.4); background: rgba(34,197,94,0.1); }
  .badge.err { color: var(--red); border-color: rgba(239,68,68,0.4); background: rgba(239,68,68,0.1); }
  .badge.muted { color: var(--muted); border-color: var(--border); background: rgba(255,255,255,0.04); }

  .tabs {
    display: flex;
    gap: 6px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 18px;
    overflow-x: auto;
  }
  .tab {
    background: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    color: var(--muted);
    padding: 10px 14px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .tab:hover { color: var(--text); }
  .tab.active { color: var(--accent); border-bottom-color: var(--accent); }

  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 12px;
    margin-bottom: 16px;
  }
  .kpi {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px 16px;
  }
  .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin-bottom: 6px; }
  .kpi-val { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
  .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }

  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 18px 20px;
    margin-bottom: 16px;
  }
  .card h2 {
    margin: 0 0 12px;
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .alert {
    margin-bottom: 16px;
    padding: 12px 14px;
    border: 1px solid rgba(245,185,33,0.45);
    background: rgba(245,185,33,0.08);
    border-radius: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .alert-title { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent); font-weight: 700; }

  input[type="text"], input[type="password"], input[type="number"] {
    background: var(--input);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 8px 10px;
    font-size: 13.5px;
    outline: none;
  }
  input:focus { border-color: var(--accent); }
  button, a.btn-link {
    background: #1d2534;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 7px 13px;
    font-size: 13px;
    cursor: pointer;
    font-weight: 600;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  button:hover, a.btn-link:hover { border-color: #415170; background: #263146; }
  button.primary { background: var(--accent); color: #111; border-color: var(--accent); }
  button.primary:hover { background: var(--accent-hover); }
  button.danger { background: transparent; color: var(--red); border-color: rgba(239,68,68,0.35); padding: 6px 10px; }
  button.danger:hover { background: rgba(239,68,68,0.12); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }

  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .spacer { flex: 1; }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
  label.field { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: var(--muted); }

  table { width: 100%; border-collapse: collapse; }
  th, td {
    text-align: left;
    padding: 11px 8px;
    border-bottom: 1px solid var(--border);
    font-size: 13.5px;
    vertical-align: middle;
  }
  th { color: var(--muted); font-weight: 600; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.05em; }
  tr:last-child td { border-bottom: none; }
  .game-id { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-weight: 700; color: var(--text); }

  .toggle {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    user-select: none;
    font-size: 12.5px;
    color: var(--muted);
  }
  .toggle input { position: absolute; opacity: 0; width: 0; height: 0; }
  .toggle .track {
    width: 34px;
    height: 19px;
    border-radius: 999px;
    background: #232c3d;
    border: 1px solid var(--border);
    position: relative;
    transition: background 0.15s, border-color 0.15s;
  }
  .toggle .track::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: #94a3b8;
    transition: transform 0.15s, background 0.15s;
  }
  .toggle input:checked + .track { background: rgba(34,197,94,0.22); border-color: rgba(34,197,94,0.55); }
  .toggle input:checked + .track::after { transform: translateX(15px); background: var(--green); }
  .toggle input:checked ~ .tlabel { color: var(--text); }

  .ver-card {
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel-2);
    overflow: hidden;
  }
  .ver-card > summary {
    list-style: none;
    cursor: pointer;
    padding: 9px 12px;
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    user-select: none;
  }
  .ver-card > summary::-webkit-details-marker { display: none; }
  .ver-card > summary::before { content: "\\25B8"; color: var(--muted); font-size: 11px; transition: transform 0.15s; flex-shrink: 0; }
  .ver-card[open] > summary::before { transform: rotate(90deg); color: var(--accent); }
  .ver-card > summary:hover { background: rgba(255,255,255,0.03); }
  .ver-body {
    padding: 12px;
    border-top: 1px solid var(--border);
  }
  .ver-card .btn-link { padding: 3px 9px; font-size: 12px; }
  .bar-bg { height: 9px; background: var(--input); border: 1px solid var(--border); border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; width: 0%; background: var(--green); transition: width 0.25s; }

  .savebar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(19,24,34,0.96);
    backdrop-filter: blur(8px);
    border-top: 1px solid var(--border);
    padding: 12px 18px;
    z-index: 20;
    transform: translateY(100%);
    transition: transform 0.2s ease;
  }
  .savebar.show { transform: translateY(0); }
  .savebar-inner { max-width: 1040px; margin: 0 auto; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }

  .status { font-size: 13px; min-height: 18px; color: var(--muted); }
  .status.ok { color: var(--green); }
  .status.err { color: var(--red); }
  .hint { font-size: 12.5px; color: var(--muted); margin: 8px 0 0; line-height: 1.5; }
  .hidden { display: none !important; }
  code { background: rgba(255,255,255,0.06); padding: 1px 5px; border-radius: 4px; font-size: 12px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <h1>room-relay</h1>
      <span class="badge">Admin</span>
      <span id="sourceBadge" class="badge muted hidden">—</span>
    </div>
    <div class="row">
      <a class="btn-link" href="/" target="_blank" rel="noopener">Public Page</a>
      <button id="refreshBtn" class="hidden" type="button">Refresh</button>
      <button id="logoutBtn" class="hidden" type="button">Sign Out</button>
    </div>
  </header>

  <section id="loginCard" class="card" style="max-width:440px;margin:48px auto">
    <h2>Admin Sign In</h2>
    <p class="hint" style="margin:0 0 14px">Enter your <code>ADMIN_TOKEN</code> Worker secret to manage games, releases, TURN limits, and activity.</p>
    <form id="loginForm" class="row">
      <input id="tokenInput" type="password" placeholder="ADMIN_TOKEN" style="flex:1;min-width:200px" required />
      <button class="primary" type="submit">Sign In</button>
    </form>
    <div id="loginStatus" class="status" style="margin-top:10px"></div>
  </section>

  <main id="adminApp" class="hidden">
    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Configured Games</div><div id="kpiGames" class="kpi-val">—</div><div id="kpiUnknown" class="kpi-sub">0 unlisted seen</div></div>
      <div class="kpi"><div class="kpi-label">Total Rooms</div><div id="kpiRooms" class="kpi-val">—</div><div class="kpi-sub">since stats reset</div></div>
      <div class="kpi"><div class="kpi-label">WS Connects</div><div id="kpiConnects" class="kpi-val">—</div><div id="kpiErrors" class="kpi-sub">0 errors</div></div>
      <div class="kpi"><div class="kpi-label">P2P Rate</div><div id="kpiP2p" class="kpi-val">—</div><div id="kpiP2pSub" class="kpi-sub">0 p2p • 0 relay</div></div>
      <div class="kpi"><div class="kpi-label">Live Rooms</div><div id="kpiLive" class="kpi-val">—</div><div id="kpiLiveSub" class="kpi-sub">0 players online</div></div>
      <div class="kpi"><div class="kpi-label">TURN Status</div><div id="kpiTurn" class="kpi-val">—</div><div id="kpiTurnSub" class="kpi-sub">—</div></div>
    </div>

    <div id="suggestedBanner" class="alert hidden">
      <div class="alert-title">Unlisted Games Detected — Click to Add</div>
      <div id="suggestedList" class="row"></div>
    </div>

    <nav class="tabs" role="tablist">
      <button class="tab active" data-tab="games" type="button">Games &amp; Policies</button>
      <button class="tab" data-tab="live" type="button">Live Rooms</button>
      <button class="tab" data-tab="releases" type="button">Releases</button>
      <button class="tab" data-tab="turn" type="button">TURN &amp; Limits</button>
      <button class="tab" data-tab="activity" type="button">Activity</button>
    </nav>

    <div id="tab-games">
      <section class="card">
        <h2>Game Policies</h2>
        <table>
          <thead>
            <tr>
              <th>Game ID</th>
              <th>WS Relay</th>
              <th>TURN</th>
              <th>Max Players</th>
              <th>Latest</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="gamesBody"></tbody>
        </table>
        <form id="addGameForm" class="row" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border)">
          <input id="newGameId" type="text" placeholder="new-game-id" pattern="[a-z0-9][a-z0-9_-]{0,31}" style="width:180px" required />
          <label class="toggle"><input id="newGameRelay" type="checkbox" /><span class="track"></span><span class="tlabel">WS Relay</span></label>
          <label class="toggle"><input id="newGameTurn" type="checkbox" checked /><span class="track"></span><span class="tlabel">TURN</span></label>
          <input id="newGameMax" type="number" min="2" max="254" value="8" style="width:82px" title="Max players" />
          <button type="submit">+ Add Game</button>
        </form>
        <p class="hint"><strong>WS Relay</strong> routes raw binary frames through the Worker WebSocket (for KCP/ENet/UTP games). <strong>TURN</strong> mints 4-hour Cloudflare Calls credentials (for WebRTC games).</p>
      </section>

      <section class="card">
        <h2>Global Defaults</h2>
        <div class="grid2">
          <label class="field">
            Default Max Players (unlisted games)
            <input id="defaultMaxPlayers" type="number" min="2" max="254" value="8" />
          </label>
          <label class="field">
            Room Idle TTL (hours)
            <input id="roomTtlHours" type="number" min="0.1" max="168" step="0.5" value="6" />
          </label>
        </div>
        <div class="row" style="margin-top:14px">
          <button id="resetBtn" type="button">Reset to Env Defaults</button>
          <span id="appStatus" class="status"></span>
        </div>
      </section>
    </div>

    <div id="tab-live" class="hidden">
      <section class="card">
        <div class="row" style="margin-bottom:12px">
          <h2 style="margin:0">Live Active Rooms</h2>
          <span class="spacer"></span>
          <button id="liveRefreshBtn" type="button">Refresh Rooms</button>
        </div>
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Game</th>
              <th>Host</th>
              <th>Players</th>
              <th>Visibility</th>
              <th>Mode</th>
              <th>Relay KB</th>
              <th>Age</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="liveBody">
            <tr><td colspan="9" style="color:var(--muted)">No active rooms right now.</td></tr>
          </tbody>
        </table>
        <div id="liveStatus" class="status" style="margin-top:8px"></div>
      </section>
    </div>

    <div id="tab-releases" class="hidden">
      <section class="card">
        <div class="row" style="margin-bottom:10px">
          <h2 style="margin:0">Release Versions</h2>
          <span class="spacer"></span>
          <input id="releaseFilter" type="text" placeholder="Filter games..." style="width:200px;padding:6px 10px;font-size:12.5px" />
        </div>
        <p class="hint" style="margin:0 0 12px">Auto-synced from GitHub Releases (<code>&lt;game&gt;-v&lt;semver&gt;</code>). Click a row to edit.</p>
        <div id="versionsList" style="display:flex;flex-direction:column;gap:6px"></div>
      </section>
    </div>

    <div id="tab-turn" class="hidden">
      <section class="card">
        <div class="row" style="margin-bottom:14px">
          <h2 style="margin:0">TURN Usage &amp; Guardrails</h2>
          <span id="turnBadge" class="badge muted">Loading...</span>
          <span class="spacer"></span>
          <button id="turnRefreshBtn" type="button">Check Usage Now</button>
          <button id="turnToggleBtn" type="button">Pause TURN</button>
        </div>
        <div style="margin-bottom:14px">
          <div class="row" style="font-size:13px;margin-bottom:6px">
            <span>Monthly Egress Bandwidth</span>
            <span class="spacer"></span>
            <span id="turnBwText">—</span>
          </div>
          <div class="bar-bg"><div id="turnBwBar" class="bar-fill"></div></div>
        </div>
        <div class="grid2" style="font-size:13.5px">
          <div>Mints today: <strong id="turnMintsDay">—</strong></div>
          <div>Mints this month: <strong id="turnMintsMonth">—</strong></div>
        </div>
        <p id="turnMeta" class="hint" style="margin-top:10px"></p>
        <div id="turnStatus" class="status" style="margin-top:6px"></div>
      </section>
    </div>

    <div id="tab-activity" class="hidden">
      <section class="card">
        <div class="row" style="margin-bottom:12px">
          <h2 style="margin:0">Observed Game Activity</h2>
          <span class="spacer"></span>
          <button id="statsRefreshBtn" type="button">Refresh Stats</button>
          <button id="statsClearBtn" class="danger" type="button">Clear Stats</button>
        </div>
        <table>
          <thead>
            <tr>
              <th>Game ID</th>
              <th>Status</th>
              <th>Rooms</th>
              <th>Connects</th>
              <th>P2P / Relay</th>
              <th>P2P %</th>
              <th>Relay KB</th>
              <th>Errors</th>
              <th>Last Seen</th>
            </tr>
          </thead>
          <tbody id="statsBody">
            <tr><td colspan="9" style="color:var(--muted)">No activity recorded yet.</td></tr>
          </tbody>
        </table>
        <div id="statsStatus" class="status" style="margin-top:8px"></div>
      </section>
    </div>
  </main>
</div>

<div id="saveBar" class="savebar">
  <div class="savebar-inner">
    <span style="font-size:13.5px;font-weight:600;color:var(--accent)">Unsaved changes</span>
    <span class="spacer"></span>
    <button id="discardBtn" type="button">Discard</button>
    <button id="saveBtn" class="primary" type="button">Save Changes (Ctrl+S)</button>
  </div>
</div>

<script>
(() => {
  const TOKEN_KEY = "room_relay_admin_token";
  let state = { policies: {}, defaultMaxPlayers: 8, roomTtlMs: 21600000 };
  let lastStats = { games: {}, suggested: [] };
  let lastRooms = [];
  let dirty = false;
  let turnPausedNow = false;

  const $ = (id) => document.getElementById(id);
  const loginCard = $("loginCard");
  const adminApp = $("adminApp");
  const sourceBadge = $("sourceBadge");
  const refreshBtn = $("refreshBtn");
  const logoutBtn = $("logoutBtn");
  const saveBar = $("saveBar");
  const appStatus = $("appStatus");

  function setStatus(el, msg, kind = "") {
    el.textContent = msg;
    el.className = "status" + (kind ? " " + kind : "");
  }

  function markDirty(isDirty = true) {
    dirty = isDirty;
    saveBar.classList.toggle("show", dirty);
  }

  function getToken() { return sessionStorage.getItem(TOKEN_KEY) || ""; }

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

  // Tabs
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.dataset.tab;
      ["games", "live", "releases", "turn", "activity"].forEach((name) => {
        $("tab-" + name).classList.toggle("hidden", name !== target);
      });
    });
  });

  function makeToggle(checked, onChange, labelOn = "On", labelOff = "Off") {
    const lbl = document.createElement("label");
    lbl.className = "toggle";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = !!checked;
    const track = document.createElement("span");
    track.className = "track";
    const text = document.createElement("span");
    text.className = "tlabel";
    text.textContent = chk.checked ? labelOn : labelOff;
    chk.addEventListener("change", () => {
      text.textContent = chk.checked ? labelOn : labelOff;
      onChange(chk.checked);
      markDirty(true);
    });
    lbl.append(chk, track, text);
    return lbl;
  }

  function renderKpis() {
    const ids = Object.keys(state.policies);
    $("kpiGames").textContent = String(ids.length);
    const sugCount = (lastStats.suggested || []).length;
    $("kpiUnknown").textContent = sugCount === 0 ? "0 unlisted seen" : (sugCount + " unlisted detected");
    let rooms = 0, connects = 0, errors = 0, p2p = 0, relay = 0;
    for (const g of Object.values(lastStats.games || {})) {
      rooms += g.rooms || 0;
      connects += g.connects || 0;
      errors += g.errors || 0;
      p2p += g.p2p || 0;
      relay += g.relay || 0;
    }
    $("kpiRooms").textContent = String(rooms);
    $("kpiConnects").textContent = String(connects);
    $("kpiErrors").textContent = errors + (errors === 1 ? " error" : " errors");
    const totalMode = p2p + relay;
    $("kpiP2p").textContent = totalMode > 0 ? Math.round((p2p / totalMode) * 100) + "%" : "—";
    $("kpiP2pSub").textContent = p2p + " p2p • " + relay + " relay";
    $("kpiLive").textContent = String(lastRooms.length);
    const livePlayers = lastRooms.reduce((sum, r) => sum + (r.players || 0), 0);
    $("kpiLiveSub").textContent = livePlayers + (livePlayers === 1 ? " player online" : " players online");
  }

  function render() {
    const gamesBody = $("gamesBody");
    const versionsList = $("versionsList");
    gamesBody.innerHTML = "";
    versionsList.innerHTML = "";
    const ids = Object.keys(state.policies).sort();

    for (const id of ids) {
      const p = state.policies[id];
      const tr = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.className = "game-id";
      tdId.textContent = id;

      const tdRelay = document.createElement("td");
      tdRelay.appendChild(makeToggle(p.allowRelay, (v) => { state.policies[id].allowRelay = v; }));

      const tdTurn = document.createElement("td");
      tdTurn.appendChild(makeToggle(p.allowTurn !== false, (v) => { state.policies[id].allowTurn = v; }));

      const tdMax = document.createElement("td");
      const num = document.createElement("input");
      num.type = "number";
      num.min = "2"; num.max = "254";
      num.value = String(p.maxPlayers ?? state.defaultMaxPlayers);
      num.style.width = "76px";
      num.addEventListener("input", () => {
        state.policies[id].maxPlayers = Math.max(2, Math.min(254, Math.floor(Number(num.value) || 2)));
        markDirty(true);
      });
      tdMax.appendChild(num);

      const tdVer = document.createElement("td");
      tdVer.innerHTML = "";
      const verSpan = document.createElement("span");
      verSpan.className = p.latestVersion ? "badge ok" : "badge muted";
      verSpan.textContent = p.latestVersion ? ("v" + p.latestVersion) : "—";
      tdVer.appendChild(verSpan);

      const tdDel = document.createElement("td");
      tdDel.style.textAlign = "right";
      const del = document.createElement("button");
      del.type = "button";
      del.className = "danger";
      del.textContent = "Remove";
      del.addEventListener("click", () => {
        delete state.policies[id];
        markDirty(true);
        render();
      });
      tdDel.appendChild(del);

      tr.append(tdId, tdRelay, tdTurn, tdMax, tdVer, tdDel);
      gamesBody.appendChild(tr);

      // Compact collapsible release row (scales cleanly to 100+ games)
      const vCard = document.createElement("details");
      vCard.className = "ver-card";
      vCard.dataset.game = id;
      const vHead = document.createElement("summary");
      const vTitle = document.createElement("span");
      vTitle.className = "game-id";
      vTitle.style.minWidth = "120px";
      vTitle.textContent = id;
      const vBadge = document.createElement("span");
      vBadge.className = p.latestVersion ? "badge ok" : "badge muted";
      vBadge.textContent = p.latestVersion ? ("v" + p.latestVersion) : "unset";
      const vMin = document.createElement("span");
      vMin.style.cssText = "font-size:12px;color:var(--muted);white-space:nowrap";
      vMin.textContent = p.minVersion ? ("min v" + p.minVersion) : "min —";
      const sp = document.createElement("span"); sp.className = "spacer";
      const testLink = document.createElement("a");
      testLink.className = "btn-link";
      testLink.href = "/api/v2/" + encodeURIComponent(id) + "/version";
      testLink.target = "_blank";
      testLink.rel = "noopener";
      testLink.textContent = "JSON";
      testLink.addEventListener("click", (e) => e.stopPropagation());
      vHead.append(vTitle, vBadge, vMin, sp);
      if (p.downloadUrl) {
        const dlLink = document.createElement("a");
        dlLink.className = "btn-link";
        dlLink.href = p.downloadUrl;
        dlLink.target = "_blank";
        dlLink.rel = "noopener";
        dlLink.textContent = "Download";
        dlLink.addEventListener("click", (e) => e.stopPropagation());
        vHead.appendChild(dlLink);
      }
      vHead.appendChild(testLink);

      const vBody = document.createElement("div");
      vBody.className = "ver-body";
      const grid = document.createElement("div");
      grid.className = "grid2";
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
          markDirty(true);
        });
        lbl.appendChild(inp);
        return lbl;
      };
      grid.append(
        mkField("Latest Version", "latestVersion", "e.g. 0.1.0"),
        mkField("Min Version (required)", "minVersion", "optional"),
        mkField("Download URL (https://)", "downloadUrl", "https://github.com/.../Mod.zip"),
        mkField("Release Notes", "releaseNotes", "Short 1-line summary"),
      );
      vBody.appendChild(grid);
      vCard.append(vHead, vBody);
      versionsList.appendChild(vCard);
    }

    $("defaultMaxPlayers").value = String(state.defaultMaxPlayers);
    $("roomTtlHours").value = String(Math.round((state.roomTtlMs / 3600000) * 100) / 100);
    renderKpis();
  }

  function renderTurn(d) {
    const badge = $("turnBadge");
    const toggleBtn = $("turnToggleBtn");
    turnPausedNow = !!d.turnPaused;
    if (!d.turnConfigured) {
      badge.textContent = "Not Configured"; badge.className = "badge muted";
      toggleBtn.disabled = true;
      $("kpiTurn").textContent = "Off"; $("kpiTurnSub").textContent = "Not configured";
    } else if (d.turnPaused) {
      badge.textContent = "Paused"; badge.className = "badge err";
      toggleBtn.disabled = false; toggleBtn.textContent = "Resume TURN";
      $("kpiTurn").textContent = "Paused"; $("kpiTurnSub").textContent = d.pauseReason || "manual";
    } else {
      badge.textContent = "Active"; badge.className = "badge ok";
      toggleBtn.disabled = false; toggleBtn.textContent = "Pause TURN";
      $("kpiTurn").textContent = "Active";
      $("kpiTurnSub").textContent = (d.mintsToday ?? 0) + " mints today";
    }
    const limitGb = (d.limitBytes || (800 * 1024 * 1024 * 1024)) / (1024 * 1024 * 1024);
    const usedGb = typeof d.usedBytes === "number" ? d.usedBytes / (1024 * 1024 * 1024) : null;
    $("turnBwText").textContent = usedGb === null ? ("— / " + limitGb.toFixed(0) + " GB") : (usedGb.toFixed(2) + " GB / " + limitGb.toFixed(0) + " GB");
    const pct = usedGb === null ? 0 : Math.min(100, (usedGb / limitGb) * 100);
    const bar = $("turnBwBar");
    bar.style.width = pct.toFixed(1) + "%";
    bar.style.background = pct >= 85 ? "var(--red)" : pct >= 60 ? "var(--accent)" : "var(--green)";
    $("turnMintsDay").textContent = (d.mintsToday ?? 0) + " / " + (d.dailyMintCap ?? 100);
    $("turnMintsMonth").textContent = (d.mintsMonth ?? 0) + " / " + (d.monthlyMintCap ?? 1500);
    const parts = [];
    if (d.message) parts.push(d.message);
    if (d.checkedAt) parts.push("Last checked: " + new Date(d.checkedAt).toLocaleString());
    else parts.push("Bandwidth check runs hourly via Cron Trigger.");
    $("turnMeta").textContent = parts.join(" • ");
  }

  function renderStats(d) {
    lastStats = d || { games: {}, suggested: [] };
    const suggested = Array.isArray(lastStats.suggested) ? lastStats.suggested : [];
    const list = $("suggestedList");
    list.innerHTML = "";
    $("suggestedBanner").classList.toggle("hidden", suggested.length === 0);
    for (const s of suggested) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "primary";
      btn.textContent = "+ Add " + s.id + " (" + ((s.rooms || 0) + (s.connects || 0)) + " hits)";
      btn.addEventListener("click", () => {
        state.policies[s.id] = { allowRelay: false, allowTurn: true, maxPlayers: state.defaultMaxPlayers || 8 };
        markDirty(true);
        render();
        setStatus(appStatus, "Added '" + s.id + "' — review settings and save.", "ok");
      });
      list.appendChild(btn);
    }

    const body = $("statsBody");
    body.innerHTML = "";
    const ids = Object.keys(lastStats.games || {}).sort();
    if (ids.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 9; td.style.color = "var(--muted)";
      td.textContent = "No activity recorded yet.";
      tr.appendChild(td); body.appendChild(tr);
    } else {
      for (const id of ids) {
        const g = lastStats.games[id];
        const listed = id in state.policies;
        const p2p = g.p2p || 0;
        const relay = g.relay || 0;
        const tot = p2p + relay;
        const pct = tot > 0 ? Math.round((p2p / tot) * 100) + "%" : "—";
        const kb = ((g.relayBytes || 0) / 1024).toFixed(1);
        const tr = document.createElement("tr");
        const tdId = document.createElement("td"); tdId.className = "game-id"; tdId.textContent = id;
        const tdSt = document.createElement("td");
        const st = document.createElement("span");
        st.className = listed ? "badge ok" : "badge";
        st.textContent = listed ? "Listed" : "Unlisted";
        tdSt.appendChild(st);
        const mk = (v) => { const td = document.createElement("td"); td.textContent = String(v); return td; };
        tr.append(tdId, tdSt, mk(g.rooms || 0), mk(g.connects || 0), mk(p2p + " / " + relay), mk(pct), mk(kb), mk(g.errors || 0), mk(g.lastSeen ? new Date(g.lastSeen).toLocaleString() : "—"));
        body.appendChild(tr);
      }
    }
    renderKpis();
  }

  function formatAge(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return s + "s";
    const m = Math.floor(s / 60);
    if (m < 60) return m + "m";
    return Math.floor(m / 60) + "h " + (m % 60) + "m";
  }

  function renderRooms(d) {
    lastRooms = Array.isArray(d?.rooms) ? d.rooms : [];
    const body = $("liveBody");
    body.innerHTML = "";
    if (lastRooms.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 9; td.style.color = "var(--muted)";
      td.textContent = "No active rooms right now.";
      tr.appendChild(td); body.appendChild(tr);
    } else {
      for (const r of lastRooms) {
        const tr = document.createElement("tr");
        const mk = (v, cls) => { const td = document.createElement("td"); if (cls) td.className = cls; td.textContent = String(v); return td; };
        const tdMode = document.createElement("td");
        const mb = document.createElement("span");
        mb.className = r.mode === "p2p" ? "badge ok" : r.mode === "relay" ? "badge" : "badge muted";
        mb.textContent = r.mode === "p2p" ? "P2P" : r.mode === "relay" ? "Relay" : "—";
        tdMode.appendChild(mb);
        const tdAct = document.createElement("td");
        tdAct.style.textAlign = "right";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "danger";
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", async () => {
          if (!confirm("Force-close room " + r.code + " (" + r.game + ")?")) return;
          try {
            await api("/api/v2/admin/rooms/" + encodeURIComponent(r.game) + "/" + encodeURIComponent(r.code) + "/close", { method: "POST" });
            setStatus($("liveStatus"), "Closed room " + r.code + ".", "ok");
            const next = await api("/api/v2/admin/rooms");
            renderRooms(next);
          } catch (err) { setStatus($("liveStatus"), err.message, "err"); }
        });
        tdAct.appendChild(closeBtn);
        tr.append(
          mk(r.code, "game-id"),
          mk(r.game),
          mk(r.hostName || "Host"),
          mk((r.players || 0) + "/" + (r.maxPlayers || 8)),
          mk(r.isOpen ? "Public" : "Private"),
          tdMode,
          mk(((r.relayBytes || 0) / 1024).toFixed(1)),
          mk(formatAge(Date.now() - (r.createdAt || Date.now()))),
          tdAct
        );
        body.appendChild(tr);
      }
    }
    renderKpis();
  }

  async function loadAll() {
    const data = await api("/api/v2/admin/config");
    state = { policies: data.policies || {}, defaultMaxPlayers: data.defaultMaxPlayers || 8, roomTtlMs: data.roomTtlMs || 21600000 };
    sourceBadge.textContent = data.source === "stored" ? "Custom" : "Defaults";
    sourceBadge.className = "badge " + (data.source === "stored" ? "ok" : "muted");
    loginCard.classList.add("hidden");
    adminApp.classList.remove("hidden");
    sourceBadge.classList.remove("hidden");
    refreshBtn.classList.remove("hidden");
    logoutBtn.classList.remove("hidden");
    markDirty(false);
    render();
    await Promise.all([
      api("/api/v2/admin/turn").then(renderTurn).catch((e) => setStatus($("turnStatus"), e.message, "err")),
      api("/api/v2/admin/stats").then(renderStats).catch((e) => setStatus($("statsStatus"), e.message, "err")),
      api("/api/v2/admin/rooms").then(renderRooms).catch((e) => setStatus($("liveStatus"), e.message, "err")),
    ]);
  }

  async function saveChanges() {
    try {
      const res = await api("/api/v2/admin/config", { method: "PUT", body: JSON.stringify(state) });
      state = { policies: res.policies || {}, defaultMaxPlayers: res.defaultMaxPlayers, roomTtlMs: res.roomTtlMs };
      sourceBadge.textContent = "Custom";
      sourceBadge.className = "badge ok";
      markDirty(false);
      render();
      setStatus(appStatus, "Saved — live across all rooms immediately.", "ok");
    } catch (err) {
      setStatus(appStatus, err.message, "err");
    }
  }

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    sessionStorage.setItem(TOKEN_KEY, $("tokenInput").value.trim());
    try {
      setStatus($("loginStatus"), "Signing in...");
      await loadAll();
    } catch (err) {
      sessionStorage.removeItem(TOKEN_KEY);
      setStatus($("loginStatus"), err.message, "err");
    }
  });

  $("addGameForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = $("newGameId").value.trim().toLowerCase();
    if (!id) return;
    state.policies[id] = {
      allowRelay: $("newGameRelay").checked,
      allowTurn: $("newGameTurn").checked,
      maxPlayers: Math.max(2, Math.min(254, Math.floor(Number($("newGameMax").value) || 8))),
    };
    $("newGameId").value = "";
    markDirty(true);
    render();
    setStatus(appStatus, "Added '" + id + "' — click Save Changes to apply.", "ok");
  });

  $("defaultMaxPlayers").addEventListener("input", () => {
    state.defaultMaxPlayers = Math.max(2, Math.min(254, Math.floor(Number($("defaultMaxPlayers").value) || 8)));
    markDirty(true);
  });
  $("roomTtlHours").addEventListener("input", () => {
    state.roomTtlMs = Math.max(60000, Math.round((Number($("roomTtlHours").value) || 6) * 3600000));
    markDirty(true);
  });

  $("saveBtn").addEventListener("click", saveChanges);
  $("discardBtn").addEventListener("click", () => loadAll().catch(() => {}));
  $("refreshBtn").addEventListener("click", () => loadAll().catch((e) => setStatus(appStatus, e.message, "err")));
  $("resetBtn").addEventListener("click", async () => {
    if (!confirm("Reset all overrides back to Worker env/code defaults?")) return;
    try {
      const data = await api("/api/v2/admin/config", { method: "DELETE" });
      state = { policies: data.policies, defaultMaxPlayers: data.defaultMaxPlayers, roomTtlMs: data.roomTtlMs };
      sourceBadge.textContent = "Defaults"; sourceBadge.className = "badge muted";
      markDirty(false); render();
      setStatus(appStatus, "Reverted to env/code defaults.", "ok");
    } catch (err) { setStatus(appStatus, err.message, "err"); }
  });

  $("liveRefreshBtn").addEventListener("click", () => api("/api/v2/admin/rooms").then(renderRooms).catch((e) => setStatus($("liveStatus"), e.message, "err")));
  $("statsRefreshBtn").addEventListener("click", () => api("/api/v2/admin/stats").then(renderStats).catch((e) => setStatus($("statsStatus"), e.message, "err")));
  $("statsClearBtn").addEventListener("click", async () => {
    if (!confirm("Clear recorded game activity stats?")) return;
    try {
      renderStats(await api("/api/v2/admin/stats", { method: "DELETE" }));
      setStatus($("statsStatus"), "Stats cleared.", "ok");
    } catch (err) { setStatus($("statsStatus"), err.message, "err"); }
  });

  $("turnRefreshBtn").addEventListener("click", async () => {
    try {
      $("turnRefreshBtn").disabled = true;
      setStatus($("turnStatus"), "Checking Cloudflare Analytics...");
      const d = await api("/api/v2/admin/turn", { method: "POST", body: JSON.stringify({ action: "refresh" }) });
      renderTurn(d);
      setStatus($("turnStatus"), d.usedBytes === null ? "No analytics data yet." : "Usage updated.", "ok");
    } catch (err) { setStatus($("turnStatus"), err.message, "err"); }
    finally { $("turnRefreshBtn").disabled = false; }
  });

  $("turnToggleBtn").addEventListener("click", async () => {
    const action = turnPausedNow ? "resume" : "pause";
    try {
      $("turnToggleBtn").disabled = true;
      const d = await api("/api/v2/admin/turn", { method: "POST", body: JSON.stringify({ action }) });
      renderTurn(d);
      setStatus($("turnStatus"), action === "pause" ? "TURN paused." : "TURN resumed.", "ok");
    } catch (err) { setStatus($("turnStatus"), err.message, "err"); }
    finally { $("turnToggleBtn").disabled = false; }
  });

  logoutBtn.addEventListener("click", () => {
    sessionStorage.removeItem(TOKEN_KEY);
    adminApp.classList.add("hidden");
    sourceBadge.classList.add("hidden");
    refreshBtn.classList.add("hidden");
    logoutBtn.classList.add("hidden");
    saveBar.classList.remove("show");
    loginCard.classList.remove("hidden");
    setStatus($("loginStatus"), "");
  });

  const filterInput = $("releaseFilter");
  if (filterInput) {
    filterInput.addEventListener("input", () => {
      const q = filterInput.value.trim().toLowerCase();
      document.querySelectorAll("#versionsList .ver-card").forEach((card) => {
        card.classList.toggle("hidden", !!q && !(card.dataset.game || "").includes(q));
      });
    });
  }

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && dirty && !adminApp.classList.contains("hidden")) {
      e.preventDefault();
      saveChanges();
    }
  });

  if (getToken()) {
    loadAll().catch(() => { sessionStorage.removeItem(TOKEN_KEY); });
  }
})();
</script>
</body>
</html>
`;
