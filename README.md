# Infrastruktur-Dashboard

**EN:** Self-built monitoring dashboard for two headless Linux servers. Pulls
live metrics (CPU, RAM, disk), systemd services, timers, Docker containers and
folder sizes over SSH — no agents required — and visualizes them in a vanilla
JS web UI with long-term history, uptime tracking, browser notifications and
a zoomable Mermaid network topology. Node.js/Express backend, ssh2, Home
Assistant integration.

Eigenes Monitoring-Dashboard für zwei Headless-Linux-Server: Live-Status (CPU,
RAM, Festplatten), systemd-Dienste und Timer/Skript-Zeitpläne, Ordnergrößen,
Docker-Container, Port-Erreichbarkeit, Webhosting-Checks und die
Netzwerk-Topologie (zoombar). Benachrichtigt bei neuen Fehlern und bei
Behoben-Werden.

![Dashboard-Übersicht](docs/screenshot-dashboard.png)

## Features

- **Live-Abfrage beider Server per SSH** (Schlüssel oder Passwort aus lokaler
  Secrets-Datei), alle 30 s, ohne Agenten auf den Zielsystemen
- **CPU-, RAM- und Festplatten-Auslastung** inkl. Sparklines, Langzeit-Verlauf
  (bis 14 Tage) und Uptime-Verfügbarkeit (heute / 7 / 30 Tage)
- **systemd-Dienste und Timer**: laufende Skripte, Letzter-Lauf, Ergebnis,
  Zeitplan-Übersicht (cron/systemd-timer)
- **Ordnergrößen** per `du`, Docker-Container, offene Ports, Webchecks,
  SSL-Ablaufdatum
- **Zoombare Netzwerk-Topologie** (Mermaid, Pan/Zoom, Vollbild)
- **Smart-Home-Panel** (Home-Assistant-Proxy, Token bleibt serverseitig)
- **Browser-Benachrichtigungen** bei neuen Fehlern und bei Behebung
- **Reines Vanilla-JS-Frontend** ohne Build-Schritt, responsiv bis Handy

## Tech Stack

Node.js · Express · ssh2 · systemd/df/du über SSH · Mermaid.js ·
Server-Sent Events bzw. Polling · Vanilla HTML/CSS/JS

## Screenshots

| Übersicht | Netzwerk-Topologie |
|---|---|
| ![Übersicht](docs/screenshot-dashboard.png) | ![Topologie](docs/screenshot-topology.png) |

---

## Start

```bash
npm install        # nur beim ersten Mal (installiert express + ssh2)
cp config/secrets.example.json config/secrets.local.json   # mit echten Werten füllen
npm run dev        # startet auf Port 7100 (http://localhost:7100)
```

Andere Ports/Hosts gehen per Argument oder Umgebungsvariable:

```bash
node server/index.js --port 7200 --host 127.0.0.1
PORT=7200 npm run dev
```

Die Seite aktualisiert sich alle 15 s selbst; die Server werden im Backend
alle 30 s per SSH abgefragt (einstellbar, siehe unten).

## Voraussetzungen

- **ACEMAGIC** (100.64.0.10): SSH-Schlüssel `~/.ssh/id_ed25519`,
  User `serveradmin` — muss auf diesem Rechner liegen.
- **Homeserver** (100.64.0.20): Passwort in `config/secrets.local.json`
  (siehe unten) oder Umgebungsvariable `HOMESERVER_SSH_PASSWORD`.
- Beide Server müssen per Tailscale erreichbar sein (läuft auf diesem PC).

---

## Projektstruktur

```
server-dashboard/
├── package.json              # npm run dev → node server/index.js
├── config/
│   ├── servers.json          # Server, Ports, Ordner, Checks (hier pflegen!)
│   └── secrets.local.json    # Passwörter — NUR lokal, nicht teilen
├── server/
│   ├── index.js              # Express + Poll-Loop + API-Endpunkte
│   ├── collector.js          # SSH-Datensammlung und Parsing
│   ├── ssh.js                # SSH-Sitzungen (ssh2)
│   ├── checks.js             # TCP-Port-, HTTP- und SSL-Checks
│   └── alerts.js             # Alarm-Bedingungen
├── public/                   # Frontend (ohne Build-Schritt)
│   ├── index.html  app.js  styles.css
│   └── assets/infrastruktur.mmd   # Topologie-Quelle (siehe unten)
└── scripts/
    ├── test-collect.mjs          # Einmal-Abfrage: node scripts/test-collect.mjs acemagic
    └── consistency-check.mjs     # Prüft MD-Angaben gegen Live-Systeme
```

