"""Landsight API: kolejka obliczeń raportów + geokodowanie.

Uruchomienie lokalne:  uvicorn api:app --port 7860
Endpointy:
  GET  /health
  GET  /geocode?q=...            adres (Nominatim) albo identyfikator działki TERYT (ULDK GUGiK)
  POST /jobs {lat, lon, label}   zleca raport, zwraca {id, status}
  GET  /jobs/{id}                status: queued | running | done | error, etap i postęp
  GET  /jobs/{id}/bundle         gotowy raport: report.json + warstwy jako data URI
Jeśli ustawiona jest zmienna API_KEY, POST /jobs wymaga nagłówka X-Landsight-Key (wywołuje go tylko Worker).
Kolejka /jobs liczy w wątku w tle; na Cloud Run z rozliczaniem CPU za żądania (CPU przydzielane tylko w trakcie
żądania) używaj /v1/report, który liczy w ramach żądania. LEGACY_JOBS=0 wyłącza /jobs.

Paywall (Paddle, bez bazy SQL; stan w Cloud Storage, patrz paywall.py i storage.py):
  GET  /v1/config                publiczna konfiguracja płatności (token klienta Paddle, środowisko, cena)
  POST /v1/checkout {lat,lon}    transakcja Paddle z ceną serwera → {transaction_id, claim, report_key}
  POST /v1/paddle/webhook        zdarzenia Paddle (weryfikacja Paddle-Signature)
  GET  /v1/unlock/status         ?txn=&claim= → {status: pending|paid, token, exp}
  POST /v1/report {lat,lon}      pełny raport z tokenem (Authorization: Bearer …), z cache albo liczony raz
"""
from __future__ import annotations

import base64
import collections
import hmac
import json
import os
import queue
import re
import threading
import time
import uuid

import requests
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, Field

import landsight_engine as engine
import paywall
from storage import make_store

API_KEY = os.environ.get("API_KEY", "")
MAX_QUEUE = int(os.environ.get("MAX_QUEUE", "20"))
KEEP_DONE = 200                                         # ile gotowych raportów trzymać w pamięci
UA = "Landsight/0.4 (open-source portfolio project; github.com/JaxonNkl/Landsight)"

app = FastAPI(title="Landsight API", version=engine.ENGINE_VERSION)
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("CORS_ORIGINS", "*").split(","), allow_methods=["GET", "POST"],
                   allow_headers=["*"], expose_headers=["Retry-After"])
app.add_middleware(GZipMiddleware, minimum_size=2048)
LEGACY_JOBS = os.environ.get("LEGACY_JOBS", "1") != "0"
store = make_store()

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


if LEGACY_JOBS:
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
    return {"ok": True, "engine": engine.ENGINE_VERSION, "queued": q.qsize(), "running": running, "paywall": paywall.enabled()}


@app.post("/jobs")
def create_job(body: JobIn, x_landsight_key: str | None = Header(default=None)):
    if not LEGACY_JOBS:
        raise HTTPException(410, "use_v1_report")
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


# ---------------------------------------------------------------- paywall (Paddle) i pełny raport z serwera
_rl: dict[str, list[float]] = {}
_rl_lock = threading.Lock()
_key_locks: dict[str, threading.Lock] = collections.defaultdict(threading.Lock)
CHECKOUT_PER_HOUR = int(os.environ.get("CHECKOUT_PER_HOUR", "20"))
RL_MAX = 5000                                          # najwięcej adresów IP w pamięci limitu
LOCK_STALE = 5 * 60                                    # s: znacznik liczenia bez odświeżenia dłużej niż to = porzucony (np. OOM)
LOCK_BEAT = 60                                         # s: co ile liczenie odświeża swój znacznik
RETRY_AFTER = "5"                                      # s: najkrótsza przerwa przed ponowieniem przy 409 computing


def _limited(ip: str, per_hour: int) -> bool:
    """Prosty limit na instancję (bez bazy); Cloud Run ma niewiele instancji, a Paddle i tak ogranicza nadużycia."""
    now = time.time()
    with _rl_lock:
        hits = [t for t in _rl.pop(ip, []) if now - t < 3600]
        _rl[ip] = hits + [now]                         # na koniec słownika: kolejność = ostatnia aktywność
        while len(_rl) > RL_MAX:                       # usuwamy tylko najdawniej aktywne adresy, nie wszystkie limity naraz
            del _rl[next(iter(_rl))]
        return len(hits) >= per_hour


def _ip(req: Request) -> str:
    return (req.headers.get("x-forwarded-for") or (req.client.host if req.client else "")).split(",")[0].strip()


def _need_paywall():
    if not paywall.enabled():
        raise HTTPException(503, "paywall_disabled")


def _report_path(key: str) -> str:
    return f"reports/{key}/{engine.ENGINE_VERSION}.json.gz"


class PointIn(BaseModel):
    lat: float = Field(ge=49.0, le=54.9)
    lon: float = Field(ge=14.1, le=24.2)
    label: str | None = Field(default=None, max_length=160)


@app.get("/v1/config")
def v1_config():
    return {"paywall": paywall.enabled(), "env": paywall.PADDLE_ENV, "client_token": os.environ.get("PADDLE_CLIENT_TOKEN", ""),
            "price_id": os.environ.get("PADDLE_PRICE_ID", ""), "price_label": os.environ.get("PRICE_LABEL", ""),
            "engine": engine.ENGINE_VERSION}


