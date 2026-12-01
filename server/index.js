// Infrastruktur-Dashboard — Express-Server mit Poll-Loop.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectServer } from './collector.js';
import { computeAlerts } from './alerts.js';
import { checkTcp, checkHttp, checkCert } from './checks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'servers.json'), 'utf8'));
config.servers = config.servers.map((s) => ({ ...s, ignoreFailedUnits: config.ignoreFailedUnits || [] }));

// Secrets (z. B. Homeserver-Passwort) — nur lokal, wird nie ans Frontend gegeben.
let secrets = {};
try {
  secrets = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'secrets.local.json'), 'utf8'));
} catch { /* optional */ }

// CLI: --port 7100 --host 127.0.0.1 (Kimi-Preview übergibt das so)
const args = process.argv.slice(2);
const argVal = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const PORT = Number(process.env.PORT || argVal('port', 7100));
const HOST = process.env.HOST || argVal('host', '0.0.0.0');

const POLL_MS = Math.max(10, Number(config.pollIntervalSec) || 30) * 1000;
const HISTORY_MAX = Number(config.historyPoints) || 240;
const LONG_MAX = 40320;              // ~14 Tage à 30 s
const STATS_FILE = path.join(ROOT, 'data', 'stats.json');

const state = {
  generatedAt: null,
  servers: {},        // id -> snapshot
  ports: {},          // id -> [{port,label,ok,ms}]
  webChecks: [],      // [{url,ok,status,ms}]
  cert: null,
  alerts: [],         // aktive Probleme (vom Alert-Engine)
  tailscale: [],      // gemergte Tailscale-Knoten beider Server
  history: {},        // id -> [{t,cpu,ram}]
  longHist: {},       // id -> [[ts, cpu, ram], ...] (persistiert)
  uptime: {},         // id -> { 'YYYY-MM-DD': [polls, online] } (persistiert)
  pollRunning: false,
};
for (const s of config.servers) {
  state.servers[s.id] = { id: s.id, name: s.name, online: false, error: 'noch keine Daten', collectedAt: null };
  state.ports[s.id] = (s.ports || []).map((p) => ({ ...p, ok: null, ms: null }));
  state.history[s.id] = [];
  state.longHist[s.id] = [];
  state.uptime[s.id] = {};
}

// Persistierte Statistik laden + Speicher-Helfer
function loadStats() {
  try {
    const d = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    for (const s of config.servers) {
      state.longHist[s.id] = d.longHist?.[s.id] || [];
      state.uptime[s.id] = d.uptime?.[s.id] || {};
    }
    console.log(`[infra-dashboard] Statistik geladen (${STATS_FILE})`);
  } catch { /* erste Ausführung */ }
}
function saveStats() {
  try {
    fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify({ longHist: state.longHist, uptime: state.uptime }));
  } catch (e) { console.error('Statistik speichern fehlgeschlagen:', e.message); }
}
function recordStats() {
  const now = Date.now();
  const day = new Date().toLocaleDateString('sv'); // YYYY-MM-DD (Ortszeit)
  for (const srv of config.servers) {
    const snap = state.servers[srv.id];
    if (!snap?.collectedAt) continue;
    const lh = state.longHist[srv.id];
    lh.push([now, snap.cpuPct ?? null, snap.mem?.pct ?? null]);
    if (lh.length > LONG_MAX) lh.splice(0, lh.length - LONG_MAX);
    const u = state.uptime[srv.id];
    u[day] = u[day] || [0, 0];
    u[day][0] += 1;
    if (snap.online) u[day][1] += 1;
  }
}
function uptimeSummary(id) {
  const days = Object.keys(state.uptime[id] || {}).sort();
  const pct = (from) => {
    let p = 0, o = 0;
    for (const d of days) {
      if (d >= from) { p += state.uptime[id][d][0]; o += state.uptime[id][d][1]; }
    }
    return p ? Math.round((o / p) * 1000) / 10 : null;
  };
  const today = new Date().toLocaleDateString('sv');
  const weekAgo = new Date(Date.now() - 7 * 86400000).toLocaleDateString('sv');
  const monthAgo = new Date(Date.now() - 30 * 86400000).toLocaleDateString('sv');
  return {
    tageErfasst: days.length,
    heute: pct(today),
    siebenTage: pct(weekAgo),
    dreißigTage: pct(monthAgo),
  };
}
loadStats();
setInterval(saveStats, 5 * 60 * 1000);
process.on('exit', saveStats);

const folderCache = new Map();

