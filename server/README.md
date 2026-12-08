# Village save service

FastAPI + SQLite. Keeps the village alive across reloads, crashes and browser-storage limits, so one
village can run long enough to reach its ending.

```
server/run.sh                       # http://0.0.0.0:8765   (VILLAGE_PORT, VILLAGE_DB, VILLAGE_STATIC_DIR, VILLAGE_CORS)
npm run dev                         # Vite proxies /api -> 127.0.0.1:8765 (override with VILLAGE_API=...)
server/.venv/bin/pytest server      # tests (pip install -r requirements-dev.txt)
```

The browser finds the service at the page's own origin (`/api`), or at `?api=http://host:8765`. With no
service reachable the game falls back to browser storage exactly as before. An existing browser-stored
village is uploaded to the service on first connect.

## Model

- **run**: one village's life (`running` | `ended`, with the ending that closed it).
- **save**: a full snapshot (gzip'd JSON). Kinds: `auto` (newest 6 kept), `daily` (first save of each game
  day, newest 60 kept), `manual`, `ending` (never pruned).
- **chronicle**: every chronicle entry / newspaper piece the run ever wrote, kept apart from saves so it
  stays complete after old saves rotate out. `GET /api/runs/{id}/chronicle.md` exports it.
- **images**: chronicle illustrations (data URLs), uploaded once each.

## API

| | |
|-|-|
| `GET /api/health` | liveness |
| `GET/POST /api/runs`, `GET /api/runs/current`, `GET/PATCH/DELETE /api/runs/{id}` | runs |
| `POST /api/runs/{id}/saves?kind=auto\|manual\|ending&label=` | body `{"meta":{day,simMinutes,living,dead,ending?},"state":{...}}`, optionally `Content-Encoding: gzip` |
| `GET /api/runs/{id}/saves`, `GET /api/runs/{id}/latest` | list / newest snapshot |
| `GET /api/saves/{id}`, `/download`; `POST /api/saves/{id}/restore`; `DELETE /api/saves/{id}` | restore makes that save the newest and reopens an ended run |
| `GET /api/runs/{id}/chronicle(.md)` | the story so far |
| `GET/PUT /api/runs/{id}/images/{momentId}` | illustrations |

## Notes

- No auth: run it on the LAN or behind the same proxy as the app. Use one browser tab per run; two tabs
  would interleave autosaves.
- The simulation still runs in the browser tab; the service stores it. Keep one tab open for a long run.