@app.post("/v1/checkout")
def v1_checkout(body: PointIn, req: Request):
    _need_paywall()
    if _limited(_ip(req), CHECKOUT_PER_HOUR):
        raise HTTPException(429, "rate_limited")
    key = job_key(body.lat, body.lon)
    try:
        t = paywall.create_transaction(key, body.label)
    except requests.RequestException as e:
        body = getattr(getattr(e, "response", None), "text", "") or ""   # kod błędu Paddle (np. brak domyślnego linku płatności)
        print("paddle create failed", repr(e)[:200], body[:600], flush=True)
        raise HTTPException(502, "paddle_unavailable")
    store.put_json(f"txn/{t['txn']}.json", {"txn": t["txn"], "report_key": key, "claim_hash": paywall.sha(t["claim"]),
                                           "status": "pending", "created": int(time.time())})
    return {"transaction_id": t["txn"], "claim": t["claim"], "report_key": key}


@app.post("/v1/paddle/webhook")
async def v1_webhook(req: Request):
    raw = await req.body()
    if not paywall.verify_signature(raw, req.headers.get("paddle-signature"), os.environ.get("PADDLE_WEBHOOK_SECRET", "")):
        raise HTTPException(401, "bad_signature")
    try:
        event = json.loads(raw)
    except ValueError:
        raise HTTPException(400, "bad_json")
    rec = paywall.paid_record(event)
    if rec:
        old = store.get_json(f"txn/{rec['txn']}.json") or {}
        if (old.get("claim_hash") and old["claim_hash"] != rec["claim_hash"]) or (old.get("report_key") and old["report_key"] != rec["report_key"]):
            print("webhook claim mismatch", rec["txn"], flush=True)        # custom_data inne niż przy tworzeniu: nie ufamy
            return {"ok": True, "ignored": "mismatch"}
        store.put_json(f"txn/{rec['txn']}.json", old | rec)
    return {"ok": True}                                                   # 200 także dla zdarzeń, których nie obsługujemy


@app.get("/v1/unlock/status")
def v1_status(txn: str, claim: str):
    _need_paywall()
    if not re.fullmatch(r"txn_[a-z0-9]{10,40}", txn) or not 16 <= len(claim) <= 64:
        raise HTTPException(400, "bad_request")
    rec = store.get_json(f"txn/{txn}.json")
    if not rec or not hmac.compare_digest(rec.get("claim_hash", ""), paywall.sha(claim)):
        raise HTTPException(404, "not_found")
    if rec.get("status") != "paid":
        got = None
        try:
            got = paywall.fetch_transaction(txn)                         # webhook jeszcze nie doszedł: pytamy Paddle
        except requests.RequestException:
            pass
        if not got or got["claim_hash"] != rec["claim_hash"] or got["report_key"] != rec["report_key"]:
            return {"status": "pending", "report_key": rec["report_key"]}
        rec = rec | got
        store.put_json(f"txn/{txn}.json", rec)
    token, exp = paywall.make_token(rec["report_key"], txn)
    return {"status": "paid", "report_key": rec["report_key"], "token": token, "exp": exp}


@app.post("/v1/report")
def v1_report(body: PointIn, authorization: str | None = Header(default=None)):
    """Pełny raport tylko z ważnym tokenem. Liczony w ramach żądania (Cloud Run przydziela wtedy CPU), wynik w Cloud Storage."""
    key = job_key(body.lat, body.lon)
    tok = (authorization or "").removeprefix("Bearer ").strip()
    if not paywall.check_token(tok, key):
        raise HTTPException(402, "payment_required")
    path = _report_path(key)
    hit = store.get_json(path)
    if hit:
        return hit | {"cached": True}
    with _key_locks[key]:                                                 # ta sama instancja: jedno liczenie na klucz
        hit = store.get_json(path)
        if hit:
            return hit | {"cached": True}
        lk = f"locks/{key}.json"
        if not store.create(lk, json.dumps({"t": time.time()}).encode()):
            st = store.get_json(lk) or {}
            if time.time() - float(st.get("t", 0)) < LOCK_STALE:
                raise HTTPException(409, "computing", headers={"Retry-After": RETRY_AFTER})   # inna instancja liczy: przeglądarka ponowi
            store.put_json(lk, {"t": time.time()})
        beat = [time.time()]

        def progress(stage, frac):                                        # żywa blokada: odświeżana w trakcie liczenia
            if time.time() - beat[0] >= LOCK_BEAT:
                beat[0] = time.time()
                try:
                    store.put_json(lk, {"t": beat[0]})
                except Exception as e:  # noqa: BLE001 - nieudane odświeżenie nie przerywa liczenia
                    print("lock refresh failed", key, repr(e)[:200], flush=True)
        try:
            report, layers = engine.compute_report(body.lat, body.lon, label=body.label, progress=progress)
        except engine.EngineError as e:
            raise HTTPException(422, str(e))
        finally:
            store.delete(lk)
        bundle = {"report": report, "layers": {k: _data_uri(k, v) for k, v in layers.items()}}
        store.put_json(path, bundle)
        return bundle | {"cached": False}
