import gzip
import json

import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture()
def client(tmp_path):
    return TestClient(create_app(tmp_path / "t.db"))


def moment(i, narrative="x", **kw):
    return {"id": f"story_{i}", "createdAtMinute": i * 10, "headline": f"H{i}", "title": "t",
            "narrative": narrative, "status": "ready", **kw}


def body(day=1, moments=(), ending=None, extra=None):
    meta = {"day": day, "simMinutes": day * 1440, "living": 8, "dead": 2}
    if ending:
        meta["ending"] = ending
    return {"meta": meta, "state": {"agents": {"story": {"storyMoments": list(moments)}}, **(extra or {})}}


def test_run_lifecycle_and_roundtrip(client):
    assert client.get("/api/runs/current").status_code == 404
    run = client.post("/api/runs", json={"name": "Dunwich"}).json()
    assert client.get("/api/runs/current").json()["id"] == run["id"]
    b = body(3, [moment(1, "The first night.")], extra={"marker": [1, 2, 3]})
    r = client.post(f"/api/runs/{run['id']}/saves", json=b)
    assert r.status_code == 201
    assert client.get(f"/api/runs/{run['id']}/latest").json() == b
    assert client.get(f"/api/saves/{r.json()['id']}").json() == b
    assert client.get(f"/api/runs/{run['id']}").json()["day"] == 3


def test_gzip_body(client):
    run = client.post("/api/runs", json={}).json()
    b = body(2, [moment(1)])
    r = client.post(f"/api/runs/{run['id']}/saves", content=gzip.compress(json.dumps(b).encode()),
                    headers={"Content-Encoding": "gzip", "Content-Type": "application/json"})
    assert r.status_code == 201
    assert client.get(f"/api/runs/{run['id']}/latest").json() == b


def test_rejects_bad_bodies(client):
    run = client.post("/api/runs", json={}).json()
    u = f"/api/runs/{run['id']}/saves"
    assert client.post(u, content=b"nope").status_code == 400
    assert client.post(u, json={"meta": {}}).status_code == 422
    assert client.post(u + "?kind=bogus", json=body()).status_code == 422
    assert client.post("/api/runs/missing/saves", json=body()).status_code == 404


def test_retention_keeps_manual_and_rotates_auto(client):
    rid = client.post("/api/runs", json={}).json()["id"]
    u = f"/api/runs/{rid}/saves"
    client.post(u + "?kind=manual&label=keep", json=body(1))
    for _ in range(15):          # same day: first is promoted to daily, the rest rotate as auto
        client.post(u, json=body(1))
    saves = client.get(u).json()
    kinds = [s["kind"] for s in saves]
    assert kinds.count("manual") == 1 and kinds.count("daily") == 1 and kinds.count("auto") == 6


def test_daily_checkpoint_per_new_day(client):
    rid = client.post("/api/runs", json={}).json()["id"]
    u = f"/api/runs/{rid}/saves"
    for d in (1, 1, 2, 2, 3):
        client.post(u, json=body(d))
    assert sorted(s["day"] for s in client.get(u).json() if s["kind"] == "daily") == [1, 2, 3]


def test_chronicle_accumulates_and_survives_rotation(client):
    rid = client.post("/api/runs", json={"name": "Innsmouth"}).json()["id"]
    u = f"/api/runs/{rid}/saves"
    client.post(u, json=body(1, [moment(1, "one")]))
    client.post(u, json=body(2, [moment(1, "one, revised"), moment(2, "two")]))
    for _ in range(20):
        client.post(u, json=body(2, [moment(1, "one, revised"), moment(2, "two")]))
    c = client.get(f"/api/runs/{rid}/chronicle").json()
    assert [m["narrative"] for m in c] == ["one, revised", "two"]
    md = client.get(f"/api/runs/{rid}/chronicle.md").text
    assert "# Innsmouth" in md and "two" in md


def test_ending_closes_run_and_restore_reopens(client):
    rid = client.post("/api/runs", json={}).json()["id"]
    u = f"/api/runs/{rid}/saves"
    pre = client.post(u + "?kind=manual", json=body(5)).json()
    client.post(u + "?kind=ending", json=body(9, ending={"kind": "village_remains", "title": "The Village That Remains", "day": 9}))
    run = client.get(f"/api/runs/{rid}").json()
    assert run["status"] == "ended" and run["ending_kind"] == "village_remains" and run["ending_day"] == 9
    # a second ending does not overwrite the first
    client.post(u + "?kind=ending", json=body(10, ending={"kind": "cults_extinguished", "day": 10}))
    assert client.get(f"/api/runs/{rid}").json()["ending_kind"] == "village_remains"
    r = client.post(f"/api/saves/{pre['id']}/restore")
    assert r.status_code == 201
    assert client.get(f"/api/runs/{rid}").json()["status"] == "running"
    assert client.get(f"/api/runs/{rid}/latest").json()["meta"]["day"] == 5


def test_images_and_delete(client):
    rid = client.post("/api/runs", json={}).json()["id"]
    assert client.put(f"/api/runs/{rid}/images/story_1", content="not an image").status_code == 422
    assert client.put(f"/api/runs/{rid}/images/story_1", content="data:image/jpeg;base64,AAAA").status_code == 204
    assert client.get(f"/api/runs/{rid}/images").json() == ["story_1"]
    assert client.get(f"/api/runs/{rid}/images/story_1").text == "data:image/jpeg;base64,AAAA"
    sid = client.post(f"/api/runs/{rid}/saves", json=body()).json()["id"]
    assert client.delete(f"/api/saves/{sid}").status_code == 204
    assert client.get(f"/api/saves/{sid}").status_code == 404
    assert client.delete(f"/api/runs/{rid}").status_code == 204
    assert client.get(f"/api/runs/{rid}").status_code == 404


def test_list_all_saves_across_runs(client):
    a = client.post("/api/runs", json={"name": "A"}).json()["id"]
    b = client.post("/api/runs", json={"name": "B"}).json()["id"]
    client.post(f"/api/runs/{a}/saves?kind=manual&label=one", json=body(1))
    client.post(f"/api/runs/{b}/saves?kind=manual&label=two", json=body(2))
    got = client.get("/api/saves").json()
    assert [(g["label"], g["run_name"], g["run_id"]) for g in got] == [("two", "B", b), ("one", "A", a)]
