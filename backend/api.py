"""Landsight API: kolejka obliczeń raportów + geokodowanie.

Uruchomienie lokalne:  uvicorn api:app --port 7860
Endpointy:
  GET  /health
  GET  /geocode?q=...            adres (Nominatim) albo identyfikator działki TERYT (ULDK GUGiK)
  POST /jobs {lat, lon, label}   zleca raport, zwraca {id, status}
  GET  /jobs/{id}                status: queued | running | done | error, etap i postęp
  GET  /jobs/{id}/bundle         gotowy raport: report.json + warstwy jako data URI
Jeśli ustawiona jest zmienna API_KEY, POST /jobs wymaga nagłówka X-Landsight-Key (wywołuje go tylko Worker).
"""
from __future__ import annotations

import base64
import collections
import os
import queue
import re
import threading
import time
import uuid

import requests
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import landsight_engine as engine

API_KEY = os.environ.get("API_KEY", "")
MAX_QUEUE = int(os.environ.get("MAX_QUEUE", "20"))
KEEP_DONE = 200                                         # ile gotowych raportów trzymać w pamięci
UA = "Landsight/0.4 (open-source portfolio project; github.com/JaxonNkl/Landsight)"

app = FastAPI(title="Landsight API", version=engine.ENGINE_VERSION)
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("CORS_ORIGINS", "*").split(","), allow_methods=["GET", "POST"],
                   allow_headers=["*"])

jobs: "collections.OrderedDict[str, dict]" = collections.OrderedDict()
by_key: dict[str, str] = {}
q: "queue.Queue[str]" = queue.Queue()
lock = threading.Lock()
STAGES = {"list": (0.00, 0.10), "clouds": (0.10, 0.40), "ndvi": (0.40, 0.80), "layers": (0.80, 0.97), "scores": (0.97, 1.0)}


def job_key(lat: float, lon: float) -> str:
    return f"{round(lat * 1e4)}_{round(lon * 1e4)}"         # siatka ~10 m, ta sama co piksel raportu


def worker():
    while True:
        jid = q.get()
        job = jobs.get(jid)
        if not job:
            continue
        job.update(status="running", started=time.time())

        def progress(stage, frac):
            a, b = STAGES.get(stage, (0, 1))
            job.update(stage=stage, pct=round(a + (b - a) * frac, 3))

        try:
            report, layers = engine.compute_report(job["lat"], job["lon"], label=job["label"], progress=progress)
            job["bundle"] = {"report": report, "layers": {k: _data_uri(k, v) for k, v in layers.items()}}
            job.update(status="done", pct=1.0, stage="done", finished=time.time())
        except engine.EngineError as e:
            job.update(status="error", error=str(e), finished=time.time())
        except Exception as e:  # noqa: BLE001 - błąd techniczny zwracamy jako kod, szczegóły w logu
            print("job failed", jid, repr(e), flush=True)
            job.update(status="error", error="internal", finished=time.time())
        finally:
            _trim()


def _data_uri(name: str, data: bytes) -> str:
    mime = "image/jpeg" if name.endswith(".jpg") else "image/png"
    return f"data:{mime};base64," + base64.b64encode(data).decode()


def _trim():
    with lock:
        done = [k for k, j in jobs.items() if j["status"] in ("done", "error")]
        for k in done[:-KEEP_DONE]:
            by_key.pop(jobs[k]["key"], None)
            jobs.pop(k, None)


threading.Thread(target=worker, daemon=True).start()


class JobIn(BaseModel):
    lat: float = Field(ge=49.0, le=54.9)
    lon: float = Field(ge=14.1, le=24.2)
    label: str | None = Field(default=None, max_length=160)


def public(job: dict) -> dict:
    pos = None
    if job["status"] == "queued":
        pos = sum(1 for j in jobs.values() if j["status"] == "queued" and j["created"] < job["created"]) + 1
    return {k: job.get(k) for k in ("id", "key", "status", "stage", "pct", "error")} | {"position": pos}


