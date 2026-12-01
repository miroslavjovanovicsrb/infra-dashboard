// Infrastruktur-Dashboard — Frontend
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtMb = (mb) => (mb >= 1024 ? (mb / 1024).toFixed(1).replace('.', ',') + ' GB' : mb + ' MB');
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'medium' }) : '—');

function colorFor(pct) {
  if (pct == null) return 'var(--muted)';
  if (pct < 70) return 'var(--ok)';
  if (pct < 90) return 'var(--warn)';
  return 'var(--crit)';
}

function gaugeSVG(pct, size = 92) {
  const p = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const r = (size - 12) / 2;
  const c = 2 * Math.PI * r;
  const off = c * (1 - p / 100);
  const color = colorFor(pct);
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--panel-2)" stroke-width="9"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="9"
        stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}"
        transform="rotate(-90 ${size / 2} ${size / 2})"/>
      <text x="50%" y="50%" dominant-baseline="central" text-anchor="middle"
        fill="${color}" font-size="${size * 0.2}" font-weight="700">${pct == null ? '—' : Math.round(pct) + '%'}</text>
    </svg>`;
}

function sparklineSVG(points, w = 260, h = 44) {
  const series = [
    { key: 'cpu', color: '#58a6ff' },
    { key: 'ram', color: '#3fb950' },
  ];
  let paths = '';
  for (const s of series) {
    const vals = points.filter((p) => p[s.key] != null);
    if (vals.length < 2) continue;
    const step = w / (vals.length - 1);
    const d = vals.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${(h - (p[s.key] / 100) * h).toFixed(1)}`).join(' ');
    paths += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.6"/>`;
  }
  return `<svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="background:var(--panel-2);border-radius:6px">${paths || '<text x="8" y="24" fill="var(--muted)" font-size="11">sammle Verlauf …</text>'}</svg>`;
}

function serviceDot(s) {
  if (s.active === 'active' && s.sub === 'running') return 'ok';
  if (s.active === 'failed') return 'crit';
  if (s.active === 'active') return 'warn'; // z. B. active/exited (oneshot)
  return 'mut';
}

