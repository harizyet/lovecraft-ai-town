"""Village save/restore API.

    uvicorn app.main:app --port 8765

Environment:
    VILLAGE_DB          SQLite file (default: server/data/village.db)
    VILLAGE_STATIC_DIR  if set, serve this built front end (the Vite `dist/`) at /
    VILLAGE_CORS        comma separated origins, default "*"
    VILLAGE_MAX_BODY    max decompressed save size in bytes (default 512 MiB)
"""
from __future__ import annotations

import gzip
import json
import os
import zlib
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .db import Store

SERVER_DIR = Path(__file__).resolve().parent.parent
MAX_BODY = int(os.environ.get("VILLAGE_MAX_BODY", 512 * 1024 * 1024))
SAVE_KINDS = {"auto", "manual", "ending"}


class RunIn(BaseModel):
    name: str = "Village"


def create_app(db_path: str | Path | None = None) -> FastAPI:
    store = Store(db_path or os.environ.get("VILLAGE_DB") or SERVER_DIR / "data" / "village.db")
    app = FastAPI(title="Village save service", version="1.0.0")
    app.state.store = store
    origins = [o.strip() for o in os.environ.get("VILLAGE_CORS", "*").split(",") if o.strip()]
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["*"], allow_headers=["*"])

    def need_run(run_id: str) -> dict[str, Any]:
        run = store.get_run(run_id)
        if not run:
            raise HTTPException(404, "no such run")
        return run

    async def read_body(request: Request) -> bytes:
        raw = await request.body()
        if request.headers.get("content-encoding", "").lower() == "gzip":
            try:
                d = zlib.decompressobj(16 + zlib.MAX_WBITS)
                raw = d.decompress(raw, MAX_BODY + 1)
            except (OSError, zlib.error) as e:
                raise HTTPException(400, f"bad gzip body: {e}")
        if len(raw) > MAX_BODY:
            raise HTTPException(413, "save too large")
        return raw

    # ---- health -----------------------------------------------------------------------------
    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {"ok": True, "runs": len(store.list_runs())}

    # ---- runs -------------------------------------------------------------------------------
    @app.get("/api/runs")
    def list_runs() -> list[dict[str, Any]]:
        return store.list_runs()

    @app.post("/api/runs", status_code=201)
    def create_run(body: RunIn) -> dict[str, Any]:
        return store.create_run(body.name)

    @app.get("/api/runs/current")
    def current_run() -> dict[str, Any]:
        """The run to resume: the most recently written one (ended runs included, so the ending can be read)."""
        run = store.latest_run()
        if not run:
            raise HTTPException(404, "no runs yet")
        return run

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: str) -> dict[str, Any]:
        return need_run(run_id)

    @app.patch("/api/runs/{run_id}")
    def rename_run(run_id: str, body: RunIn) -> dict[str, Any]:
        need_run(run_id)
        return store.rename_run(run_id, body.name)  # type: ignore[return-value]

    @app.delete("/api/runs/{run_id}", status_code=204)
    def delete_run(run_id: str) -> Response:
        if not store.delete_run(run_id):
            raise HTTPException(404, "no such run")
        return Response(status_code=204)

    # ---- saves ------------------------------------------------------------------------------
    @app.post("/api/runs/{run_id}/saves", status_code=201)
    async def create_save(run_id: str, request: Request, kind: str = "auto", label: str = "") -> dict[str, Any]:
        """Body: {"meta": {day, simMinutes, living, dead, ending?}, "state": {...}} (optionally gzip'd)."""
        need_run(run_id)
        if kind not in SAVE_KINDS:
            raise HTTPException(422, f"kind must be one of {sorted(SAVE_KINDS)}")
        raw = await read_body(request)
        try:
            body = json.loads(raw)
        except ValueError:
            raise HTTPException(400, "body is not JSON")
        if not isinstance(body, dict) or not isinstance(body.get("state"), dict):
            raise HTTPException(422, 'body must be {"meta": {...}, "state": {...}}')
        meta = body.get("meta") if isinstance(body.get("meta"), dict) else {}
        story = (body["state"].get("agents") or {}).get("story") or {}
        moments = [m for m in story.get("storyMoments", []) if isinstance(m, dict)]
        # One checkpoint per game day is promoted out of the short autosave window, so a long run
        # keeps a coarse history to fall back on (e.g. before the village tips into its ending).
        day = int(meta.get("day") or 1)
        if kind == "auto" and day > store.latest_daily_day(run_id):
            kind = "daily"
        return store.add_save(run_id, raw, kind=kind, label=label[:120], meta=meta, moments=moments)

    @app.get("/api/saves")
    def list_all_saves() -> list[dict[str, Any]]:
        return store.list_all_saves()

    @app.get("/api/runs/{run_id}/saves")
    def list_saves(run_id: str) -> list[dict[str, Any]]:
        need_run(run_id)
        return store.list_saves(run_id)

    @app.get("/api/runs/{run_id}/latest")
    def latest_save(run_id: str) -> Response:
        need_run(run_id)
        save = store.latest_save(run_id)
        if not save:
            raise HTTPException(404, "run has no saves yet")
        return Response(store.get_save_blob(save["id"]), media_type="application/json",
                        headers={"X-Save-Id": save["id"]})

    @app.get("/api/saves/{save_id}")
    def get_save(save_id: str) -> Response:
        blob = store.get_save_blob(save_id)
        if blob is None:
            raise HTTPException(404, "no such save")
        return Response(blob, media_type="application/json")

    @app.get("/api/saves/{save_id}/download")
    def download_save(save_id: str) -> Response:
        blob = store.get_save_blob(save_id)
        if blob is None:
            raise HTTPException(404, "no such save")
        return Response(gzip.compress(blob), media_type="application/gzip",
                        headers={"Content-Disposition": f'attachment; filename="village-{save_id}.json.gz"'})

    @app.post("/api/saves/{save_id}/restore", status_code=201)
    def restore_save(save_id: str) -> dict[str, Any]:
        """Roll the run back to this save. It becomes the newest save, so "resume" loads it; older and newer
        saves stay in place. If the run had ended, it is running again."""
        meta = store.get_save_meta(save_id)
        blob = store.get_save_blob(save_id)
        if not meta or blob is None:
            raise HTTPException(404, "no such save")
        new = store.add_save(meta["run_id"], blob, kind="manual", label=f"restored from {save_id}",
                             meta={"day": meta["day"], "simMinutes": meta["sim_minutes"],
                                   "living": meta["living"], "dead": meta["dead"]}, moments=[])
        store.reopen_run(meta["run_id"])
        return new

    @app.delete("/api/saves/{save_id}", status_code=204)
    def delete_save(save_id: str) -> Response:
        if not store.delete_save(save_id):
            raise HTTPException(404, "no such save")
        return Response(status_code=204)

    # ---- chronicle --------------------------------------------------------------------------
    @app.get("/api/runs/{run_id}/chronicle")
    def chronicle(run_id: str) -> list[dict[str, Any]]:
        """Every narrative entry the run ever wrote (chronicle prose and newspaper pieces), oldest first.
        Kept independent of save retention, so it is complete even after old saves have rotated out."""
        need_run(run_id)
        return [m for m in store.chronicle(run_id) if m.get("status") != "sealed"]

    @app.get("/api/runs/{run_id}/chronicle.md", response_class=PlainTextResponse)
    def chronicle_md(run_id: str) -> str:
        run = need_run(run_id)
        lines = [f"# {run['name']}", ""]
        if run["status"] == "ended":
            lines += [f"*Ended on day {run['ending_day']}: {run['ending_title'] or run['ending_kind']}*", ""]
        for m in store.chronicle(run_id):
            if m.get("status") == "sealed":
                continue
            head = m.get("headline") or m.get("title") or m.get("id")
            kind = m.get("format") or "chronicle"
            day = f" (day {m['edition']})" if m.get("edition") else ""
            lines += [f"## {head}", f"*{kind}{day}*", ""]
            if m.get("deck"):
                lines += [f"**{m['deck']}**", ""]
            if m.get("byline"):
                lines += [f"{m['byline']}", ""]
            lines += [m.get("narrative") or "", ""]
        return "\n".join(lines)

    # ---- chronicle illustrations ------------------------------------------------------------
    @app.get("/api/runs/{run_id}/images")
    def image_ids(run_id: str) -> list[str]:
        need_run(run_id)
        return store.image_ids(run_id)

    @app.put("/api/runs/{run_id}/images/{moment_id}", status_code=204)
    async def put_image(run_id: str, moment_id: str, request: Request) -> Response:
        need_run(run_id)
        data_url = (await read_body(request)).decode("utf-8", "replace")
        if not data_url.startswith("data:image/"):
            raise HTTPException(422, "expected an image data URL")
        store.put_image(run_id, moment_id, data_url)
        return Response(status_code=204)

    @app.get("/api/runs/{run_id}/images/{moment_id}", response_class=PlainTextResponse)
    def get_image(run_id: str, moment_id: str) -> str:
        data = store.get_image(run_id, moment_id)
        if data is None:
            raise HTTPException(404, "no such image")
        return data

    # Optional: serve the built front end from the same origin (so the browser needs no ?api=).
    static_dir = os.environ.get("VILLAGE_STATIC_DIR")
    if static_dir:
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="static")
    return app


app = create_app()
