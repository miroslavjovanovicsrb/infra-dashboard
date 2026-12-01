// Collector: sammelt per SSH Live-Daten von beiden Servern und parsed sie.
import { buildSshConfig, runRemoteSession } from './ssh.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_RE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/;

function parseCpu(out) {
  const lines = (out || '').split('\n').filter((l) => l.startsWith('cpu '));
  if (lines.length < 2) return null;
  const read = (l) => {
    const p = l.trim().split(/\s+/).slice(1).map(Number);
    const idle = (p[3] || 0) + (p[4] || 0); // idle + iowait
    const total = p.reduce((a, b) => a + b, 0);
    return { idle, total };
  };
  const a = read(lines[0]), b = read(lines[1]);
  const dTotal = b.total - a.total, dIdle = b.idle - a.idle;
  if (dTotal <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 1000) / 10));
}

function parseMem(out) {
  const line = (out || '').split('\n').find((l) => l.startsWith('Mem:'));
  if (!line) return null;
  const p = line.split(/\s+/);
  const total = Number(p[1]), available = Number(p[6] ?? p[3]);
  const used = total - available;
  return { totalMb: total, usedMb: used, availMb: available, pct: total ? Math.round((used / total) * 1000) / 10 : null };
}

function parseDisks(out) {
  const rows = [];
  for (const l of (out || '').split('\n').slice(1)) {
    const p = l.trim().split(/\s+/);
    if (p.length < 6) continue;
    const [fs, size, used, avail, pctRaw, mount] = p;
    if (!/^\/dev\//.test(fs) && !fs.includes(':')) continue; // nur echte Devices/Netz-Mounts
    rows.push({ fs, size, used, avail, pct: parseInt(pctRaw, 10) || 0, mount });
  }
  return rows;
}

function parseTimers(out) {
  const timers = [];
  for (const l of (out || '').split('\n')) {
    const t = l.trim();
    if (!t) continue;
    const tok = t.split(/\s+/);
    if (tok.length < 8) continue;
    const activates = tok[tok.length - 1];
    const unit = tok[tok.length - 2];
    if (!unit.endsWith('.timer')) continue;
    const mid = tok.slice(0, -2);
    // Format: [Wt Datum Zeit TZ] [LEFT...] [Wt Datum Zeit TZ] [PASSED...]
    // (je nach systemctl-Version mit/ohne die Wörter "left"/"ago")
    let next = null, last = null, left = null, passed = null;
    if (DATE_RE.test(mid[1] || '')) {
      next = `${mid[1]} ${mid[2]}`;
      // Suche den Beginn der LAST-Spalte: zweites Vorkommen von Wochentag+Datum
      let lastStart = -1;
      for (let i = 4; i < mid.length - 1; i++) {
        if (WEEKDAY_RE.test(mid[i]) && DATE_RE.test(mid[i + 1])) { lastStart = i; break; }
      }
      if (lastStart > 0) {
        const leftToks = mid.slice(4, lastStart).filter((w) => w !== 'left');
        left = leftToks.join(' ') || null;
        last = `${mid[lastStart + 1]} ${mid[lastStart + 2]}`;
        const passToks = mid.slice(lastStart + 4).filter((w) => w !== 'ago');
        passed = passToks.join(' ') || null;
      } else {
        const rest = mid.slice(4);
        if (rest[0] === 'n/a' || rest[0] === '-') {
          last = 'n/a';
        } else {
          left = rest.filter((w) => w !== 'left').join(' ') || null;
        }
      }
    } else if (mid[0] === 'n/a') {
      next = 'n/a';
    }
    timers.push({ unit, activates, next, left, last, passed, raw: t });
  }
  return timers;
}

function parseServices(out, patterns) {
  const res = [];
  const regexes = (patterns || []).map((p) => new RegExp(p));
  for (const l of (out || '').split('\n')) {
    const t = l.trim().replace(/^●\s+/, '');
    if (!t) continue;
    const p = t.split(/\s+/);
    if (p.length < 4) continue;
    const [unit, load, active, sub] = p;
    if (!unit.endsWith('.service')) continue;
    if (!regexes.some((r) => r.test(unit))) continue;
    res.push({ unit, load, active, sub, description: p.slice(4).join(' ') });
  }
  return res;
}

function parseFailed(out) {
  const rows = [];
  for (const l of (out || '').split('\n')) {
    const t = l.trim().replace(/^●\s+/, '');
    if (!t) continue;
    const p = t.split(/\s+/);
    if (p.length >= 4 && (p[0].endsWith('.service') || p[0].endsWith('.timer'))) {
      rows.push({ unit: p[0], active: p[2], sub: p[3], description: p.slice(4).join(' ') });
    }
  }
  return rows;
}

function parseDu(out, folders) {
  const map = {};
  for (const l of (out || '').split('\n')) {
    const m = l.trim().match(/^(\S+)\s+(\/.+)$/);
    if (m) map[m[2]] = m[1];
  }
  return (folders || []).map((f) => ({ path: f.path, label: f.label, size: map[f.path] ?? null }));
}

function parseDocker(out) {
  const rows = [];
  for (const l of (out || '').split('\n')) {
    const t = l.trim();
    if (!t) continue;
    const p = t.split('|');
    if (p.length >= 3) rows.push({ name: p[0], status: p[1], image: p[2] });
  }
  return rows;
}

function parseSystemctlShow(out) {
  const map = new Map();
  for (const block of (out || '').split(/\n\s*\n/)) {
    const rec = {};
    for (const line of block.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) rec[line.slice(0, i)] = line.slice(i + 1);
    }
    if (!rec.Id) continue;
    const ts = (s) => { const m = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(s || ''); return m ? m[1] : null; };
    const active = rec.ActiveState === 'active';
    map.set(rec.Id, {
      unit: rec.Id,
      active,
      sub: rec.SubState,
      exitCode: rec.ExecMainStatus === '' ? null : Number(rec.ExecMainStatus),
      runningSince: active ? ts(rec.ActiveEnterTimestamp) : null,
      lastRun: active ? ts(rec.ActiveEnterTimestamp) : ts(rec.InactiveEnterTimestamp),
    });
  }
  return [...map.values()];
}