// "2026-12-01 14:32:33" → lesbares Datum (Server und Browser laufen beide auf Europe/Berlin)
function shortTs(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return isNaN(d) ? ts : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function ageStr(tsOrEpoch) {
  let ms;
  if (typeof tsOrEpoch === 'number') ms = Date.now() - tsOrEpoch * 1000;
  else { const d = new Date(tsOrEpoch); ms = Date.now() - d.getTime(); }
  if (isNaN(ms) || ms < 0) return '—';
  const h = ms / 3600000;
  if (h < 1) return 'vor ' + Math.max(1, Math.round(ms / 60000)) + ' Min';
  if (h < 48) return 'vor ' + Math.round(h) + ' h';
  return 'vor ' + Math.round(h / 24) + ' T';
}
function dotForAge(ageH, okBelow = 26, warnBelow = 50) {
  if (ageH == null) return 'mut';
  if (ageH < okBelow) return 'ok';
  if (ageH < warnBelow) return 'warn';
  return 'crit';
}

function renderServer(srv, history) {
  const online = srv.online;
  const badge = online ? '<span class="badge ok">online</span>' : '<span class="badge crit">offline</span>';
  const memPct = srv.mem?.pct ?? null;
  const diskMain = (srv.disks || []).find((d) => d.mount === '/') || (srv.disks || [])[0];

  let html = `
  <div class="panel server-card">
    <div class="server-head">
      <div>
        <div class="server-title"><h2>${esc(srv.name)}</h2>${badge}</div>
        <div class="server-meta">
          <b>${esc(srv.role)}</b><br>
          ${esc(srv.location)} · ${esc(srv.hardware)}<br>
          <span class="mono">${esc(srv.host)}</span>${srv.lanIp ? ` · LAN <span class="mono">${esc(srv.lanIp)}</span>` : ''}
          ${srv.meta?.hostname ? ` · Host: <span class="mono">${esc(srv.meta.hostname)}</span>` : ''}
        </div>
      </div>
      <div class="muted small" style="text-align:right">
        ${srv.collectedAt ? 'Stand: ' + fmtTime(srv.collectedAt) : ''}
        ${srv.meta?.uptimePretty ? '<br>Uptime: ' + esc(srv.meta.uptimePretty) : ''}
      </div>
    </div>`;

  if (!online) {
    html += `<div class="error-box">⚠ ${esc(srv.error || 'nicht erreichbar')}
      ${srv.id === 'homeserver' ? '<br><span class="small muted">Hinweis: Passwort-Auth — Passwort in <span class="mono">config/secrets.local.json</span> als <span class="mono">{"homeserverPassword":"…"}</span> hinterlegen oder ENV HOMESERVER_SSH_PASSWORD setzen.</span>' : ''}
    </div>`;
  } else {
    html += `
    <div class="gauges">
      <div class="gauge">${gaugeSVG(srv.cpuPct)}<div class="g-label">CPU</div>
        <div class="g-sub">${srv.meta?.cores ?? '?'} Kerne · Load ${esc(srv.meta?.load?.m1 ?? '—')} / ${esc(srv.meta?.load?.m5 ?? '—')} / ${esc(srv.meta?.load?.m15 ?? '—')}</div></div>
      <div class="gauge">${gaugeSVG(memPct)}<div class="g-label">RAM</div>
        <div class="g-sub">${srv.mem ? fmtMb(srv.mem.usedMb) + ' / ' + fmtMb(srv.mem.totalMb) : '—'}</div></div>
      <div class="gauge">${gaugeSVG(diskMain?.pct ?? null)}<div class="g-label">Festplatte ${diskMain ? esc(diskMain.mount) : ''}</div>
        <div class="g-sub">${diskMain ? esc(diskMain.used) + ' / ' + esc(diskMain.size) + ' (' + esc(diskMain.avail) + ' frei)' : '—'}</div></div>
    </div>
    <div class="sparkline-box">
      <div class="g-label">Verlauf (blau = CPU, grün = RAM, letzte Messpunkte)</div>
      ${sparklineSVG(history || [])}
    </div>`;

    // Extras
    const extras = [];
    if (srv.demoInboxCount != null) extras.push(`Demo-Inbox: <b>${srv.demoInboxCount}</b> Datei(en)`);
    if (srv.fahrzeugCount != null) extras.push(`Demo-Fahrzeuge: <b>${srv.fahrzeugCount}</b>`);
    if (srv.ollamaModels) extras.push(`Ollama-Modelle: ${srv.ollamaModels.length ? srv.ollamaModels.map((m) => `<span class="chip mono">${esc(m)}</span>`).join('') : '—'}`);
    if (srv.haVersion) extras.push(`Home Assistant: <b class="mono">${esc(srv.haVersion)}</b>`);
    if (extras.length) html += `<div style="margin-top:10px">${extras.map((e) => `<div class="small">${e}</div>`).join('')}</div>`;

    // Festplatten
    if (srv.disks?.length) {
      html += `<h3>Festplatten</h3><table><tr><th>Mount</th><th>Größe</th><th>Belegt</th><th>Frei</th><th style="width:40%">Auslastung</th></tr>`;
      for (const d of srv.disks) {
        html += `<tr><td class="mono">${esc(d.mount)}</td><td>${esc(d.size)}</td><td>${esc(d.used)}</td><td>${esc(d.avail)}</td>
          <td><div class="diskbar"><div style="width:${d.pct}%;background:${colorFor(d.pct)}"></div></div></td></tr>`;
      }
      html += '</table>';
    }

    // Ordner
    if (srv.folders?.length) {
      html += `<h3>Ordner</h3><table><tr><th>Pfad</th><th>Inhalt</th><th>Größe</th></tr>`;
      for (const f of srv.folders) {
        html += `<tr><td class="mono">${esc(f.path)}</td><td class="muted">${esc(f.label)}</td><td><b>${esc(f.size ?? '—')}</b></td></tr>`;
      }
      html += '</table>';
    }

    // Dienste + Timer nebeneinander
    html += '<div class="cols">';

    html += '<div><h3>Systemd-Dienste</h3>';
    if (srv.failed?.length) {
      html += `<div class="error-box" style="margin:0 0 8px">Fehlgeschlagene Units: ${srv.failed.map((f) => `<span class="mono">${esc(f.unit)}</span>`).join(', ')}</div>`;
    }
    const runs = new Map((srv.serviceRuns || []).map((r) => [r.unit, r]));
    if (srv.services?.length) {
      html += '<div class="table-scroll"><table><tr><th></th><th>Dienst</th><th>Status</th><th>Letzter Lauf</th><th>Ergebnis</th></tr>';
      const sorted = [...srv.services].sort((a, b) => (a.active === 'failed' ? -1 : b.active === 'failed' ? 1 : a.unit.localeCompare(b.unit)));
      for (const s of sorted) {
        const r = runs.get(s.unit);
        let runTxt = '<span class="muted">—</span>', resTxt = '<span class="muted">—</span>', resCls = 'mut';
        if (r) {
          if (r.active && r.sub === 'running') {
            runTxt = 'läuft seit ' + esc(shortTs(r.runningSince));
            resTxt = 'OK'; resCls = 'ok';
          } else {
            runTxt = esc(ageStr(r.lastRun)) + ' <span class="muted">(' + esc(shortTs(r.lastRun)) + ')</span>';
            if (r.exitCode === 0) { resTxt = 'OK'; resCls = 'ok'; }
            else if (r.exitCode != null) { resTxt = 'Fehler (' + r.exitCode + ')'; resCls = 'crit'; }
          }
        }
        html += `<tr><td><span class="dot ${serviceDot(s)}"></span></td><td class="mono">${esc(s.unit)}</td><td class="muted">${esc(s.active)}/${esc(s.sub)}</td><td>${runTxt}</td><td><span class="dot ${resCls}"></span>${resTxt}</td></tr>`;
      }
      html += '</table></div>';
    } else html += '<div class="muted small">keine Daten</div>';
    html += '</div>';

    html += '<div><h3>Timer / Skript-Zeitpläne</h3>';
    if (srv.timers?.length) {
      html += '<div class="table-scroll"><table><tr><th>Timer</th><th>Nächster Lauf</th><th>in</th><th>Letzter Lauf</th></tr>';
      const interesting = srv.timers.filter((t) => /ah-|talos|demo|ha-|backup/i.test(t.unit));
      const rest = srv.timers.filter((t) => !interesting.includes(t));
      const show = [...interesting, ...rest];
      for (const t of show) {
        const hl = interesting.includes(t) ? ' style="color:var(--accent-2)"' : '';
        html += `<tr><td class="mono"${hl}>${esc(t.unit)}</td>
          <td class="mono">${esc(shortTs(t.next))}</td>
          <td class="muted">${esc(t.left ?? '—')}</td>
          <td class="mono muted">${esc(shortTs(t.last))}${t.passed ? ` <span class="muted">(vor ${esc(t.passed)})</span>` : ''}</td></tr>`;
      }
      html += '</table></div>';
    } else html += '<div class="muted small">keine Timer</div>';
    html += '</div>';

    html += '</div>'; // cols

    // Docker
    if (srv.docker?.length || srv.dockerNote) {
      html += `<h3>Docker-Container</h3>`;
      if (srv.docker?.length) {
        html += '<div class="table-scroll"><table><tr><th></th><th>Container</th><th>Image</th><th>Status</th></tr>';
        for (const c of srv.docker) {
          const ok = /^up/i.test(c.status);
          html += `<tr><td><span class="dot ${ok ? 'ok' : 'crit'}"></span></td><td class="mono">${esc(c.name)}</td><td class="mono muted">${esc(c.image)}</td><td class="muted">${esc(c.status)}</td></tr>`;
        }
        html += '</table></div>';
      } else html += `<div class="muted small">${esc(srv.dockerNote || 'keine Container')}</div>`;
    }

    // Top-Prozesse & Netzwerk
    if (srv.topProcesses?.length || srv.netTraffic?.length) {
      html += '<div class="cols">';
      if (srv.topProcesses?.length) {
        html += '<div><h3>Top-Prozesse (CPU)</h3><table><tr><th>Prozess</th><th>CPU</th><th>RAM</th></tr>';
        for (const p of srv.topProcesses) {
          html += `<tr><td class="mono">${esc(p.comm)}</td><td>${p.cpu.toFixed(1)} %</td><td class="muted">${p.mem.toFixed(1)} %</td></tr>`;
        }
        html += '</table></div>';
      }
      if (srv.netTraffic?.length) {
        html += '<div><h3>Netzwerk-Traffic</h3><table><tr><th>Interface</th><th>↓ Empfang</th><th>↑ Senden</th></tr>';
        for (const n of srv.netTraffic) {
          const f = (k) => (k >= 1024 ? (k / 1024).toFixed(1).replace('.', ',') + ' MB/s' : Math.round(k) + ' kB/s');
          html += `<tr><td class="mono">${esc(n.iface)}</td><td>${f(n.rxKBs)}</td><td class="muted">${f(n.txKBs)}</td></tr>`;
        }
        html += '</table></div>';
      }
      html += '</div>';
    }

    // HA Update-Log
    if (srv.haUpdateLog) {
      html += `<h3>Auto-Update-Log (ha-update.log)</h3><div class="logbox">${esc(srv.haUpdateLog)}</div>`;
    }

    // Fehler der letzten 24 h
    const errs = (srv.errors24h || []).filter((l) => !/systemd-networkd-wait-online/.test(l));
    const noise = (srv.errors24h || []).length - errs.length;
    html += `<details class="errdetails"><summary>Journal-Fehler (24 h): <b>${errs.length}</b>${noise ? ` <span class="muted small">(+${noise} bekannte harmloser Meldung${noise > 1 ? 'en' : ''} ausgeblendet)</span>` : ''}</summary>`;
    html += errs.length
      ? `<div class="logbox">${esc(errs.join('\n'))}</div>`
      : '<div class="muted small" style="padding:6px 0">keine Fehler 🎉</div>';
    html += '</details>';
  }

  // Ports (auch bei offline sichtbar)
  if (srv.ports?.length) {
    html += `<h3>Port-Erreichbarkeit <span class="muted small">(vom Dashboard-Rechner)</span></h3><div>`;
    for (const p of srv.ports) {
      const cls = p.ok == null ? 'mut' : p.ok ? 'ok' : 'crit';
      html += `<span class="chip"><span class="dot ${cls}"></span><span class="mono">:${p.port}</span> ${esc(p.label)}${p.ok && p.ms != null ? ` <span class="muted">(${p.ms} ms)</span>` : ''}</span>`;
    }
    html += '</div>';
  }

  html += '</div>';
  return html;
}

function renderAlerts(data) {
  const box = $('#alerts');
  const items = [];
  let hasCrit = false;
  for (const srv of data.servers || []) {
    if (!srv.online && srv.error && !/Passwort|noch keine Daten/.test(srv.error)) {
      items.push(`🔴 <b>${esc(srv.name)}</b>: ${esc(srv.error)}`);
      hasCrit = true;
    }
    for (const f of srv.failed || []) {
      items.push(`🔴 <b>${esc(srv.name)}</b>: Unit fehlgeschlagen — <span class="mono">${esc(f.unit)}</span>`);
      hasCrit = true;
    }
    for (const d of srv.disks || []) {
      if (d.pct >= 90) { items.push(`🔴 <b>${esc(srv.name)}</b>: Festplatte ${esc(d.mount)} zu ${d.pct} % belegt`); hasCrit = true; }
      else if (d.pct >= 80) items.push(`🟡 <b>${esc(srv.name)}</b>: Festplatte ${esc(d.mount)} zu ${d.pct} % belegt`);
    }
  }
  for (const w of data.webChecks || []) {
    if (!w.ok) { items.push(`🔴 Webseite nicht erreichbar: <span class="mono">${esc(w.url)}</span>${w.status ? ' (HTTP ' + w.status + ')' : ''}`); hasCrit = true; }
  }
  if (data.cert?.ok && data.cert.daysLeft < 30) items.push(`🟡 SSL-Zertifikat läuft in ${data.cert.daysLeft} Tagen ab (${esc(data.cert.expires)})`);
  if (data.cert && !data.cert.ok) { items.push(`🔴 SSL-Zertifikat nicht prüfbar: ${esc(data.cert.error || '')}`); hasCrit = true; }

  box.classList.toggle('hidden', items.length === 0);
  box.classList.toggle('warn-only', items.length > 0 && !hasCrit);
  box.innerHTML = items.map((i) => `<div>${i}</div>`).join('');
}

function renderWeb(data) {
  const wrap = $('#webchecks');
  wrap.innerHTML = (data.webChecks || []).map((w) => `
    <div class="webcheck">
      <span class="dot ${w.ok ? 'ok' : 'crit'}"></span><span class="wc-url">${esc(w.url.replace(/^https?:\/\//, ''))}</span>
      <div class="muted small">${w.ok ? 'HTTP ' + w.status + ' · ' + w.ms + ' ms' : 'Fehler' + (w.status ? ' (HTTP ' + w.status + ')' : '') + (w.error ? ' — ' + esc(w.error) : '')}</div>
    </div>`).join('') || '<span class="muted">keine Checks konfiguriert</span>';
  $('#cert').innerHTML = data.cert?.ok
    ? `SSL-Zertifikat: gültig bis <b>${esc(data.cert.expires)}</b> (noch ${data.cert.daysLeft} Tage)`
    : data.cert ? `SSL-Zertifikat: ${esc(data.cert.error || 'unbekannt')}` : '';
}

function renderTailscale(nodes) {
  const el = $('#tailscale');
  if (!nodes?.length) { el.innerHTML = '<span class="muted small">keine Tailscale-Daten</span>'; return; }
  el.innerHTML = '<table><tr><th></th><th>Node</th><th>Tailscale-IP</th><th>Letzter Kontakt</th><th></th></tr>' +
    nodes.map((n) => `<tr>
      <td><span class="dot ${n.online ? 'ok' : 'crit'}"></span></td>
      <td class="mono">${esc(n.name)}${n.self ? ' <span class="muted small">(dieser Node)</span>' : ''}</td>
      <td class="mono">${esc(n.ip || '—')}</td>
      <td class="muted">${n.online ? 'online' : esc(shortTs((n.lastSeen || '').replace('T', ' ').slice(0, 19)) || '—')}</td>
      <td class="muted small">${esc(n.os || '')}</td>
    </tr>`).join('') + '</table>';
}

function renderBackups(status) {
  const el = $('#backups');
  const srv = Object.fromEntries((status.servers || []).map((s) => [s.id, s]));
  let html = '<table><tr><th></th><th>Backup</th><th>Alter / letzter Lauf</th><th>Stand</th></tr>';

  // HA-Backups (Homeserver)
  const hb = srv.homeserver?.haBackups;
  if (hb?.newestEpoch) {
    const ageH = (Date.now() / 1000 - hb.newestEpoch) / 3600;
    html += `<tr><td><span class="dot ${dotForAge(ageH)}"></span></td><td>HA-Auto-Backup <span class="muted small">(${hb.count} Stück)</span></td>
      <td>${esc(ageStr(hb.newestEpoch))} <span class="muted">(${(hb.newestSize / 1048576).toFixed(0)} MB)</span></td>
      <td class="muted">täglich ~05:00 Uhr</td></tr>`;
  }

  // Backup-Dienste ACEMAGIC
  const runs = new Map((srv.acemagic?.serviceRuns || []).map((r) => [r.unit, r]));
  for (const unit of ['ah-backup-zip.service', 'ah-usb-backup.service', 'ah-cloud.service']) {
    const r = runs.get(unit);
    if (!r?.lastRun) continue;
    const ok = r.active || r.exitCode === 0;
    html += `<tr><td><span class="dot ${ok ? 'ok' : 'crit'}"></span></td><td class="mono">${esc(unit.replace('.service', ''))}</td>
      <td>${esc(ageStr(r.lastRun))} <span class="muted">(${esc(shortTs(r.lastRun))})</span></td>
      <td>${r.active ? '<span class="muted">läuft</span>' : ok ? 'erfolgreich' : '<span style="color:var(--crit)">Fehler</span>'}</td></tr>`;
  }

  // Homepage-Spiegel ACEMAGIC
  for (const wb of srv.acemagic?.webBackups || []) {
    const ageH = wb.newestEpoch ? (Date.now() / 1000 - wb.newestEpoch) / 3600 : null;
    html += `<tr><td><span class="dot ${dotForAge(ageH, 24 * 7, 24 * 14)}"></span></td><td class="mono">${esc(wb.dir)}</td>
      <td>${wb.newestEpoch ? esc(ageStr(wb.newestEpoch)) : '—'} <span class="muted">(${wb.files} Dateien)</span></td>
      <td class="muted">Spiegel Live-Site</td></tr>`;
  }

  el.innerHTML = html + '</table>';
}

async function renderHass() {
  const el = $('#hass');
  try {
    const d = await fetch('/api/hass').then((r) => r.json());
    if (!d.configured) {
      el.innerHTML = `<div class="error-box" style="margin:0">⚠ Smart-Home-Anzeige braucht einen Home-Assistant-Token:<br>
        <span class="small">In HA: <b>Profil</b> (unten links) → ganz unten <b>„Langlebige Zugangstoken"</b> → Token erstellen (Name z. B. „Dashboard") → kopieren und mir schicken bzw. in <span class="mono">config/secrets.local.json</span> als <span class="mono">"hassToken"</span> eintragen.</span></div>`;
      return;
    }
    if (!d.ok) {
      el.innerHTML = `<div class="error-box" style="margin:0">⚠ Home Assistant antwortet nicht${d.status ? ` (HTTP ${d.status})` : ''}${d.error ? ' — ' + esc(d.error) : ''}</div>`;
      return;
    }
    if (!d.entities?.length) { el.innerHTML = '<span class="muted small">keine passenden Entitäten gefunden</span>'; return; }
    const pins = getPins();
    const sorted = [...d.entities].sort((a, b) => Number(pins.has(b.id)) - Number(pins.has(a.id)));
    el.innerHTML = sorted.slice(0, 80).map((e) => {
      const pinned = pins.has(e.id);
      return `<span class="chip hasschip${pinned ? ' pinned' : ''}" title="${esc(e.id)} · ${esc(shortTs((e.updated || '').replace('T', ' ').slice(0, 19)))} Uhr">
        <b>${esc(e.name)}</b>: ${esc(e.state)}${esc(e.unit ? ' ' + e.unit : '')}
        <button class="pin" data-id="${esc(e.id)}" title="Anheften">${pinned ? '★' : '☆'}</button>
      </span>`;
    }).join('');
    el.querySelectorAll('.pin').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      togglePin(btn.dataset.id);
      renderHass();
    }));
  } catch {
    el.innerHTML = '<span class="muted small">Smart-Home-Daten nicht abrufbar</span>';
  }
}

