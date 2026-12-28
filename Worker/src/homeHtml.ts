export const HOME_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>RoomRelay — Co-op Downloads &amp; Status</title>
<style>
  :root {
    --bg: #0b0e14;
    --panel: #131822;
    --panel-hover: #18202e;
    --border: #242d3e;
    --text: #e8edf7;
    --muted: #8a97b0;
    --accent: #f5b921;
    --accent-hover: #ffc940;
    --green: #22c55e;
    --red: #ef4444;
    --blue: #60a5fa;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    background: radial-gradient(circle at 20% 0%, #162033 0%, var(--bg) 55%);
    color: var(--text);
    min-height: 100vh;
    padding: 40px 18px 64px;
  }
  .wrap { max-width: 960px; margin: 0 auto; }
  header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 28px;
  }
  h1 {
    margin: 0 0 6px;
    font-size: 32px;
    letter-spacing: -0.03em;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .sub { margin: 0; color: var(--muted); font-size: 15px; max-width: 560px; line-height: 1.45; }
  .pills { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 6px 12px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    border: 1px solid var(--border);
    background: rgba(19,24,34,0.9);
    color: var(--muted);
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
  .dot.ok { background: var(--green); box-shadow: 0 0 8px rgba(34,197,94,0.65); }
  .dot.warn { background: var(--accent); box-shadow: 0 0 8px rgba(245,185,33,0.55); }
  .dot.err { background: var(--red); }

  .section-title {
    margin: 0 0 14px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
    font-weight: 600;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 14px;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    transition: border-color 0.15s, background 0.15s, transform 0.15s;
  }
  .card:hover { border-color: #36445f; background: var(--panel-hover); transform: translateY(-1px); }
  .card-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .game-name { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; text-transform: capitalize; }
  .ver {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px;
    font-weight: 600;
    color: var(--blue);
    background: rgba(96,165,250,0.1);
    border: 1px solid rgba(96,165,250,0.3);
    padding: 2px 8px;
    border-radius: 999px;
  }
  .notes { margin: 0; font-size: 13px; color: var(--muted); line-height: 1.45; min-height: 36px; }
  .meta { display: flex; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
  .tag {
    padding: 2px 8px;
    border-radius: 6px;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--border);
  }
  .actions { display: flex; gap: 8px; margin-top: 4px; flex-wrap: wrap; }
  a.btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 600;
    text-decoration: none;
    border: 1px solid var(--border);
    color: var(--text);
    background: #1d2534;
    transition: background 0.15s, border-color 0.15s;
  }
  a.btn:hover { background: #263146; border-color: #415170; }
  a.btn.primary { background: var(--accent); color: #111; border-color: var(--accent); }
  a.btn.primary:hover { background: var(--accent-hover); }
  .empty {
    background: var(--panel);
    border: 1px dashed var(--border);
    border-radius: 12px;
    padding: 28px;
    text-align: center;
    color: var(--muted);
    font-size: 14px;
  }
  footer {
    margin-top: 40px;
    padding-top: 18px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 13px;
    color: var(--muted);
  }
  footer a { color: var(--muted); text-decoration: none; }
  footer a:hover { color: var(--text); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>RoomRelay</h1>
      <p class="sub">Direct P2P room-code signaling and fallback relay for co-op game mods. Grab the latest mod release below.</p>
    </div>
    <div class="pills">
      <div class="pill"><span id="healthDot" class="dot"></span><span id="healthText">Checking...</span></div>
      <div class="pill"><span id="turnDot" class="dot"></span><span id="turnText">TURN: ...</span></div>
    </div>
  </header>

  <h2 class="section-title">Supported Games &amp; Downloads</h2>
  <div id="gamesGrid" class="grid">
    <div class="empty">Loading game catalog...</div>
  </div>

  <footer>
    <span>room-relay v2 • Cloudflare Workers + Durable Objects</span>
    <div style="display:flex;gap:16px">
      <a href="https://github.com/Disaac1/RoomRelay" target="_blank" rel="noopener">GitHub</a>
      <a href="/admin">Admin</a>
    </div>
  </footer>
</div>

<script>
(() => {
  const PRETTY_NAMES = {
    crack: "CRACK",
    bombanana: "BOMBANANA!",
    sts2: "Slay the Spire 2",
    "no-asteroids": "No Asteroids",
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  async function loadStatus() {
    const hDot = document.getElementById("healthDot");
    const hText = document.getElementById("healthText");
    const tDot = document.getElementById("turnDot");
    const tText = document.getElementById("turnText");
    try {
      const h = await fetch("/health").then((r) => r.json());
      if (h && h.ok) {
        hDot.className = "dot ok";
        hText.textContent = "Relay Online";
      } else {
        hDot.className = "dot err";
        hText.textContent = "Relay Degraded";
      }
    } catch {
      hDot.className = "dot err";
      hText.textContent = "Offline";
    }
    try {
      const t = await fetch("/api/v2/turn/status").then((r) => r.json());
      if (!t.turnConfigured || !t.turnEnabled) {
        tDot.className = "dot";
        tText.textContent = "TURN: Off";
      } else if (t.turnPaused) {
        tDot.className = "dot warn";
        tText.textContent = "TURN: Paused";
      } else {
        tDot.className = "dot ok";
        tText.textContent = "TURN: Active";
      }
    } catch {
      tDot.className = "dot";
      tText.textContent = "TURN: Unknown";
    }
  }

  async function loadCatalog() {
    const grid = document.getElementById("gamesGrid");
    try {
      const data = await fetch("/api/v2/catalog").then((r) => r.json());
      const games = Array.isArray(data.games) ? data.games : [];
      grid.innerHTML = "";
      if (games.length === 0) {
        grid.appendChild(el("div", "empty", "No games published yet."));
        return;
      }
      for (const g of games) {
        const card = el("div", "card");
        const top = el("div", "card-top");
        top.appendChild(el("div", "game-name", PRETTY_NAMES[g.id] || g.id));
        if (g.latestVersion) top.appendChild(el("span", "ver", "v" + g.latestVersion));
        card.appendChild(top);

        card.appendChild(el("p", "notes", g.releaseNotes || "Room Relay co-op support."));

        const meta = el("div", "meta");
        meta.appendChild(el("span", "tag", "Max " + (g.maxPlayers || 8) + " players"));
        meta.appendChild(el("span", "tag", g.allowRelay ? "P2P + WS Relay" : "P2P / WebRTC"));
        if (typeof g.openLobbies === "number" && g.openLobbies > 0) {
          meta.appendChild(el("span", "tag", g.openLobbies + " open " + (g.openLobbies === 1 ? "lobby" : "lobbies")));
        }
        card.appendChild(meta);

        const actions = el("div", "actions");
        if (g.downloadUrl) {
          const dl = el("a", "btn primary", "Download Mod");
          dl.href = g.downloadUrl;
          dl.target = "_blank";
          dl.rel = "noopener";
          actions.appendChild(dl);
        }
        if (g.latestVersion) {
          const rel = el("a", "btn", "Release Page");
          rel.href = "https://github.com/Disaac1/RoomRelay/releases/tag/" + encodeURIComponent(g.id + "-v" + g.latestVersion);
          rel.target = "_blank";
          rel.rel = "noopener";
          actions.appendChild(rel);
        }
        card.appendChild(actions);
        grid.appendChild(card);
      }
    } catch {
      grid.innerHTML = "";
      grid.appendChild(el("div", "empty", "Could not load catalog right now."));
    }
  }

  loadStatus();
  loadCatalog();
})();
</script>
</body>
</html>
`;
