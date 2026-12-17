#!/usr/bin/env python3
"""
Copy the Box Tech Hub listing workbook into the master Google Sheet.

Run after box_fetch.py. Steps:
  1. check the workbook with the normal build (into a scratch folder), so a
     broken or half saved workbook never overwrites the master;
  2. for every tab in the workbook, clear the same tab in the master and write
     the workbook's values into it (cached values: formulas arrive as results).
     A tab the master lacks is added. Master tabs the workbook lacks are left
     alone. The supplier tab goes into the master's existing supplier tab even
     when the two spell its name differently ("Scraped" vs "Scrapped").

After this the normal sync (sync_google.py, master -> page data + published
sheet) runs unchanged.

Environment: GOOGLE_SERVICE_ACCOUNT_JSON, MASTER_SHEET_ID. The service account
needs Editor on the master.

Usage:
  python scripts/box_to_master.py --xlsx listing.xlsx
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_dashboard_data import SOURCE_SHEET_ALIASES, norm  # noqa: E402
from sync_google import check, google_session, say, stop  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
LIVE = ROOT / "data" / "suppliers.json"
MIN_SHARE = 0.8   # refuse a workbook with under 80% of the live supplier count
SOURCE_KEYS = {norm(a) for a in SOURCE_SHEET_ALIASES}


def value(v):
    if v is None:
        return ""
    if isinstance(v, dt.datetime):
        return v.strftime("%Y-%m-%d %H:%M:%S") if (v.hour or v.minute or v.second) else v.strftime("%Y-%m-%d")
    if isinstance(v, (dt.date, dt.time)):
        return v.isoformat()
    return v


def read_tabs(xlsx: Path) -> dict[str, list[list]]:
    wb = openpyxl.load_workbook(xlsx, data_only=True, read_only=True)
    tabs = {}
    for ws in wb.worksheets:
        rows = [[value(c) for c in row] for row in ws.iter_rows(values_only=True)]
        while rows and all(c == "" for c in rows[-1]):     # trailing blank rows
            rows.pop()
        width = max((max((i + 1 for i, c in enumerate(r) if c != ""), default=0) for r in rows), default=0)
        tabs[ws.title] = [r[:width] + [""] * (width - len(r[:width])) for r in rows]
    return tabs


def validate(xlsx: Path, force: bool = False) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "s.json"
        run = subprocess.run([sys.executable, str(ROOT / "scripts" / "build_dashboard_data.py"),
                              "--source", str(xlsx.resolve()), "--out", str(out), "--tableau", tmp],
                             cwd=ROOT, capture_output=True, text=True)
        if run.returncode != 0:
            print(run.stdout[-3000:], run.stderr[-3000:], sep="\n")
            stop("the Box workbook failed the build check, so the master Google Sheet was not changed.")
        now = len(json.loads(out.read_text(encoding="utf-8")).get("suppliers") or [])
    before = len(json.loads(LIVE.read_text(encoding="utf-8")).get("suppliers") or []) if LIVE.exists() else 0
    # Guard against a truncated or half saved workbook wiping the master.
    if before and now < MIN_SHARE * before and not force:
        stop(f"the Box workbook has {now} suppliers, under {MIN_SHARE:.0%} of the {before} live now. "
             "The master Google Sheet was not changed. Run the workflow with force if this drop is intended.")
    say(f"  build check passed: {now} suppliers (live now {before})")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--xlsx", required=True, help="the workbook downloaded from Box")
    ap.add_argument("--force", action="store_true", help="copy even if the supplier count dropped sharply")
    args = ap.parse_args()
    xlsx = Path(args.xlsx)
    sheet_id = os.environ.get("MASTER_SHEET_ID", "").strip() or stop("MASTER_SHEET_ID is not set.")

    say("Check")
    validate(xlsx, args.force)
    tabs = read_tabs(xlsx)

    say("\nMaster Google Sheet")
    session = google_session()
    base = f"https://sheets.googleapis.com/v4/spreadsheets/{sheet_id}"
    info = check(session.get(base, params={"fields": "properties.title,sheets.properties.title"}),
                 "Master sheet").json()
    have = [s["properties"]["title"] for s in info.get("sheets", [])]
    by_key = {norm(t): t for t in have}
    master_source = next((t for t in have if norm(t) in SOURCE_KEYS), None)

    target = {}
    for title in tabs:
        if norm(title) in by_key:
            target[title] = by_key[norm(title)]
        elif norm(title) in SOURCE_KEYS and master_source:
            target[title] = master_source
        else:
            target[title] = title
    add = [{"addSheet": {"properties": {"title": t}}} for t in dict.fromkeys(target.values()) if t not in have]
    if add:
        check(session.post(f"{base}:batchUpdate", json={"requests": add}), "Adding tabs")

    for title, rows in tabs.items():
        dest = target[title]
        rng = "'" + dest.replace("'", "''") + "'"
        check(session.post(f"{base}/values/{rng}:clear", json={}), f"Clearing {dest}")
        if rows:
            check(session.put(f"{base}/values/{rng}!A1", params={"valueInputOption": "RAW"},
                              json={"values": rows}), f"Writing {dest}")
        note = "" if dest == title else f"  (from Box tab '{title}')"
        say(f"  {dest}: {max(len(rows) - 1, 0)} rows{note}")
    say("\nDone. The master Google Sheet now matches the Box workbook.")


if __name__ == "__main__":
    main()