// ---------- Langzeit-Verlauf & Verfügbarkeit ----------
function longChart(points, w = 900, h = 70) {
  if (!points || points.length < 2) return '<div class="muted small">sammle Langzeitdaten …</div>';
  const series = [{ idx: 1, color: '#58a6ff' }, { idx: 2, color: '#3fb950' }];
  const step = w / (points.length - 1);
  let paths = '';
  for (const s of series) {
    const vals = points.filter((p) => p[s.idx] != null);
    if (vals.length < 2) continue;
    const st = w / (vals.length - 1);
    paths += `<path d="${vals.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i * st).toFixed(1)},${(h - Math.min(100, p[s.idx]) / 100 * (h - 6)).toFixed(1)}`).join(' ')}" fill="none" stroke="${s.color}" stroke-width="1.4"/>`;
  }
  const from = new Date(points[0][0]).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const to = new Date(points[points.length - 1][0]).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return `<svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="background:var(--panel-2);border-radius:6px">${paths}</svg>
    <div style="display:flex;justify-content:space-between" class="muted small"><span>${from}</span><span>${to}</span></div>`;
}

function renderLongterm(stats) {
  const el = $('#longterm');
  if (!el) return;
  const names = { acemagic: 'ACEMAGIC', homeserver: 'Homeserver' };
  el.innerHTML = Object.entries(stats.history || {}).map(([id, pts]) => {
    const u = stats.uptime?.[id] || {};
    const chip = (label, v) => `<span class="chip">Verfügbarkeit ${label}: <b>${v == null ? '—' : v.toFixed(1).replace('.', ',') + ' %'}</b></span>`;
    return `<div class="lt-row">
      <div class="lt-head"><b>${esc(names[id] || id)}</b>
        <span>${chip('heute', u.heute)}${chip('7 Tage', u.siebenTage)}${chip('30 Tage', u.dreißigTage)}<span class="muted small">(${u.tageErfasst || 0} Tag(e) erfasst)</span></span>
      </div>
      ${longChart(pts)}
    </div>`;
  }).join('') || '<span class="muted small">noch keine Daten</span>';
}