function parseTailscaleJson(out) {
  try {
    const j = JSON.parse(out || '{}');
    const nodes = [];
    const mk = (p, isSelf) => ({
      name: p.HostName || p.DNSName || '?',
      online: isSelf ? true : p.Online === true,
      ip: (p.TailscaleIPs || [])[0] || null,
      lastSeen: p.LastSeen || null,
      os: p.OS || null,
      self: !!isSelf,
    });
    if (j.Self) nodes.push(mk(j.Self, true));
    for (const key of Object.keys(j.Peer || {})) nodes.push(mk(j.Peer[key], false));
    return nodes;
  } catch { return []; }
}

function parseWebBackups(out) {
  const rows = [];
  for (const l of (out || '').split('\n')) {
    const p = l.trim().split(/\s+/);
    if (p.length === 3) rows.push({ dir: p[0], files: Number(p[1]), newestEpoch: Number(p[2]) || null });
  }
  return rows;
}

function parseHaBackups(out) {
  const p = (out || '').trim().split(/\s+/);
  if (p.length >= 3) return { count: Number(p[0]), newestEpoch: Number(p[1]) || null, newestSize: Number(p[2]) || null };
  return null;
}

function parseTop(out) {
  const SKIP = new Set(['ps', 'awk', 'head', 'cat', 'sleep', 'tail', 'wc', 'sort']);
  const rows = [];
  for (const l of (out || '').split('\n')) {
    const p = l.trim().split(/\s+/);
    if (p.length >= 3 && !isNaN(Number(p[0]))) {
      const comm = p.slice(2).join(' ');
      if (SKIP.has(comm)) continue;
      rows.push({ cpu: Number(p[0]), mem: Number(p[1]), comm });
    }
    if (rows.length >= 5) break;
  }
  return rows;
}

function parseTraffic(out) {
  const parts = (out || '').split('---');
  if (parts.length < 2) return [];
  const read = (s) => {
    const m = new Map();
    for (const l of s.split('\n')) {
      const p = l.trim().split(/\s+/);
      if (p.length >= 3 && p[0] !== 'lo') m.set(p[0], { rx: Number(p[1]), tx: Number(p[2]) });
    }
    return m;
  };
  const a = read(parts[0]), b = read(parts[1]);
  const rows = [];
  for (const [iface, end] of b) {
    const start = a.get(iface);
    if (!start) continue;
    rows.push({
      iface,
      rxKBs: Math.max(0, (end.rx - start.rx) / 1.5 / 1024),
      txKBs: Math.max(0, (end.tx - start.tx) / 1.5 / 1024),
    });
  }
  return rows.sort((x, y) => (y.rxKBs + y.txKBs) - (x.rxKBs + x.txKBs)).slice(0, 6);
}

