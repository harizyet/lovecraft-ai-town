#!/usr/bin/env bash
# Start the save service. First run creates server/.venv.
cd "$(dirname "$0")"
[ -d .venv ] || { python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt; }
exec .venv/bin/uvicorn app.main:app --host "${VILLAGE_HOST:-0.0.0.0}" --port "${VILLAGE_PORT:-8765}"