// ---------- Smart-Home-Favoriten ----------
const HASS_PINS_KEY = 'hassPins';
const getPins = () => { try { return new Set(JSON.parse(localStorage.getItem(HASS_PINS_KEY) || '[]')); } catch { return new Set(); } };
function togglePin(id) {
  const pins = getPins();
  pins.has(id) ? pins.delete(id) : pins.add(id);
  localStorage.setItem(HASS_PINS_KEY, JSON.stringify([...pins]));
}

async function refresh() {
  try {
    const [status, history, alertData, stats] = await Promise.all([
      fetch('/api/status').then((r) => r.json()),
      fetch('/api/history').then((r) => r.json()),
      fetch('/api/alerts').then((r) => r.json()).catch(() => ({ alerts: [] })),
      fetch('/api/stats').then((r) => r.json()).catch(() => null),
    ]);
    $('#servers').innerHTML = (status.servers || []).map((s) => renderServer(s, history[s.id])).join('');
    renderAlerts(status);
    renderWeb(status);
    renderTailscale(status.tailscale);
    renderBackups(status);
    renderHass();
    if (stats) renderLongterm(stats);
    processAlertNotifications(alertData.alerts || []);
    $('#last-update').textContent = 'Aktualisiert: ' + fmtTime(status.generatedAt);
    $('#poll-info').textContent = `(Server-Poll alle ${status.pollIntervalSec}s)`;
  } catch (e) {
    $('#last-update').textContent = 'Fehler beim Laden: ' + e.message;
  }
}