function parseMeta(out) {
  const lines = (out || '').split('\n').map((s) => s.trim()).filter(Boolean);
  // hostname; uptime -p; uptime -s; nproc; loadavg
  const loadParts = (lines[4] || '').split(/\s+/);
  return {
    hostname: lines[0] || null,
    uptimePretty: (lines[1] || '').replace(/^up /, ''),
    bootTime: lines[2] || null,
    cores: Number(lines[3]) || null,
    load: loadParts.length >= 3 ? { m1: loadParts[0], m5: loadParts[1], m15: loadParts[2] } : null,
  };
}

function buildCommands(srv) {
  const cmds = [
    'hostname; uptime -p 2>/dev/null; uptime -s 2>/dev/null; nproc; cat /proc/loadavg',
    "grep '^cpu ' /proc/stat; sleep 1.5; grep '^cpu ' /proc/stat",
    'free -m',
    'df -hP -x tmpfs -x devtmpfs -x squashfs 2>/dev/null',
    'systemctl list-timers --all --no-legend --no-pager 2>/dev/null | head -60',
    'systemctl list-units --type=service --all --no-legend --no-pager 2>/dev/null',
    'systemctl --failed --no-legend --no-pager 2>/dev/null',
  ];
  const folderList = (srv.folders || []).map((f) => f.path).join(' ');
  cmds.push(`du -sh ${folderList} 2>/dev/null`);
  cmds.push("(docker ps --format '{{.Names}}|{{.Status}}|{{.Image}}' 2>/dev/null || sudo -n docker ps --format '{{.Names}}|{{.Status}}|{{.Image}}' 2>/dev/null)");
  // 9: letzte Läufe/Ergebnisse der Projektdienste (Muster einzeln quoten —
  //     gemischte exakte Namen + Muster werden von list-unit-files nicht korrekt gefiltert)
  const patterns = (srv.showUnits || '').split(/\s+/).filter(Boolean).map((p) => `'${p}'`).join(' ');
  cmds.push(`for u in $(systemctl list-unit-files --no-legend ${patterns} | awk '{print $1}'); do systemctl show "$u" -p Id,ActiveState,SubState,ExecMainStatus,ActiveEnterTimestamp,InactiveEnterTimestamp 2>/dev/null; echo; done`);
  // 10: Fehler der letzten 24 h
  cmds.push('journalctl -p err --since "24 hours ago" --no-pager -q -o short-iso 2>/dev/null | tail -n 30');
  // 11: Tailscale-Netz
  cmds.push('tailscale status --json 2>/dev/null | head -c 40000');
  // 12: Backup-Informationen
  if (srv.extras?.webBackups) {
    cmds.push("for d in homepage-dist-backup homepage-src-backup hermes-website; do n=$(find /home/jovanovic/$d -type f 2>/dev/null | wc -l); newest=$(find /home/jovanovic/$d -type f -printf '%T@\\n' 2>/dev/null | sort -rn | head -1); echo \"$d $n ${newest%.*}\"; done");
  } else if (srv.extras?.haBackups) {
    cmds.push('cnt=$(ls /home/jovanovic/homeassistant/config/backups/*.tar 2>/dev/null | wc -l); newest=$(ls -t /home/jovanovic/homeassistant/config/backups/*.tar 2>/dev/null | head -1); if [ -n "$newest" ]; then stat -c "%Y %s" "$newest" | awk -v c="$cnt" \'{print c" "$1" "$2}\'; else echo "$cnt 0 0"; fi');
  } else {
    cmds.push('true');
  }
  // 13: Top-Prozesse nach CPU
  cmds.push("ps -eo pcpu,pmem,comm --sort=-pcpu --no-headers | head -5");
  // 14: Netzwerk-Traffic (zwei /proc/net/dev-Abfragen 1,5 s auseinander)
  cmds.push(`cat /proc/net/dev | awk 'NR>2 {gsub(":","",$1); if ($1 != "lo") print $1, $2, $10}'; sleep 1.5; echo ---; cat /proc/net/dev | awk 'NR>2 {gsub(":","",$1); if ($1 != "lo") print $1, $2, $10}'`);

  if (srv.extras?.demoInbox) cmds.push(`ls -1 ${srv.extras.demoInbox} 2>/dev/null | wc -l`);
  if (srv.extras?.fahrzeugeJson) {
    cmds.push(`python3 -c "import json,sys; d=json.load(open('${srv.extras.fahrzeugeJson}')); print(len(d) if isinstance(d,list) else len(d.get('fahrzeuge', d)))" 2>/dev/null`);
  }
  if (srv.extras?.ollama) cmds.push('curl -s -m 4 http://localhost:11434/api/tags 2>/dev/null | head -c 4000');
  if (srv.extras?.haVersionFile) cmds.push(`cat ${srv.extras.haVersionFile} 2>/dev/null`);
  if (srv.extras?.haUpdateLog) cmds.push(`tail -n 12 ${srv.extras.haUpdateLog} 2>/dev/null`);
  return cmds;
}

