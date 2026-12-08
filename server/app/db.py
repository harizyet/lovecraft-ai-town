"""SQLite storage for runs, saves, chronicle entries and chronicle images.

A *run* is one village's whole life. A run owns many *saves* (full simulation snapshots, gzip'd
JSON). The chronicle (narrative entries) is mirrored into its own table on every save so the story
so far survives save rotation and can be exported without unpacking a snapshot.
"""
from __future__ import annotations

import json
import sqlite3
import time
import uuid
import zlib
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',   -- running | ended
  ending_kind TEXT,
  ending_title TEXT,
  ending_day INTEGER,
  ended_at REAL,
  day INTEGER NOT NULL DEFAULT 1,
  living INTEGER,
  dead INTEGER,
  sim_minutes REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS saves (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                        -- auto | daily | manual | ending
  label TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL,
  day INTEGER NOT NULL DEFAULT 1,
  sim_minutes REAL NOT NULL DEFAULT 0,
  living INTEGER,
  dead INTEGER,
  chronicle_count INTEGER NOT NULL DEFAULT 0,
  raw_size INTEGER NOT NULL,
  blob BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS saves_run_created ON saves(run_id, created_at DESC);
CREATE TABLE IF NOT EXISTS chronicle (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  moment_id TEXT NOT NULL,
  created_at_minute REAL NOT NULL DEFAULT 0,
  format TEXT NOT NULL DEFAULT 'chronicle',
  data TEXT NOT NULL,
  PRIMARY KEY (run_id, moment_id)
);
CREATE TABLE IF NOT EXISTS images (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  moment_id TEXT NOT NULL,
  data_url TEXT NOT NULL,
  PRIMARY KEY (run_id, moment_id)
);
"""

SAVE_COLUMNS = "id, run_id, kind, label, created_at, day, sim_minutes, living, dead, chronicle_count, raw_size"


class Store:
    def __init__(self, path: str | Path):
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as c:
            c.executescript(SCHEMA)

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        # One short-lived connection per call: FastAPI runs sync endpoints in a thread pool.
        conn = sqlite3.connect(self.path, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        try:
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()

    # ---- runs -------------------------------------------------------------------------------
    def create_run(self, name: str) -> dict[str, Any]:
        now = time.time()
        run_id = uuid.uuid4().hex[:12]
        with self._conn() as c:
            c.execute(
                "INSERT INTO runs (id, name, created_at, updated_at) VALUES (?,?,?,?)",
                (run_id, name.strip() or "Village", now, now),
            )
        return self.get_run(run_id)  # type: ignore[return-value]

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        with self._conn() as c:
            row = c.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            return self._run_dict(c, row) if row else None

    def list_runs(self) -> list[dict[str, Any]]:
        with self._conn() as c:
            rows = c.execute("SELECT * FROM runs ORDER BY updated_at DESC").fetchall()
            return [self._run_dict(c, r) for r in rows]

    def latest_run(self) -> dict[str, Any] | None:
        runs = self.list_runs()
        return runs[0] if runs else None

    def rename_run(self, run_id: str, name: str) -> dict[str, Any] | None:
        with self._conn() as c:
            c.execute("UPDATE runs SET name=? WHERE id=?", (name.strip() or "Village", run_id))
        return self.get_run(run_id)

    def reopen_run(self, run_id: str) -> None:
        """Rolling back past an ending makes the run live again."""
        with self._conn() as c:
            c.execute(
                "UPDATE runs SET status='running', ending_kind=NULL, ending_title=NULL, ending_day=NULL, "
                "ended_at=NULL WHERE id=?", (run_id,))

    def delete_run(self, run_id: str) -> bool:
        with self._conn() as c:
            return c.execute("DELETE FROM runs WHERE id=?", (run_id,)).rowcount > 0

    @staticmethod
    def _run_dict(c: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        agg = c.execute(
            "SELECT COUNT(*) n, COALESCE(SUM(LENGTH(blob)),0) bytes FROM saves WHERE run_id=?", (d["id"],)
        ).fetchone()
        d["save_count"] = agg["n"]
        d["stored_bytes"] = agg["bytes"]
        d["chronicle_count"] = c.execute("SELECT COUNT(*) FROM chronicle WHERE run_id=?", (d["id"],)).fetchone()[0]
        return d

    # ---- saves ------------------------------------------------------------------------------
    def add_save(
        self,
        run_id: str,
        raw_json: bytes,
        *,
        kind: str,
        label: str,
        meta: dict[str, Any],
        moments: list[dict[str, Any]],
    ) -> dict[str, Any]:
        now = time.time()
        save_id = uuid.uuid4().hex[:16]
        day = int(meta.get("day") or 1)
        minutes = float(meta.get("simMinutes") or 0)
        living, dead = meta.get("living"), meta.get("dead")
        ending = meta.get("ending")
        with self._conn() as c:
            c.execute(
                f"INSERT INTO saves ({SAVE_COLUMNS}, blob) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (save_id, run_id, kind, label, now, day, minutes, living, dead, len(moments), len(raw_json),
                 zlib.compress(raw_json, 6)),
            )
            c.execute(
                "UPDATE runs SET updated_at=?, day=?, sim_minutes=?, living=?, dead=? WHERE id=?",
                (now, day, minutes, living, dead, run_id),
            )
            if isinstance(ending, dict) and ending.get("kind"):
                # First ending wins: it is the one that closed the run.
                c.execute(
                    "UPDATE runs SET status='ended', ending_kind=?, ending_title=?, ending_day=?, ended_at=? "
                    "WHERE id=? AND status!='ended'",
                    (str(ending["kind"]), str(ending.get("title") or ""), int(ending.get("day") or day), now, run_id),
                )
            for m in moments:
                mid = m.get("id")
                if not isinstance(mid, str):
                    continue
                c.execute(
                    "INSERT INTO chronicle (run_id, moment_id, created_at_minute, format, data) VALUES (?,?,?,?,?) "
                    "ON CONFLICT(run_id, moment_id) DO UPDATE SET data=excluded.data, "
                    "created_at_minute=excluded.created_at_minute, format=excluded.format",
                    (run_id, mid, float(m.get("createdAtMinute") or 0), str(m.get("format") or "chronicle"),
                     json.dumps(m, separators=(",", ":"))),
                )
            self._prune(c, run_id)
            row = c.execute(f"SELECT {SAVE_COLUMNS} FROM saves WHERE id=?", (save_id,)).fetchone()
        return dict(row)

    # Retention: autosaves are a short rolling window, daily checkpoints a longer one; manual saves and
    # the ending are kept until deleted. Narrative entries are never pruned (they live in `chronicle`).
    KEEP = {"auto": 6, "daily": 60}

    def _prune(self, c: sqlite3.Connection, run_id: str) -> None:
        for kind, keep in self.KEEP.items():
            c.execute(
                "DELETE FROM saves WHERE id IN (SELECT id FROM saves WHERE run_id=? AND kind=? "
                "ORDER BY created_at DESC LIMIT -1 OFFSET ?)",
                (run_id, kind, keep),
            )

    def list_saves(self, run_id: str) -> list[dict[str, Any]]:
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {SAVE_COLUMNS}, LENGTH(blob) AS stored_size FROM saves WHERE run_id=? ORDER BY created_at DESC",
                (run_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def list_all_saves(self) -> list[dict[str, Any]]:
        """Every save of every run, newest first, with its village's name."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT s.id, s.run_id, r.name AS run_name, s.kind, s.label, s.created_at, s.day, s.sim_minutes, "
                "s.living, s.dead, s.chronicle_count, s.raw_size, LENGTH(s.blob) AS stored_size "
                "FROM saves s JOIN runs r ON r.id = s.run_id ORDER BY s.created_at DESC"
            ).fetchall()
            return [dict(r) for r in rows]

    def get_save_meta(self, save_id: str) -> dict[str, Any] | None:
        with self._conn() as c:
            row = c.execute(f"SELECT {SAVE_COLUMNS} FROM saves WHERE id=?", (save_id,)).fetchone()
            return dict(row) if row else None

    def get_save_blob(self, save_id: str) -> bytes | None:
        with self._conn() as c:
            row = c.execute("SELECT blob FROM saves WHERE id=?", (save_id,)).fetchone()
            return zlib.decompress(row["blob"]) if row else None

    def latest_save(self, run_id: str) -> dict[str, Any] | None:
        with self._conn() as c:
            row = c.execute(
                f"SELECT {SAVE_COLUMNS} FROM saves WHERE run_id=? ORDER BY created_at DESC LIMIT 1", (run_id,)
            ).fetchone()
            return dict(row) if row else None

    def latest_daily_day(self, run_id: str) -> int:
        with self._conn() as c:
            row = c.execute("SELECT MAX(day) FROM saves WHERE run_id=? AND kind='daily'", (run_id,)).fetchone()
            return int(row[0] or 0)

    def delete_save(self, save_id: str) -> bool:
        with self._conn() as c:
            return c.execute("DELETE FROM saves WHERE id=?", (save_id,)).rowcount > 0

    # ---- chronicle & images -----------------------------------------------------------------
    def chronicle(self, run_id: str) -> list[dict[str, Any]]:
        with self._conn() as c:
            rows = c.execute(
                "SELECT data FROM chronicle WHERE run_id=? ORDER BY created_at_minute, moment_id", (run_id,)
            ).fetchall()
            return [json.loads(r["data"]) for r in rows]

    def put_image(self, run_id: str, moment_id: str, data_url: str) -> None:
        with self._conn() as c:
            c.execute(
                "INSERT INTO images (run_id, moment_id, data_url) VALUES (?,?,?) "
                "ON CONFLICT(run_id, moment_id) DO UPDATE SET data_url=excluded.data_url",
                (run_id, moment_id, data_url),
            )

    def get_image(self, run_id: str, moment_id: str) -> str | None:
        with self._conn() as c:
            row = c.execute("SELECT data_url FROM images WHERE run_id=? AND moment_id=?", (run_id, moment_id)).fetchone()
            return row["data_url"] if row else None

    def image_ids(self, run_id: str) -> list[str]:
        with self._conn() as c:
            return [r["moment_id"] for r in c.execute("SELECT moment_id FROM images WHERE run_id=?", (run_id,))]