// ---------- Benachrichtigungen ----------
const REPEAT_MS = 30 * 60 * 1000; // laufende Probleme alle 30 min erneut melden
const seenAlerts = new Map();     // key -> { title, message, level, notifiedAt }

function notify(level, title, message) {
  const body = message || '';
  if ('Notification' in window) {
    if (Notification.permission === 'granted') {
      try { new Notification(title, { body, tag: title }); } catch {}
    } else if (Notification.permission !== 'denied') {
      Notification.requestPermission();
    }
  }
  showInPageToast(level, title, body);
}

function showInPageToast(level, title, message) {
  const wrap = document.createElement('div');
  wrap.className = `toast toast-${level}`;
  wrap.innerHTML = `<b>${esc(title)}</b>${message ? `<div class="muted small">${esc(message)}</div>` : ''}`;
  document.body.appendChild(wrap);
  setTimeout(() => wrap.classList.add('show'), 20);
  setTimeout(() => { wrap.classList.remove('show'); setTimeout(() => wrap.remove(), 400); }, 8000);
}

function processAlertNotifications(alerts) {
  const now = Date.now();
  const currentKeys = new Set(alerts.map((a) => a.key));
  for (const a of alerts) {
    const prev = seenAlerts.get(a.key);
    if (!prev || now - prev.notifiedAt > REPEAT_MS) {
      notify(a.level, a.title, a.message);
      seenAlerts.set(a.key, { title: a.title, message: a.message, level: a.level, notifiedAt: now });
    }
  }
  for (const [key, prev] of seenAlerts) {
    if (!currentKeys.has(key)) {
      notify('ok', `${prev.title} — wieder OK`, prev.message);
      seenAlerts.delete(key);
    }
  }
}