export async function collectServer(srv, secrets, folderCache) {
  const snap = {
    id: srv.id,
    name: srv.name,
    role: srv.role,
    location: srv.location,
    hardware: srv.hardware,
    host: srv.host,
    lanIp: srv.lanIp,
    online: false,
    error: null,
    collectedAt: new Date().toISOString(),
  };

  const sshCfg = buildSshConfig({ ...srv.ssh, host: srv.host }, secrets);
  if (sshCfg.error) {
    snap.error = sshCfg.error;
    return snap;
  }

  // Ordnergrößen nur alle 10 Minuten neu messen (du kann bei großen Shares dauern)
  const cacheKey = srv.id;
  const cached = folderCache.get(cacheKey);
  const foldersFresh = cached && Date.now() - cached.at < 10 * 60 * 1000;

  const cmds = buildCommands(srv);
  const outs = await runRemoteSession(sshCfg, cmds, 25000);

  const firstErr = outs.find((o) => o.error)?.error;
  if (outs.every((o) => o.error)) {
    snap.error = firstErr || 'SSH fehlgeschlagen';
    return snap;
  }

  snap.online = true;
  snap.meta = parseMeta(outs[0].stdout);
  snap.cpuPct = parseCpu(outs[1].stdout);
  snap.mem = parseMem(outs[2].stdout);
  snap.disks = parseDisks(outs[3].stdout);
  snap.timers = parseTimers(outs[4].stdout);
  snap.services = parseServices(outs[5].stdout, srv.servicePatterns);
  snap.failed = parseFailed(outs[6].stdout).filter((f) => !(srv.ignoreFailedUnits || []).includes(f.unit));

  if (foldersFresh) {
    snap.folders = cached.data;
  } else {
    snap.folders = parseDu(outs[7].stdout, srv.folders);
    folderCache.set(cacheKey, { at: Date.now(), data: snap.folders });
  }

  snap.docker = parseDocker(outs[8].stdout);
  if (outs[8].error || (!outs[8].ok && !outs[8].stdout)) snap.dockerNote = 'docker nicht abfragbar (Rechte?)';

  snap.serviceRuns = parseSystemctlShow(outs[9].stdout);
  snap.errors24h = (outs[10].stdout || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-30);
  snap.tailscale = parseTailscaleJson(outs[11].stdout);
  if (srv.extras?.webBackups) snap.webBackups = parseWebBackups(outs[12].stdout);
  if (srv.extras?.haBackups) snap.haBackups = parseHaBackups(outs[12].stdout);
  snap.topProcesses = parseTop(outs[13].stdout);
  snap.netTraffic = parseTraffic(outs[14].stdout);

  let idx = 15;
  const ex = srv.extras || {};
  if (ex.demoInbox) { snap.demoInboxCount = Number((outs[idx].stdout || '').trim()) || 0; idx++; }
  if (ex.fahrzeugeJson) {
    const n = Number((outs[idx].stdout || '').trim());
    snap.fahrzeugCount = Number.isFinite(n) && outs[idx].ok ? n : null;
    idx++;
  }
  if (ex.ollama) {
    try {
      const tags = JSON.parse(outs[idx].stdout || '{}');
      snap.ollamaModels = (tags.models || []).map((m) => m.name);
    } catch { snap.ollamaModels = []; }
    idx++;
  }
  if (ex.haVersionFile) { snap.haVersion = (outs[idx].stdout || '').trim() || null; idx++; }
  if (ex.haUpdateLog) { snap.haUpdateLog = (outs[idx].stdout || '').trim() || null; idx++; }

  return snap;
}
