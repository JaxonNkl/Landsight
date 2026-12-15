"""Testy paywalla bez sieci: python3 -m pytest backend/test_paywall.py (albo python3 backend/test_paywall.py).
Paddle API i silnik są podmienione; magazyn to katalog tymczasowy."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import tempfile
import time

os.environ.update(STORE_DIR=tempfile.mkdtemp(), LEGACY_JOBS="0", PADDLE_API_KEY="test_api", PADDLE_WEBHOOK_SECRET="whsec_test",
                  PADDLE_PRICE_ID="pri_test", UNLOCK_SECRET="u" * 32, PADDLE_ENV="sandbox")
sys.path.insert(0, os.path.dirname(__file__))

from fastapi.testclient import TestClient  # noqa: E402

import api  # noqa: E402
import paywall  # noqa: E402

c = TestClient(api.app)
LAT, LON = 52.2297, 21.0122
KEY = api.job_key(LAT, LON)
calls = {"engine": 0}


class Resp:
    def __init__(self, code, data):
        self.status_code, self._d = code, data

    def json(self):
        return self._d

    def raise_for_status(self):
        if self.status_code >= 400:
            raise paywall.requests.HTTPError(str(self.status_code))


paddle_txn: dict = {}


txn_n = [0]


def fake_post(url, json=None, **kw):
    assert url.endswith("/transactions") and json["items"][0]["price_id"] == "pri_test"
    txn_n[0] += 1
    paddle_txn.clear()
    paddle_txn.update(id="txn_01test%08d" % txn_n[0], status="ready", custom_data=json["custom_data"], items=[{"price": {"id": "pri_test"}}])
    return Resp(201, {"data": dict(paddle_txn)})


def fake_get(url, **kw):
    return Resp(200, {"data": dict(paddle_txn)})


def fake_compute(lat, lon, label=None, **kw):
    calls["engine"] += 1
    return {"engine": "test", "lat": lat, "lon": lon}, {"rgb.jpg": b"\xff\xd8x"}


paywall.requests.post, paywall.requests.get = fake_post, fake_get
api.engine.compute_report = fake_compute


def signed(body: dict, secret="whsec_test", ts=None):
    raw = json.dumps(body).encode()
    ts = str(ts or int(time.time()))
    h = hmac.new(secret.encode(), ts.encode() + b":" + raw, hashlib.sha256).hexdigest()
    return raw, {"Paddle-Signature": f"ts={ts};h1={h}", "Content-Type": "application/json"}


def event(status="completed", price="pri_test", cd=None):
    return {"event_id": "evt_1", "event_type": "transaction.completed",
            "data": {"id": paddle_txn["id"], "status": status, "custom_data": cd or paddle_txn["custom_data"],
                     "items": [{"price": {"id": price}}]}}


def test_flow():
    assert c.get("/v1/config").json()["paywall"] is True
    assert c.post("/jobs", json={"lat": LAT, "lon": LON}).status_code == 410
    co = c.post("/v1/checkout", json={"lat": LAT, "lon": LON, "label": "x"}).json()
    assert co["report_key"] == KEY and co["transaction_id"] == paddle_txn["id"]
    claim = co["claim"]
    assert paddle_txn["custom_data"]["claim_hash"] == paywall.sha(claim) and claim not in json.dumps(paddle_txn)

    # przed płatnością: pending, bez tokenu; pełny raport zablokowany
    st = c.get("/v1/unlock/status", params={"txn": co["transaction_id"], "claim": claim}).json()
    assert st["status"] == "pending" and "token" not in st
    assert c.post("/v1/report", json={"lat": LAT, "lon": LON}).status_code == 402

    # webhook: zły podpis, stary znacznik czasu, obca cena, zmienione custom_data
    raw, h = signed(event())
    assert c.post("/v1/paddle/webhook", content=raw, headers=h | {"Paddle-Signature": h["Paddle-Signature"][:-2] + "00"}).status_code == 401
    raw2, h2 = signed(event(), ts=int(time.time()) - 3600)
    assert c.post("/v1/paddle/webhook", content=raw2, headers=h2).status_code == 401
    raw3, h3 = signed(event(price="pri_cheap"))
    assert c.post("/v1/paddle/webhook", content=raw3, headers=h3).status_code == 200
    raw4, h4 = signed(event(cd={"report_key": KEY, "claim_hash": "0" * 64}))
    assert c.post("/v1/paddle/webhook", content=raw4, headers=h4).json().get("ignored") == "mismatch"
    assert api.store.get_json(f"txn/{co['transaction_id']}.json")["status"] == "pending"

    # poprawny webhook → token
    assert c.post("/v1/paddle/webhook", content=raw, headers=h).status_code == 200
    assert c.get("/v1/unlock/status", params={"txn": co["transaction_id"], "claim": "z" * 32}).status_code == 404
    st = c.get("/v1/unlock/status", params={"txn": co["transaction_id"], "claim": claim}).json()
    assert st["status"] == "paid" and st["report_key"] == KEY
    tok = st["token"]

    # token działa tylko dla swojego raportu; raport liczony raz, potem z magazynu
    auth = {"Authorization": "Bearer " + tok}
    assert c.post("/v1/report", json={"lat": 50.06, "lon": 19.94}, headers=auth).status_code == 402
    r1 = c.post("/v1/report", json={"lat": LAT, "lon": LON}, headers=auth).json()
    r2 = c.post("/v1/report", json={"lat": LAT, "lon": LON}, headers=auth).json()
    assert r1["cached"] is False and r2["cached"] is True and calls["engine"] == 1
    assert r2["layers"]["rgb.jpg"].startswith("data:image/jpeg;base64,")
    bad = tok[:-3] + ("aaa" if not tok.endswith("aaa") else "bbb")
    assert c.post("/v1/report", json={"lat": LAT, "lon": LON}, headers={"Authorization": "Bearer " + bad}).status_code == 402


def test_status_via_api_when_webhook_late():
    """Webhook nie doszedł: status pyta Paddle API i też weryfikuje cenę i claim."""
    co = c.post("/v1/checkout", json={"lat": 50.06, "lon": 19.94}).json()
    paddle_txn["status"] = "paid"
    st = c.get("/v1/unlock/status", params={"txn": co["transaction_id"], "claim": co["claim"]}).json()
    assert st["status"] == "paid" and paywall.check_token(st["token"], api.job_key(50.06, 19.94))


def test_signature_rotation():
    raw = b'{"a":1}'
    ts = str(int(time.time()))
    good = hmac.new(b"s", ts.encode() + b":" + raw, hashlib.sha256).hexdigest()
    assert paywall.verify_signature(raw, f"ts={ts};h1={'0' * 64};h1={good}", "s")
    assert not paywall.verify_signature(raw, f"ts={ts}", "s") and not paywall.verify_signature(raw, None, "s")


def test_signature_now_zero():
    """now=0 to jawna wartość: podpis sprzed „chwili 0” o więcej niż 5 min jest odrzucany, a nie liczony od dziś."""
    raw = b'{"a":1}'
    sig = lambda ts: hmac.new(b"s", ts.encode() + b":" + raw, hashlib.sha256).hexdigest()
    ts_now = str(int(time.time()))
    assert paywall.verify_signature(raw, f"ts={ts_now};h1={sig(ts_now)}", "s")             # bez now: bieżący czas
    assert not paywall.verify_signature(raw, f"ts={ts_now};h1={sig(ts_now)}", "s", now=0)  # względem 0 to bardzo stary podpis
    assert paywall.verify_signature(raw, f"ts=100;h1={sig('100')}", "s", now=0)            # 100 s od „0”: w oknie
    assert not paywall.verify_signature(raw, f"ts=400;h1={sig('400')}", "s", now=0)        # 400 s > 300 s


def test_rate_limit_trim_keeps_fresh():
    """Po przekroczeniu RL_MAX wypadają najdawniej aktywne adresy; świeże wpisy i ich liczniki zostają."""
    old_max = api.RL_MAX
    try:
        api._rl.clear(); api.RL_MAX = 3
        for ip in ("a", "b", "c"):
            assert not api._limited(ip, 2)
        assert not api._limited("a", 2)          # „a” znów aktywny: 2 trafienia, przesunięty na koniec
        assert not api._limited("d", 2)          # przepełnienie: wypada „b” (najdawniej aktywny), nie wszystko
        assert list(api._rl) == ["c", "a", "d"] and len(api._rl["a"]) == 2
        assert api._limited("a", 2)              # limit „a” przetrwał przycinanie
    finally:
        api.RL_MAX = old_max; api._rl.clear()


def _paid_checkout(lat, lon):
    co = c.post("/v1/checkout", json={"lat": lat, "lon": lon}).json()
    raw, h = signed(event())
    assert c.post("/v1/paddle/webhook", content=raw, headers=h).status_code == 200
    return co


def test_reentry_same_claim_and_webhook_cannot_overwrite():
    lat, lon = 51.1079, 17.0385
    key = api.job_key(lat, lon)
    co = _paid_checkout(lat, lon)
    q = {"txn": co["transaction_id"], "claim": co["claim"]}
    t1 = c.get("/v1/unlock/status", params=q).json()
    time.sleep(1.1)                               # inny czas wygaśnięcia = inny token
    t2 = c.get("/v1/unlock/status", params=q).json()   # zgubiony token: ten sam claim wydaje nowy, bez płacenia
    assert t1["status"] == t2["status"] == "paid" and t1["token"] != t2["token"]
    assert paywall.check_token(t1["token"], key) and paywall.check_token(t2["token"], key)
    path = f"txn/{co['transaction_id']}.json"
    before = api.store.get_json(path)

    # błędne webhooki po płatności: obcy claim, obcy raport, zły podpis, zdarzenie o innym stanie
    for bad in (event(cd={"report_key": key, "claim_hash": "0" * 64}),
                event(cd={"report_key": "1_1", "claim_hash": before["claim_hash"]})):
        raw, h = signed(bad)
        assert c.post("/v1/paddle/webhook", content=raw, headers=h).json().get("ignored") == "mismatch"
    raw, h = signed(event(), secret="whsec_wrong")
    assert c.post("/v1/paddle/webhook", content=raw, headers=h).status_code == 401
    raw, h = signed(event(status="past_due"))
    assert c.post("/v1/paddle/webhook", content=raw, headers=h).status_code == 200
    after = api.store.get_json(path)
    assert after == before and after["status"] == "paid" and after["report_key"] == key
    assert c.get("/v1/unlock/status", params=q).json()["status"] == "paid"


def test_lock_conflict_stale_and_heartbeat():
    lat, lon = 50.2649, 19.0238
    key = api.job_key(lat, lon)
    co = _paid_checkout(lat, lon)
    tok = c.get("/v1/unlock/status", params={"txn": co["transaction_id"], "claim": co["claim"]}).json()["token"]
    auth = {"Authorization": "Bearer " + tok}
    lk = f"locks/{key}.json"
    api.store.put_json(lk, {"t": time.time()})                         # inna instancja liczy
    r = c.post("/v1/report", json={"lat": lat, "lon": lon}, headers=auth)
    assert r.status_code == 409 and r.headers.get("retry-after") == api.RETRY_AFTER
    api.store.put_json(lk, {"t": time.time() - api.LOCK_STALE - 1})    # porzucony znacznik (np. OOM): przejmujemy
    seen = []
    old_beat, old_compute = api.LOCK_BEAT, api.engine.compute_report

    def compute(lat, lon, label=None, progress=None, **kw):
        api.store.put_json(lk, {"t": 0})                                 # udajemy upływ czasu od ostatniego odświeżenia
        progress("ndvi", 0.5)
        seen.append(api.store.get_json(lk)["t"])
        return fake_compute(lat, lon, label)
    try:
        api.LOCK_BEAT, api.engine.compute_report = 0, compute
        assert c.post("/v1/report", json={"lat": lat, "lon": lon}, headers=auth).json()["cached"] is False
    finally:
        api.LOCK_BEAT, api.engine.compute_report = old_beat, old_compute
    assert seen and time.time() - seen[0] < 5                         # znacznik odświeżony w trakcie liczenia
    assert api.store.get(lk) is None                                   # i usunięty po zakończeniu


if __name__ == "__main__":
    test_flow(); test_status_via_api_when_webhook_late(); test_signature_rotation(); test_signature_now_zero()
    test_rate_limit_trim_keeps_fresh(); test_reentry_same_claim_and_webhook_cannot_overwrite(); test_lock_conflict_stale_and_heartbeat()
    print("OK")
