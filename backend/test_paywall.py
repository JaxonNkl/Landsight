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


def fake_post(url, json=None, **kw):
    assert url.endswith("/transactions") and json["items"][0]["price_id"] == "pri_test"
    paddle_txn.update(id="txn_01testtesttest", status="ready", custom_data=json["custom_data"], items=[{"price": {"id": "pri_test"}}])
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
            "data": {"id": "txn_01testtesttest", "status": status, "custom_data": cd or paddle_txn["custom_data"],
                     "items": [{"price": {"id": price}}]}}


def test_flow():
    assert c.get("/v1/config").json()["paywall"] is True
    assert c.post("/jobs", json={"lat": LAT, "lon": LON}).status_code == 410
    co = c.post("/v1/checkout", json={"lat": LAT, "lon": LON, "label": "x"}).json()
    assert co["report_key"] == KEY and co["transaction_id"] == "txn_01testtesttest"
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
    assert api.store.get_json("txn/txn_01testtesttest.json")["status"] == "pending"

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


if __name__ == "__main__":
    test_flow(); test_status_via_api_when_webhook_late(); test_signature_rotation()
    print("OK")
