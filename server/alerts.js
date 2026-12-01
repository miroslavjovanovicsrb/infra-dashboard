// Alert-Engine: ermittelt aus den Snapshots die aktiven Probleme.
// Jede Bedingung hat einen stabilen `key` — das Frontend erkennt daran
// „neu aufgetreten" vs. „wieder behoben" vs. „immer noch aktiv".
export function computeAlerts(data) {
  const alerts = [];

  for (const srv of data.servers || []) {
    if (!srv.online) {
      // Nur echte Ausfälle melden, keine Konfigurationshinweise
      if (srv.error && !/Passwort|noch keine Daten|hinterlegen/.test(srv.error)) {
        alerts.push({
          key: `offline:${srv.id}`,
          level: 'crit',
          title: `${srv.name} nicht erreichbar`,
          message: srv.error,
        });
      }
    }
    // Backup-Dienste mit Fehler-Exitcode
    for (const r of srv.serviceRuns || []) {
      if (/backup|cloud/.test(r.unit) && !r.active && r.exitCode != null && r.exitCode !== 0) {
        alerts.push({
          key: `run:${srv.id}:${r.unit}`,
          level: 'crit',
          title: `Backup-Dienst fehlgeschlagen: ${r.unit}`,
          message: `${srv.name} — Exit-Code ${r.exitCode}`,
        });
      }
    }
    // HA-Backup zu alt?
    if (srv.haBackups?.newestEpoch) {
      const ageH = (Date.now() / 1000 - srv.haBackups.newestEpoch) / 3600;
      if (ageH > 74) {
        alerts.push({ key: 'backup:ha:crit', level: 'crit', title: `HA-Backup ${Math.round(ageH)} h alt`, message: `${srv.name} — letztes Backup über 3 Tage her` });
      } else if (ageH > 50) {
        alerts.push({ key: 'backup:ha:warn', level: 'warn', title: `HA-Backup ${Math.round(ageH)} h alt`, message: `${srv.name} — letztes Backup über 2 Tage her` });
      }
    }
    for (const f of srv.failed || []) {
      alerts.push({
        key: `fail:${srv.id}:${f.unit}`,
        level: 'crit',
        title: `Dienst fehlgeschlagen: ${f.unit}`,
        message: `${srv.name} — Status ${f.sub || 'failed'}`,
      });
    }
    for (const d of srv.disks || []) {
      if (d.pct >= 90) {
        alerts.push({
          key: `disk:${srv.id}:${d.mount}:crit`,
          level: 'crit',
          title: `Festplatte ${d.mount} zu ${d.pct} % belegt`,
          message: `${srv.name} — ${d.used} von ${d.size} belegt`,
        });
      } else if (d.pct >= 80) {
        alerts.push({
          key: `disk:${srv.id}:${d.mount}:warn`,
          level: 'warn',
          title: `Festplatte ${d.mount} zu ${d.pct} % belegt`,
          message: `${srv.name} — ${d.used} von ${d.size} belegt`,
        });
      }
    }
  }

  for (const w of data.webChecks || []) {
    if (!w.ok) {
      alerts.push({
        key: `web:${w.url}`,
        level: 'crit',
        title: 'Webseite nicht erreichbar',
        message: `${w.url}${w.status ? ` — HTTP ${w.status}` : ''}`,
      });
    }
  }

  if (data.cert?.ok && data.cert.daysLeft < 30) {
    alerts.push({
      key: 'cert:expiry',
      level: 'warn',
      title: `SSL-Zertifikat läuft in ${data.cert.daysLeft} Tagen ab`,
      message: `gültig bis ${data.cert.expires}`,
    });
  } else if (data.cert && !data.cert.ok) {
    alerts.push({
      key: 'cert:check',
      level: 'crit',
      title: 'SSL-Zertifikat nicht prüfbar',
      message: data.cert.error || 'unbekannter Fehler',
    });
  }

  return alerts;
}