if ('Notification' in window && Notification.permission === 'default') {
  Notification.requestPermission();
}

// Debug-/Test-Hook (für Konsolen-Tests)
window.__infra = { processAlertNotifications, notify, seenAlerts };

async function loadTopology() {
  const el = $('#topology');
  try {
    const src = await fetch('assets/infrastruktur.mmd').then((r) => r.text());
    el.textContent = src;
    const { default: mermaid } = await import('https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs');
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'loose',
      theme: 'base',
      themeVariables: {
        darkMode: true,
        background: '#0d1117',
        primaryColor: '#161b22',
        primaryTextColor: '#e6edf3',
        primaryBorderColor: '#58a6ff',
        lineColor: '#7d8aa0',
        fontSize: '14px',
        fontFamily: 'Segoe UI, system-ui, sans-serif',
      },
      flowchart: { curve: 'basis', nodeSpacing: 28, rankSpacing: 42, padding: 8 },
    });
    await mermaid.run({ nodes: [el] });
    // Mermaid setzt width="100%" — in der Zoom-Box unbestimmt → feste Maße aus der viewBox
    const svg = el.querySelector('svg');
    if (svg) {
      const vb = svg.viewBox?.baseVal;
      if (vb && vb.width) {
        svg.setAttribute('width', vb.width);
        svg.setAttribute('height', vb.height);
      }
      svg.style.maxWidth = 'none';
    }
  } catch (e) {
    el.className = 'mermaid-fallback';
    // Quelltext bleibt als Fallback sichtbar
  }
  initZoom();
}

