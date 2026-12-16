"""Paywall Paddle egzekwowany po stronie serwera.

Przepływ:
 1. POST /v1/checkout: serwer tworzy transakcję w Paddle API z własną ceną (PADDLE_PRICE_ID) i custom_data
    {report_key, claim_hash}; przeglądarka dostaje transaction_id (do Paddle.Checkout.open) i jednorazowy sekret claim,
    którego skrót (SHA-256) zna tylko serwer. Paddle i webhook widzą sam skrót.
 2. Paddle wysyła webhook transaction.paid / transaction.completed. Weryfikujemy nagłówek Paddle-Signature
    (HMAC-SHA256 z „ts:surowa_treść”, okno 5 min), cenę z listy dozwolonych i zapisujemy transakcję jako opłaconą.
 3. GET /v1/unlock/status?txn=…&claim=…: gdy transakcja opłacona, a skrót claim się zgadza, serwer wydaje podpisany
    token dostępu do tego jednego raportu (HMAC, UNLOCK_SECRET, ważny UNLOCK_TTL_DAYS). Token jest bezstanowy;
    utracony token można odtworzyć tym samym claim (zapisany w localStorage kupującego).
 4. POST /v1/report z „Authorization: Bearer <token>”: pełny raport z cache w Cloud Storage albo liczony raz i zapisany.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time

import requests

PADDLE_ENV = os.environ.get("PADDLE_ENV", "sandbox")                     # sandbox | production
PADDLE_API = "https://api.paddle.com" if PADDLE_ENV == "production" else "https://sandbox-api.paddle.com"
SIG_TOLERANCE = 300                                                      # s, ochrona przed powtórzeniem starego webhooka
PAID_EVENTS = {"transaction.paid", "transaction.completed"}
PAID_STATUSES = {"paid", "completed"}


SECRET_ENVS = {"PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET", "UNLOCK_SECRET", "PADDLE_PRICE_ID", "PADDLE_CLIENT_TOKEN"}


def env(name: str) -> str:
    # sekrety wklejane w terminalu bywają z ESC[200~ … ESC[201~ (bracketed paste) albo z końcem linii: usuwamy je
    v = re.sub(r"\x1b\[20[01]~", "", os.environ.get(name, ""))
    return "".join(c for c in v if c.isprintable() and not c.isspace()) if name in SECRET_ENVS else v.strip()


def enabled() -> bool:
    return all(env(k) for k in ("PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET", "PADDLE_PRICE_ID", "UNLOCK_SECRET"))


def allowed_prices() -> set[str]:
    return {p.strip() for p in (env("PADDLE_PRICE_ID") + "," + env("PADDLE_EXTRA_PRICE_IDS")).split(",") if p.strip()}


def sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


# ---------------------------------------------------------------- webhook Paddle
def verify_signature(raw: bytes, header: str | None, secret: str, now: float | None = None) -> bool:
    """Paddle-Signature: ts=<unix>;h1=<hex>[;h1=<hex>…] (kilka h1 przy rotacji sekretu)."""
    if not header or not secret:
        return False
    ts, sigs = None, []
    for part in header.split(";"):
        k, _, v = part.strip().partition("=")
        if k == "ts":
            ts = v
        elif k == "h1":
            sigs.append(v)
    if not ts or not ts.isdigit() or not sigs:
        return False
    current_ts = time.time() if now is None else now                     # now=0 to też jawna wartość (testy)
    if abs(current_ts - int(ts)) > SIG_TOLERANCE:
        return False
    want = hmac.new(secret.encode(), ts.encode() + b":" + raw, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(want, s) for s in sigs)


def paid_record(event: dict) -> dict | None:
    """Zdarzenie Paddle → zapis transakcji, gdy to opłacona transakcja z naszą ceną i naszymi custom_data."""
    if event.get("event_type") not in PAID_EVENTS:
        return None
    d = event.get("data") or {}
    cd = d.get("custom_data") or {}
    if d.get("status") not in PAID_STATUSES or not str(d.get("id", "")).startswith("txn_"):
        return None
    if not cd.get("report_key") or not cd.get("claim_hash"):
        return None
    prices = {((i.get("price") or {}).get("id") or i.get("price_id")) for i in d.get("items") or []}
    if not prices or not prices <= allowed_prices():
        return None
    return {"txn": d["id"], "report_key": str(cd["report_key"]), "claim_hash": str(cd["claim_hash"]), "status": "paid",
            "paid_at": int(time.time()), "event_id": event.get("event_id")}


# ---------------------------------------------------------------- Paddle API
def create_transaction(report_key: str, label: str | None) -> dict:
    """Transakcja z ceną ustaloną przez serwer; zwraca {txn, claim, report_key}. claim zna tylko kupujący."""
    claim = secrets.token_urlsafe(24)
    body = {"items": [{"price_id": env("PADDLE_PRICE_ID"), "quantity": 1}],
            "custom_data": {"report_key": report_key, "claim_hash": sha(claim), "label": (label or "")[:120]}}
    r = requests.post(f"{PADDLE_API}/transactions", json=body, timeout=15,
                      headers={"Authorization": f"Bearer {env('PADDLE_API_KEY')}", "Content-Type": "application/json"})
    r.raise_for_status()
    return {"txn": r.json()["data"]["id"], "claim": claim, "report_key": report_key}


def fetch_transaction(txn: str) -> dict | None:
    """Zapasowo, gdy webhook jeszcze nie doszedł: stan transakcji wprost z Paddle API (to też weryfikacja serwerowa)."""
    r = requests.get(f"{PADDLE_API}/transactions/{txn}", timeout=15, headers={"Authorization": f"Bearer {env('PADDLE_API_KEY')}"})
    if r.status_code != 200:
        return None
    return paid_record({"event_type": "transaction.paid", "data": r.json().get("data") or {}})


# ---------------------------------------------------------------- tokeny dostępu
def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def make_token(report_key: str, txn: str, days: int | None = None) -> tuple[str, int]:
    exp = int(time.time()) + 86400 * (days or int(env("UNLOCK_TTL_DAYS") or 365))
    payload = _b64(json.dumps({"k": report_key, "t": txn, "e": exp}, separators=(",", ":")).encode())
    sig = _b64(hmac.new(env("UNLOCK_SECRET").encode(), ("v1." + payload).encode(), hashlib.sha256).digest())
    return f"v1.{payload}.{sig}", exp


def check_token(token: str | None, report_key: str) -> dict | None:
    if not token or token.count(".") != 2 or not env("UNLOCK_SECRET"):
        return None
    v, payload, sig = token.split(".")
    want = _b64(hmac.new(env("UNLOCK_SECRET").encode(), f"{v}.{payload}".encode(), hashlib.sha256).digest())
    if v != "v1" or not hmac.compare_digest(want, sig):
        return None
    try:
        p = json.loads(_unb64(payload))
    except ValueError:
        return None
    if p.get("k") != report_key or int(p.get("e", 0)) < time.time():
        return None
    return p
