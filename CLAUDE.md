# NullPuls Master – Arbeitsanleitung für Claude

Mastering-App von NullPuls (Steven). Antworten an ihn immer auf Deutsch.

## Drei Versionen, eine Quelle

| Version | Wo | Wie aktualisiert |
|---|---|---|
| Webseite | https://null-puls.github.io/Master/ (`index.html` in diesem Repo, GitHub Pages, Branch `main`, root) | Push auf `main` |
| Claude-Version | Claude-Artifact, slug `ed7743ff-ea40-41f9-8358-bfb2c170d2f5` (öffentlich: beim Publish `shared_live:"public"`, `artifact_title:"NullPuls Master"`) | `publish_files` mit `src/index.html`, `src/dsp.js`, `src/worker.js` |
| PC-App (Windows, Electron) | Installer „NullPuls Master Setup.exe“ | Lädt beim Start selbst `desktop.html` von der Webseite (max. 5 s), ohne Internet die letzte Version. Neuer Installer nur bei Änderungen an `desktop/main.js`. |

**Regel: Jede Änderung immer in alle Versionen bringen** (Webseite + Claude-Version, `desktop.html` für die PC-App).

## Quellcode

- `src/index.html` – Seite (UI, Logik). `src/dsp.js` – DSP-Engine. `src/worker.js` – Web Worker.
- `index.html` (Webseite) und `desktop.html` (PC-App) werden aus `src/` gebaut: dsp/worker als `<script type="text/plain" id="src-dsp|src-worker">` vor `<button id="helpBtn"` eingefügt; `desktop.html` mit lamejs inline.
- Build-Skript: `desktop/build.sh` (erwartet Arbeitskopie unter /home/claude/master-app und /home/claude/desktop).

## Modi in `src/index.html`

- Claude-Artifact: `window.claude` vorhanden → db-Sync, Downloads, Hilfe-Bot, Drive über MCP-Connector (nur kleine Dateien, nur MP3).
- Webseite (`*.github.io`): `restInit()` → Google-Anmeldung (GIS), Drive-REST direkt, WAV/MP3/beides wählbar.
  Google-Cloud-Projekt `nullpuls-master` (Konto mdd.musik@gmail.com), OAuth-Client-ID `511634793836-cdai7rsl20ssm5urb6h8u64pmu5v7lif.apps.googleusercontent.com`, JS-Quelle `https://null-puls.github.io`, Testmodus mit Testnutzern.
- Offline/PC-App: `STANDALONE`, kein Drive, Hilfe-Knopf öffnet eingebaute Kurzanleitung.

## Testen

Playwright: Webseite unter `https://null-puls.github.io/Master/` per `context.route` auf lokale Dateien umbiegen, `accounts.google.com/gsi/client` und `googleapis.com` simulieren. Syntax: letztes `<script>` extrahieren → `node --check`.
