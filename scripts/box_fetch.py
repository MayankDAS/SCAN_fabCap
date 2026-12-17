#!/usr/bin/env python3
"""
Download the Tech Hub listing workbook from Box, for box_to_master.py.

The listing is edited in Excel Online and saved in Box. Every save makes a new
Box version. The workflow runs this on a schedule, hashes the bytes, and only
copies it into the master Google Sheet when the hash is new.

Two ways to reach the file. Set one in GitHub secrets:

  A. Box app, Client Credentials Grant (preferred: the file stays private)
       BOX_CLIENT_ID, BOX_CLIENT_SECRET
       BOX_SUBJECT_TYPE   "enterprise" (default) or "user"
       BOX_SUBJECT_ID     enterprise id, or the Box user id that owns the file
       BOX_FILE_ID        the number in https://<x>.box.com/file/<BOX_FILE_ID>
     With subject "enterprise" the app signs in as its service account, so the
     file (or its folder) must be shared with that account's
     AutomationUser_...@boxdevedition.com address as Viewer.

  B. Shared link (no Box app; anyone holding the link can download the file)
       BOX_SHARED_LINK    https://<x>.box.com/s/<hash>, access "People with the link"

Usage:
  python scripts/box_fetch.py --out listing.xlsx
Writes sha256=<hex> and name=<file name> to $GITHUB_OUTPUT. Never prints cell data.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import sys
from pathlib import Path

import requests

API = "https://api.box.com"
TIMEOUT = 60


def say(msg: str) -> None:
    print(msg, flush=True)


def stop(msg: str) -> None:
    print(f"\nERROR  {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def via_app(dest: Path) -> str:
    file_id = env("BOX_FILE_ID") or stop("BOX_FILE_ID is not set.")
    subject_type = env("BOX_SUBJECT_TYPE", "enterprise") or "enterprise"
    subject_id = env("BOX_SUBJECT_ID") or stop("BOX_SUBJECT_ID is not set (enterprise id or user id).")
    tok = requests.post(f"{API}/oauth2/token", timeout=TIMEOUT, data={
        "grant_type": "client_credentials",
        "client_id": env("BOX_CLIENT_ID"),
        "client_secret": env("BOX_CLIENT_SECRET"),
        "box_subject_type": subject_type,
        "box_subject_id": subject_id,
    })
    if not tok.ok:
        stop(f"Box sign in failed: HTTP {tok.status_code} {tok.text[:300]}. "
             "Check that the app uses Client Credentials Grant and that the Box admin authorized it.")
    head = {"Authorization": f"Bearer {tok.json()['access_token']}"}

    meta = requests.get(f"{API}/2.0/files/{file_id}", headers=head, timeout=TIMEOUT,
                        params={"fields": "name,modified_at,modified_by,sha1"})
    if meta.status_code == 404:
        stop("Box file not found. Check BOX_FILE_ID, and share the file with the app's service account "
             "(AutomationUser_...@boxdevedition.com) as Viewer.")
    if not meta.ok:
        stop(f"Box file info: HTTP {meta.status_code} {meta.text[:300]}")
    m = meta.json()
    say(f"  box: {m.get('name')}  (last saved {m.get('modified_at')} by "
        f"{(m.get('modified_by') or {}).get('name', '?')})")

    body = requests.get(f"{API}/2.0/files/{file_id}/content", headers=head, timeout=TIMEOUT)
    if not body.ok:
        stop(f"Box download: HTTP {body.status_code}")
    dest.write_bytes(body.content)
    return m.get("name") or "listing.xlsx"


def via_shared_link(dest: Path, link: str) -> str:
    # https://x.box.com/s/<hash>  ->  https://x.box.com/shared/static/<hash>  (direct download)
    m = re.match(r"^(https://[\w.-]*box\.com)/s/(\w+)", link)
    url = f"{m.group(1)}/shared/static/{m.group(2)}" if m else link
    resp = requests.get(url, timeout=TIMEOUT, allow_redirects=True)
    if not resp.ok:
        stop(f"Box shared link: HTTP {resp.status_code}. Set the link access to 'People with the link'.")
    if not resp.content.startswith(b"PK"):
        stop("Box shared link did not return an .xlsx (probably a sign in page). "
             "Set the link access to 'People with the link', or use the Box app secrets instead.")
    dest.write_bytes(resp.content)
    cd = resp.headers.get("content-disposition", "")
    name = re.search(r'filename="?([^";]+)', cd)
    say("  box: shared link download")
    return name.group(1) if name else "listing.xlsx"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="where to save the workbook")
    args = ap.parse_args()
    dest = Path(args.out)

    say("Box")
    if env("BOX_CLIENT_ID") and env("BOX_CLIENT_SECRET"):
        name = via_app(dest)
    elif env("BOX_SHARED_LINK"):
        name = via_shared_link(dest, env("BOX_SHARED_LINK"))
    else:
        stop("No Box access set. Add BOX_CLIENT_ID + BOX_CLIENT_SECRET + BOX_SUBJECT_ID + BOX_FILE_ID, "
             "or BOX_SHARED_LINK, as repository secrets.")

    data = dest.read_bytes()
    if not data.startswith(b"PK"):
        stop("The Box file is not an .xlsx workbook.")
    digest = hashlib.sha256(data).hexdigest()
    say(f"  {len(data):,} bytes  sha256 {digest[:12]}")
    with Path(os.environ.get("GITHUB_OUTPUT", os.devnull)).open("a") as out:
        out.write(f"sha256={digest}\nname={name}\n")


if __name__ == "__main__":
    main()