@app.get("/health")
def health():
    running = sum(1 for j in jobs.values() if j["status"] == "running")
    return {"ok": True, "engine": engine.ENGINE_VERSION, "queued": q.qsize(), "running": running}


@app.post("/jobs")
def create_job(body: JobIn, x_landsight_key: str | None = Header(default=None)):
    if API_KEY and x_landsight_key != API_KEY:
        raise HTTPException(401, "unauthorized")
    key = job_key(body.lat, body.lon)
    with lock:
        jid = by_key.get(key)
        if jid and jid in jobs and jobs[jid]["status"] != "error":
            return public(jobs[jid])
        if q.qsize() >= MAX_QUEUE:
            raise HTTPException(503, "queue_full")
        jid = uuid.uuid4().hex[:12]
        jobs[jid] = dict(id=jid, key=key, lat=body.lat, lon=body.lon, label=body.label, status="queued", stage="queued",
                         pct=0.0, created=time.time())
        by_key[key] = jid
    q.put(jid)
    return public(jobs[jid])


@app.get("/jobs/{jid}")
def get_job(jid: str):
    job = jobs.get(jid)
    if not job:
        raise HTTPException(404, "not_found")
    return public(job)


@app.get("/jobs/{jid}/bundle")
def get_bundle(jid: str):
    job = jobs.get(jid)
    if not job or job["status"] != "done":
        raise HTTPException(404, "not_ready")
    return job["bundle"]


# ---------------------------------------------------------------- geokodowanie
_geo_cache: "collections.OrderedDict[str, list]" = collections.OrderedDict()
_geo_lock = threading.Lock()
_last_nominatim = [0.0]
TERYT = re.compile(r"^\d{6}_\d\.\d{4}(\.[\w/]+)*\.[\w/]+$")


def _nominatim(qs: str, lang: str) -> list[dict]:
    with _geo_lock:                                       # polityka Nominatim: maks. 1 zapytanie na sekundę
        wait = 1.05 - (time.time() - _last_nominatim[0])
        if wait > 0:
            time.sleep(wait)
        _last_nominatim[0] = time.time()
    r = requests.get("https://nominatim.openstreetmap.org/search", timeout=15, headers={"User-Agent": UA, "Accept-Language": lang},
                     params={"q": qs, "format": "jsonv2", "countrycodes": "pl", "limit": 6, "addressdetails": 0})
    r.raise_for_status()
    return [{"label": x["display_name"], "lat": float(x["lat"]), "lon": float(x["lon"]), "kind": x.get("type", "")} for x in r.json()]


def _uldk(parcel: str) -> list[dict]:
    r = requests.get("https://uldk.gugik.gov.pl/", timeout=15, headers={"User-Agent": UA},
                     params={"request": "GetParcelById", "id": parcel, "result": "geom_wkt,teryt", "srid": "4326"})
    lines = r.text.strip().splitlines()
    if not lines or lines[0].strip() != "0" or len(lines) < 2:
        return []
    wkt = lines[1].split(";")[-1].split("|")[0]
    pts = [tuple(map(float, p.split())) for p in re.findall(r"-?\d+\.\d+ -?\d+\.\d+", wkt)]
    if not pts:
        return []
    lon = sum(p[0] for p in pts) / len(pts)
    lat = sum(p[1] for p in pts) / len(pts)
    return [{"label": f"Działka {parcel}", "lat": lat, "lon": lon, "kind": "parcel"}]


@app.get("/geocode")
def geocode(q: str, lang: str = "pl"):
    qs = q.strip()[:200]
    if len(qs) < 3:
        return []
    ck = f"{lang}|{qs.lower()}"
    if ck in _geo_cache:
        return _geo_cache[ck]
    try:
        out = _uldk(qs) if TERYT.match(qs) else _nominatim(qs, lang if lang in ("pl", "en") else "pl")
    except requests.RequestException:
        raise HTTPException(502, "geocoder_unavailable")
    _geo_cache[ck] = out
    if len(_geo_cache) > 2000:
        _geo_cache.popitem(last=False)
    return out