async function pollOnce() {
  if (state.pollRunning) return;
  state.pollRunning = true;
  try {
    // Server-Daten seriell (schont Tailscale/SSH), Ports parallel dazu
    for (const srv of config.servers) {
      const portChecks = Promise.all((srv.ports || []).map((p) => checkTcp(srv.host, p.port)));
      try {
        const snap = await collectServer(srv, secrets, folderCache);
        state.servers[srv.id] = snap;
        if (snap.online) {
          const h = state.history[srv.id];
          h.push({ t: snap.collectedAt, cpu: snap.cpuPct ?? null, ram: snap.mem?.pct ?? null });
          if (h.length > HISTORY_MAX) h.splice(0, h.length - HISTORY_MAX);
        }
      } catch (e) {
        state.servers[srv.id] = { ...state.servers[srv.id], online: false, error: String(e.message || e), collectedAt: new Date().toISOString() };
      }
      const ports = await portChecks;
      state.ports[srv.id] = (srv.ports || []).map((p, i) => ({ ...p, ok: ports[i].ok, ms: ports[i].ms }));
    }
    // Webchecks parallel
    state.webChecks = await Promise.all((config.webChecks || []).map((u) => checkHttp(u)));
    if (config.certCheckHost) state.cert = await checkCert(config.certCheckHost);
    state.alerts = computeAlerts({ servers: Object.values(state.servers), webChecks: state.webChecks, cert: state.cert });
    // Tailscale-Knoten beider Server mergen (Nachname gewinnt, online schlägt offline)
    const seen = new Map();
    for (const srv of config.servers) {
      for (const n of state.servers[srv.id]?.tailscale || []) {
        const prev = seen.get(n.name);
        if (!prev || (n.online && !prev.online)) seen.set(n.name, { ...n, via: state.servers[srv.id].name });
      }
    }
    state.tailscale = [...seen.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    state.generatedAt = new Date().toISOString();
    recordStats();
  } finally {
    state.pollRunning = false;
  }
}

const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(ROOT, 'public')));

app.get('/api/status', (_req, res) => {
  res.json({
    generatedAt: state.generatedAt,
    pollIntervalSec: POLL_MS / 1000,
    servers: config.servers.map((s) => ({
      ...state.servers[s.id],
      ports: state.ports[s.id],
    })),
    tailscale: state.tailscale,
    webChecks: state.webChecks,
    cert: state.cert,
  });
});

app.get('/api/history', (_req, res) => res.json(state.history));

app.get('/api/alerts', (_req, res) => {
  res.json({ generatedAt: state.generatedAt, alerts: state.alerts });
});

// Home-Assistant-Proxy: holt Zustände per Long-Lived-Token (nie ans Frontend geben)
app.get('/api/hass', async (_req, res) => {
  const token = secrets?.hassToken || process.env.HASS_TOKEN;
  if (!token || !config.hass?.url) {
    return res.json({ configured: false, ok: false, entities: [], message: 'Kein hassToken in config/secrets.local.json hinterlegt' });
  }
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(`${config.hass.url}/api/states`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!r.ok) return res.json({ configured: true, ok: false, status: r.status, entities: [] });
    const states = await r.json();
    const domains = new Set(config.hass.domains || []);
    const excludes = (config.hass.exclude || []).map((p) => new RegExp(p));
    const BAD_STATES = new Set(['unknown', 'unavailable', 'None', '']);
    const entities = states
      .filter((s) => domains.has(s.entity_id.split('.')[0]))
      .filter((s) => !BAD_STATES.has(s.state))
      .filter((s) => !excludes.some((re) => re.test(s.entity_id)))
      .map((s) => ({
        id: s.entity_id,
        name: s.attributes?.friendly_name || s.entity_id,
        state: s.state,
        unit: s.attributes?.unit_of_measurement || '',
        updated: s.last_updated,
      }))
      .slice(0, 300);
    res.json({ configured: true, ok: true, entities });
  } catch (e) {
    res.json({ configured: true, ok: false, error: String(e.message || e), entities: [] });
  }
});

app.get('/api/stats', (_req, res) => {
  // Langzeit-Historie für den Browser auf max. ~1500 Punkte verdichten
  const history = {};
  for (const s of config.servers) {
    const pts = state.longHist[s.id] || [];
    const step = Math.max(1, Math.ceil(pts.length / 1500));
    history[s.id] = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  }
  res.json({
    generatedAt: state.generatedAt,
    history,
    uptime: Object.fromEntries(config.servers.map((s) => [s.id, uptimeSummary(s.id)])),
  });
});

// Health ohne SSH — damit die Preview-Plattform den Server sieht
app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.listen(PORT, HOST, () => {
  console.log(`[infra-dashboard] läuft auf http://${HOST}:${PORT} — Poll alle ${POLL_MS / 1000}s`);
  pollOnce(); // erster Lauf sofort
  setInterval(pollOnce, POLL_MS);
});