// ---------- Zoom & Pan für die Topologie ----------
const ZOOM_MIN = 0.2, ZOOM_MAX = 4;
const zoomState = { scale: 1, x: 0, y: 0 };

function applyZoom() {
  const c = $('#zoom-content');
  c.style.transform = `translate(${zoomState.x}px, ${zoomState.y}px) scale(${zoomState.scale})`;
  const lbl = $('#zoom-level');
  if (lbl) lbl.textContent = Math.round(zoomState.scale * 100) + ' %';
}

function zoomAt(px, py, factor) {
  const ns = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoomState.scale * factor));
  const f = ns / zoomState.scale;
  zoomState.x = px - (px - zoomState.x) * f;
  zoomState.y = py - (py - zoomState.y) * f;
  zoomState.scale = ns;
  applyZoom();
}

function resetZoom() {
  const vp = $('#zoom-viewport');
  const c = $('#zoom-content');
  const vw = vp.clientWidth, vh = vp.clientHeight;
  const cw = c.scrollWidth || 1, ch = c.scrollHeight || 1;
  const scale = Math.min(vw / cw, vh / ch, 1); // Ansicht füllen, aber nie vergrößern
  zoomState.scale = scale >= ZOOM_MIN ? scale : ZOOM_MIN;
  zoomState.x = (vw - cw * zoomState.scale) / 2;
  zoomState.y = (vh - ch * zoomState.scale) / 2;
  applyZoom();
}

