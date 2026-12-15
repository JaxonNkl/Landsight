"""Przechowywanie bez bazy SQL: obiekty w Cloud Storage (GCS_BUCKET) albo, lokalnie i w testach, katalog STORE_DIR.

Układ kluczy:
  reports/<klucz>/<wersja silnika>.json.gz   gotowy raport (report.json + warstwy), żeby nie liczyć drugi raz
  txn/<id transakcji Paddle>.json            transakcja: klucz raportu, skrót claim, status płatności
  locks/<klucz>.json                         znacznik „liczę” (create-if-absent), żeby dwie instancje nie liczyły tego samego
Reguły usuwania (lifecycle) ustawia scripts/gcp_setup.sh, nie kod.
"""
from __future__ import annotations

import gzip
import json
import os
import pathlib
import threading


class Store:
    def get(self, key: str) -> bytes | None: ...
    def put(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> None: ...
    def create(self, key: str, data: bytes) -> bool: ...      # zapis tylko gdy obiektu nie ma; False = już istnieje
    def delete(self, key: str) -> None: ...

    def get_json(self, key: str):
        b = self.get(key)
        if b is None:
            return None
        if key.endswith(".gz"):
            b = gzip.decompress(b)
        return json.loads(b)

    def put_json(self, key: str, obj) -> None:
        b = json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()
        if key.endswith(".gz"):
            b = gzip.compress(b, 6)
        self.put(key, b, "application/json")


class LocalStore(Store):
    def __init__(self, root: str):
        self.root = pathlib.Path(root)
        self.lock = threading.Lock()

    def _p(self, key: str) -> pathlib.Path:
        if ".." in key.split("/"):
            raise ValueError("bad key")
        return self.root / key

    def get(self, key):
        p = self._p(key)
        return p.read_bytes() if p.exists() else None

    def put(self, key, data, content_type="application/octet-stream"):
        p = self._p(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(p.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(p)

    def create(self, key, data):
        with self.lock:
            if self._p(key).exists():
                return False
            self.put(key, data)
            return True

    def delete(self, key):
        self._p(key).unlink(missing_ok=True)


class GcsStore(Store):
    def __init__(self, bucket: str):
        from google.api_core.exceptions import NotFound, PreconditionFailed   # tylko na Cloud Run
        from google.cloud import storage
        self.b = storage.Client().bucket(bucket)
        self.NotFound, self.PreconditionFailed = NotFound, PreconditionFailed

    def get(self, key):
        try:
            return self.b.blob(key).download_as_bytes()
        except self.NotFound:
            return None

    def put(self, key, data, content_type="application/octet-stream"):
        self.b.blob(key).upload_from_string(data, content_type=content_type)

    def create(self, key, data):
        try:
            self.b.blob(key).upload_from_string(data, content_type="application/json", if_generation_match=0)
            return True
        except self.PreconditionFailed:
            return False

    def delete(self, key):
        try:
            self.b.blob(key).delete()
        except self.NotFound:
            pass


def make_store() -> Store:
    bucket = os.environ.get("GCS_BUCKET", "")
    return GcsStore(bucket) if bucket else LocalStore(os.environ.get("STORE_DIR", "/tmp/landsight-store"))