## API-Endpunkte

| Endpunkt | Inhalt |
|---|---|
| `GET /api/status` | Vollständiger Snapshot beider Server + Ports + Webchecks + Tailscale |
| `GET /api/history` | Verlauf CPU/RAM der letzten ~2 h (Arbeitsspeicher) |
| `GET /api/stats` | Langzeit-Verlauf (bis 14 Tage) + Uptime-Verfügbarkeit heute/7/30 Tage |
| `GET /api/alerts` | Aktive Alarm-Bedingungen mit stabilen Keys |
| `GET /api/hass` | Home-Assistant-Zustände (Proxy, Token nie sichtbar) |
| `GET /api/health` | Liefert `{ok:true}` — Prüfung ohne SSH |

Langzeit- und Uptime-Daten liegen in `data/stats.json` und überleben einen
Neustart (Schreibung alle 5 min und beim Beenden).

---

## Konfiguration (`config/servers.json`)

Alles Wichtige wird hier zentral gepflegt:

- **`pollIntervalSec`** — Abfrageintervall (Standard 30)
- **`ignoreFailedUnits`** — Units, die als „failed" gelten, aber harmlos sind
  (z. B. `systemd-networkd-wait-online.service`)
- **pro Server:**
  - `role`, `location`, `hardware` — Anzeigetexte im Dashboard
  - `ssh` — `user` + entweder `keyPath` oder `passwordFromSecrets`
  - `servicePatterns` — Regex-Liste, welche systemd-Dienste angezeigt werden
  - `ports` — Liste von `{ "port": 8080, "label": "…" }` für Erreichbarkeits-Checks
  - `folders` — Liste von `{ "path": "…", "label": "…" }` für Größenanzeige
    (werden alle 10 Minuten per `du -sh` neu gemessen)
  - `extras` — optionale Zusatzabfragen (Demo-Inbox, `fahrzeuge.json`,
    Ollama-Modelle, HA-Version, Update-Log)
- **`webChecks`** — URLs, die per HTTP geprüft werden
- **`certCheckHost`** — Domain für SSL-Ablaufdatum-Prüfung

Neuen Ordner, Port oder Dienst hinzufügen = einen Eintrag in dieser Datei,
Server neu starten, fertig.

### Passwort (Homeserver)

`config/secrets.local.json`:

```json
{ "homeserverPassword": "…" }
```

Diese Datei bleibt auf diesem Rechner; das Frontend bekommt sie nie zu sehen.

### Home-Assistant-Token (Smart-Home-Panel)

Für das Smart-Home-Panel wird ein langlebiger Zugangstoken benötigt. In Home
Assistant: **Profil** (unten links) → ganz unten **„Langlebige Zugangstoken"** →
Token erstellen (z. B. „Dashboard") → kopieren und in `secrets.local.json`
eintragen:

```json
{ "homeserverPassword": "…", "hassToken": "eyJ…" }
```

Welche Entitäten angezeigt werden, steuert `hass.domains` in `servers.json`
(Standard: sensor, binary_sensor, climate, weather, person).

---

## Topologie-Diagramm pflegen

Die Quelle liegt im Repo: `public/assets/infrastruktur.mmd`. Nach Änderungen
einfach die Datei anpassen und die Seite neu laden — das Diagramm rendert
clientseitig mit Mermaid.

## Benachrichtigungen

- Meldung bei **neu auftretendem** Problem (Server offline, Dienst failed,
  Disk ≥ 80 %/90 %, Webcheck fehlgeschlagen, SSL < 30 Tage)
- Meldung bei **Behoben**
- Weiterhin bestehende Probleme alle 30 Minuten erneut
- Funktioniert per Browser-Benachrichtigung, solange das Dashboard geöffnet
  ist (beim ersten Besuch einmalig „Erlauben" klicken)

## Fehlersuche

| Symptom | Ursache / Lösung |
|---|---|
| Homeserver-Karte zeigt „Kein Passwort hinterlegt" | `secrets.local.json` fehlt oder Key heißt anders |
| Server-Karte offline, „Timed out" | Tailscale läuft nicht auf diesem PC oder Server ist aus |
| Seite zeigt alte Werte nach Config-Änderung | Server-Prozess neu starten (Karte schließen/öffnen) |
| `EADDRINUSE` beim Start | alter Prozess blockiert den Port → Prozess beenden oder anderen Port nutzen |
| Ordnergröße zeigt „—" | Pfad existiert nicht oder `du` darf nicht lesen |
| Topologie als roher Text | Mermaid-CDN nicht erreichbar (Internet nötig); Quelltext bleibt sichtbar |