function initZoom() {
  const vp = $('#zoom-viewport');
  if (!vp) return;

  vp.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = vp.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });

  let drag = null;
  vp.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY };
    vp.classList.add('dragging');
    vp.setPointerCapture(e.pointerId);
  });
  vp.addEventListener('pointermove', (e) => {
    if (!drag) return;
    zoomState.x += e.clientX - drag.x;
    zoomState.y += e.clientY - drag.y;
    drag = { x: e.clientX, y: e.clientY };
    applyZoom();
  });
  const endDrag = () => { drag = null; vp.classList.remove('dragging'); };
  vp.addEventListener('pointerup', endDrag);
  vp.addEventListener('pointercancel', endDrag);

  const centerZoom = (factor) => {
    const r = vp.getBoundingClientRect();
    zoomAt(r.width / 2, r.height / 2, factor);
  };
  $('#zoom-in')?.addEventListener('click', () => centerZoom(1.3));
  $('#zoom-out')?.addEventListener('click', () => centerZoom(1 / 1.3));
  $('#zoom-reset')?.addEventListener('click', resetZoom);

  requestAnimationFrame(resetZoom); // initial einpassen
}

$('#refresh-btn').addEventListener('click', refresh);
$('#topo-full')?.addEventListener('click', () => {
  const p = $('#topology-panel');
  p.classList.toggle('fullscreen');
  if (p.classList.contains('fullscreen')) resetZoom();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#topology-panel')?.classList.remove('fullscreen');
});
refresh();
setInterval(refresh, 15000);
loadTopology();
