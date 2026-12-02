#!/usr/bin/env python3
"""Wgrywa backend/ do Hugging Face Space (Docker). Używane przez .github/workflows/deploy.yml.

Zmienne: HF_TOKEN (wymagany), HF_SPACE (opcjonalnie "user/nazwa", domyślnie <user>/landsight-api), LANDSIGHT_API_KEY.
Wypisuje adres Space do $GITHUB_OUTPUT jako url=...
"""
import os, pathlib, re, shutil, tempfile
from huggingface_hub import HfApi

root = pathlib.Path(__file__).resolve().parent.parent
api = HfApi(token=os.environ["HF_TOKEN"])
user = api.whoami()["name"]
space = os.environ.get("HF_SPACE") or f"{user}/landsight-api"
api.create_repo(space, repo_type="space", space_sdk="docker", exist_ok=True, private=False)

with tempfile.TemporaryDirectory() as tmp:
    for f in ("Dockerfile", "requirements.txt", "api.py", "landsight_engine.py"):
        shutil.copy(root / "backend" / f, tmp)
    shutil.copy(root / "backend" / "README.space.md", pathlib.Path(tmp) / "README.md")
    api.upload_folder(folder_path=tmp, repo_id=space, repo_type="space",
                      commit_message=f"Sync z GitHub {os.environ.get('GITHUB_SHA', '')[:7]}".strip())

if os.environ.get("LANDSIGHT_API_KEY"):
    api.add_space_secret(space, "API_KEY", os.environ["LANDSIGHT_API_KEY"])

url = "https://" + re.sub(r"[^a-z0-9-]", "-", space.replace("/", "-").lower()) + ".hf.space"
print("Space:", space, "->", url)
if os.environ.get("GITHUB_OUTPUT"):
    with open(os.environ["GITHUB_OUTPUT"], "a") as fh:
        fh.write(f"url={url}\n")
