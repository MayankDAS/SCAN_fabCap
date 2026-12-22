#!/usr/bin/env python3
"""
Daily intake: new Google Form responses -> rows for the Master Tech Hub listing.

Each run
  1. reads the form response sheet (FORM_SHEET_ID) with the service account,
  2. keeps only responses whose Timestamp is later than the saved watermark
     (data/form_intake_state.json),
  3. maps each response into the 23 columns of the master listing, copying
     what the form gives and deriving four columns:
        Latitude, Longitude      geocoded from the form address
        Industry_Sector          nearest neighbour vote over the current master
        Tier Classification      nearest neighbour vote, plus override rules
     (Google My Maps Location URL is then a formula of Latitude and Longitude),
  4. emails the table (HTML body, plus .xlsx and .csv with exactly the 23
     columns, ready to paste) to MAIL_TO,
  5. moves the watermark forward only after the email was sent.

No new responses means no email and no commit.

Environment (GitHub secrets):
  GOOGLE_SERVICE_ACCOUNT_JSON  service account key (already used by sync-data)
  FORM_SHEET_ID                id of the form's response Google Sheet
  FORM_SHEET_TAB               optional, tab name (default: first tab)
  SMTP_USER, SMTP_PASSWORD     sender account and app password
  SMTP_HOST, SMTP_PORT         optional, default smtp.gmail.com 465
  MAIL_TO                      default mdas4@buffalo.edu

Local test without Google or email:
  python scripts/form_intake.py --local-csv responses.csv --dry-run --out preview
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import html
import io
import json
import math
import os
import re
import smtplib
import sys
import time
import urllib.parse
from collections import Counter, defaultdict
from email.message import EmailMessage
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATE = ROOT / "data" / "form_intake_state.json"
REFERENCE = ROOT / "data" / "suppliers.json"
DEFAULT_TO = "mdas4@buffalo.edu"

# The 23 columns of the master listing, in the order of the published
# "Scrapped capability statements" tab, so the attachment pastes straight in.
MASTER_COLUMNS = [
    "Supplier_Name", "Address", "City", "County", "State", "ZIP Code",
    "Updated_Date", "Latitude", "Longitude", "Supplier_Type", "Industry_Sector",
    "Markets_Served", "Tier Classification", "Primary_Capability",
    "Secondary_Capabilities", "Materials_Worked", "Production_Specialization",
    "Website", "Contact_Name", "Contact_Email", "Contact_Phone",
    "Capability statement URL", "Google My Maps Location URL",
]
DERIVED = ["Latitude", "Longitude", "Industry_Sector", "Tier Classification"]

# Form headers are long questions; match each by a lower case prefix so small
# wording edits on the form ("capbilities" typo fixed, hint text added) do not
# break the run.
FORM_FIELDS = {
    "timestamp": ["timestamp"],
    "email": ["email address"],
    "person": ["name and title"],
    "company": ["company name"],
    "address": ["primary nys address", "address"],
    "primary": ["primary capabilit"],
    "secondary": ["secondary cap"],
    "website": ["company website", "website"],
    "description": ["company description"],
    "county": ["county"],
    "zip": ["zip"],
    "city": ["city"],
    "state": ["state"],
    "supplier_type": ["supplier type"],
    "procurement": ["is your company interested in sharing"],
    "cap_statement": ["are you interested in developing a capability"],
    "mailing": ["would you like to be added"],
    "heard": ["how did you hear"],
    "projects": ["are you interested in engaging"],
}

# Tier overrides that beat the vote. Fact: in the master the only
# "Educational Institution" row is a Support Organization, and support
# organizations are by definition not in the material flow to a fab.
SUPPORT_TYPES = ("educational", "university", "college", "non-profit", "nonprofit",
                 "government", "association", "economic development", "workforce")
STATE_NAMES = {"new york": "NY", "ny": "NY", "n.y.": "NY", "pennsylvania": "PA", "ohio": "OH",
               "new jersey": "NJ", "massachusetts": "MA", "connecticut": "CT", "vermont": "VT"}
NY_BOX = (40.4, 45.1, -79.8, -71.8)   # lat min, lat max, lon min, lon max
UA = "SCAN-form-intake/1.0 (github.com/MayankDAS/SCAN_fabCap)"


def say(msg: str) -> None:
    print(msg, flush=True)


def stop(msg: str) -> None:
    print(f"\nERROR  {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def clean(v) -> str:
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return ""
    return re.sub(r"\s+", " ", str(v)).strip()


# ---------- reading the form ----------
SHEETS_EPOCH = dt.datetime(1899, 12, 30)


def serial_to_dt(v) -> dt.datetime | None:
    """Sheets date serial (days since 1899-12-30) or a text date -> datetime."""
    if v in (None, ""):
        return None
    if isinstance(v, (int, float)):
        return SHEETS_EPOCH + dt.timedelta(days=float(v))
    s = str(v).strip()
    for fmt in ("%m/%d/%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%m/%d/%Y %H:%M", "%Y-%m-%dT%H:%M:%S", "%m/%d/%Y"):
        try:
            return dt.datetime.strptime(s, fmt)
        except ValueError:
            pass
    return None


def read_form_google(sheet_id: str, tab: str | None) -> list[list]:
    sys.path.insert(0, str(ROOT / "scripts"))
    from sync_google import google_session, check  # same service account and error text
    session = google_session()
    base = f"https://sheets.googleapis.com/v4/spreadsheets/{sheet_id}"
    if not tab:
        info = check(session.get(base, params={"fields": "sheets.properties.title"}), "Form response sheet").json()
        tab = info["sheets"][0]["properties"]["title"]
    say(f"  form sheet tab: {tab}")
    resp = check(session.get(f"{base}/values/'{tab}'", params={
        "valueRenderOption": "UNFORMATTED_VALUE", "dateTimeRenderOption": "SERIAL_NUMBER"}), "Reading responses")
    return resp.json().get("values", [])


def read_form_csv(path: str) -> list[list]:
    with open(path, newline="", encoding="utf-8-sig") as fh:
        return [row for row in csv.reader(fh)]


def resolve_headers(header: list) -> dict[str, int]:
    low = [clean(h).lower() for h in header]
    out: dict[str, int] = {}
    for key, prefixes in FORM_FIELDS.items():
        for p in prefixes:
            hit = next((i for i, h in enumerate(low) if h.startswith(p) and i not in out.values()), None)
            if hit is not None:
                out[key] = hit
                break
    for need in ("timestamp", "company"):
        if need not in out:
            stop(f"the form sheet has no '{FORM_FIELDS[need][0]}' column. Headers seen: {header}")
    return out


def responses(values: list[list]) -> list[dict]:
    if not values:
        return []
    idx = resolve_headers(values[0])
    rows = []
    for raw in values[1:]:
        raw = list(raw) + [""] * (len(values[0]) - len(raw))
        r = {k: raw[i] for k, i in idx.items()}
        r["_ts"] = serial_to_dt(r.get("timestamp"))
        if r["_ts"] and clean(r.get("company")):
            rows.append(r)
    return rows


# ---------- direct copies ----------
def split_list(v) -> list[str]:
    """Checkbox answers arrive comma separated; master uses '; '."""
    parts = re.split(r"\s*[;\n]\s*|\s*,\s*(?=[A-Z])", clean(v)) if clean(v) else []
    return [p.strip(" ,") for p in parts if p.strip(" ,")]


def person_name(v: str) -> str:
    """'Jane Doe, VP Sales' or 'Jane Doe - VP Sales' -> 'Jane Doe'."""
    s = clean(v)
    return re.split(r"\s*(?:,|\s-\s|\s–\s|\(|/)\s*", s, maxsplit=1)[0].strip() if s else ""


def website(v: str) -> str:
    s = clean(v)
    if s and not re.match(r"^https?://", s, re.I):
        s = "https://" + s.lstrip("/")
    return s.rstrip("/")


def zip5(v) -> str:
    m = re.search(r"\b(\d{5})(?:-\d{4})?\b", clean(v).split(".")[0].zfill(5))
    return m.group(1) if m else ""


def state2(v: str, address: str) -> str:
    s = clean(v).lower()
    if s in STATE_NAMES:
        return STATE_NAMES[s]
    if re.fullmatch(r"[a-z]{2}", s):
        return s.upper()
    m = re.search(r",\s*([A-Z]{2})\s+\d{5}", address or "")
    return m.group(1) if m else (clean(v) or "NY")


def county_name(v: str) -> str:
    s = clean(v)
    return re.sub(r"\s+county$", "", s, flags=re.I).title() if s else ""


# ---------- rule 1 and 2: Latitude and Longitude ----------
def geocode(street: str, city: str, state: str, zip_code: str, http) -> tuple[float | None, float | None, str]:
    """US Census geocoder first (authoritative TIGER street ranges, no key),
    OpenStreetMap Nominatim second, ZIP only Nominatim last. Returns lat, lon, source."""
    one_line = ", ".join(x for x in (street, city, f"{state} {zip_code}".strip()) if x)
    tries = [
        ("census", "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress",
         {"address": one_line, "benchmark": "Public_AR_Current", "format": "json"}),
        ("osm", "https://nominatim.openstreetmap.org/search",
         {"q": one_line, "format": "json", "limit": 1, "countrycodes": "us"}),
        ("osm zip", "https://nominatim.openstreetmap.org/search",
         {"postalcode": zip_code, "country": "us", "format": "json", "limit": 1}),
    ]
    for source, url, params in tries:
        if source == "osm zip" and not zip_code:
            continue
        try:
            r = http(url, params)
        except Exception as e:  # network or JSON problem; try the next service
            say(f"    geocode {source} failed: {e}")
            continue
        if source == "census":
            hits = r.get("result", {}).get("addressMatches", [])
            if hits:
                c = hits[0]["coordinates"]
                return round(c["y"], 7), round(c["x"], 7), source
        elif r:
            if source.startswith("osm"):
                time.sleep(1.0)  # Nominatim usage policy: at most 1 request per second
            return round(float(r[0]["lat"]), 7), round(float(r[0]["lon"]), 7), source
    return None, None, "not found"


def real_http(url: str, params: dict):
    import requests
    resp = requests.get(url, params=params, headers={"User-Agent": UA}, timeout=20)
    resp.raise_for_status()
    return resp.json()


# ---------- rule 3 and 4: Industry_Sector and Tier Classification ----------
STOP = set("""a an and the of for to in on with by from at or as is are be our we your
inc llc corp co company services service provider providers solutions systems products
including include such other various custom""".split())


def tokens(text: str) -> list[str]:
    words = re.findall(r"[a-z][a-z0-9+]+", text.lower())
    out = []
    for w in words:
        if w in STOP or len(w) < 3:
            continue
        for suf in ("ing", "ers", "er", "ed", "es", "s"):   # crude stemmer: machining -> machin
            if w.endswith(suf) and len(w) - len(suf) >= 4:
                w = w[: -len(suf)]
                break
        out.append(w)
    return out


class Neighbours:
    """TF-IDF cosine k nearest neighbours over the current master rows.

    Each master supplier is a vector of its primary capability (weight 2),
    secondary capabilities (weight 1) and supplier type (weight 0.5). A new
    form response is vectorised the same way; the k most similar suppliers
    vote for sector and tier with weight = cosine similarity."""

    def __init__(self, suppliers: list[dict], k: int = 5):
        self.k = k
        self.rows = [s for s in suppliers if clean(s.get("primary_capability")) or clean(s.get("secondary_capability"))]
        docs = [self._bag(s.get("primary_capability"), s.get("secondary_capability"), s.get("supplier_type"))
                for s in self.rows]
        df = Counter(t for d in docs for t in d)
        n = len(docs)
        self.idf = {t: math.log((1 + n) / (1 + c)) + 1 for t, c in df.items()}
        self.vecs = [self._vec(d) for d in docs]

    @staticmethod
    def _bag(primary, secondary, stype) -> Counter:
        bag: Counter = Counter()
        for text, w in ((primary, 2.0), (secondary, 1.0), (stype, 0.5)):
            for t in tokens(clean(text)):
                bag[t] += w
        return bag

    def _vec(self, bag: Counter) -> dict[str, float]:
        v = {t: c * self.idf.get(t, 0.0) for t, c in bag.items() if t in self.idf}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
        return {t: x / norm for t, x in v.items()}

    def nearest(self, primary, secondary, stype, skip: int | None = None) -> list[tuple[float, dict]]:
        q = self._vec(self._bag(primary, secondary, stype))
        sims = []
        for i, v in enumerate(self.vecs):
            if i == skip:
                continue
            s = sum(x * v.get(t, 0.0) for t, x in q.items())
            if s > 0:
                sims.append((s, self.rows[i]))
        sims.sort(key=lambda p: p[0], reverse=True)
        return sims[: self.k]

    @staticmethod
    def vote(near: list[tuple[float, dict]], field: str) -> tuple[str, float]:
        score: dict[str, float] = defaultdict(float)
        for s, row in near:
            label = clean(row.get(field))
            if label and label.lower() not in ("none", "unclassified"):
                score[label] += s
        if not score:
            return "", 0.0
        best = max(score, key=score.get)
        return best, score[best] / sum(score.values())


def classify(nb: Neighbours, primary: str, secondary: str, stype: str, skip=None) -> dict:
    near = nb.nearest(primary, secondary, stype, skip=skip)
    sector, s_share = nb.vote(near, "industry_sector")
    tier, t_share = nb.vote(near, "tier_label")
    top = near[0][0] if near else 0.0
    rule = "vote"
    if any(w in stype.lower() for w in SUPPORT_TYPES):
        tier, t_share, rule = "Support Organization", 1.0, "override: supplier type"
    return {
        "sector": sector, "sector_share": s_share, "tier": tier, "tier_share": t_share,
        "top_sim": top, "tier_rule": rule,
        "neighbours": [(round(s, 2), r.get("supplier_name"), r.get("tier_label"), r.get("industry_sector"))
                       for s, r in near],
        # Low confidence: weak text match or a split vote. Highlighted for review.
        "review": top < 0.20 or t_share < 0.60 or s_share < 0.50,
    }


def norm_name(s: str) -> str:
    s = re.sub(r"[^a-z0-9 ]", " ", clean(s).lower())
    s = re.sub(r"\b(inc|llc|ltd|corp|corporation|co|company|the)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


# ---------- one response -> one master row ----------
def to_master_row(r: dict, nb: Neighbours, known: dict[str, str], http) -> tuple[dict, dict]:
    street = clean(r.get("address"))
    city = clean(r.get("city")).title() if clean(r.get("city")).isupper() else clean(r.get("city"))
    state = state2(r.get("state"), street)
    zip_code = zip5(r.get("zip"))
    stype = "; ".join(split_list(r.get("supplier_type")))
    primary = "; ".join(split_list(r.get("primary")))
    secondary = "; ".join(split_list(r.get("secondary")))

    lat, lon, geo_src = geocode(street, city, state, zip_code, http)
    c = classify(nb, primary, secondary, stype)
    row = {
        "Supplier_Name": clean(r.get("company")),
        "Address": street,
        "City": city,
        "County": county_name(r.get("county")),
        "State": state,
        "ZIP Code": zip_code,
        "Updated_Date": r["_ts"].date().isoformat(),
        "Latitude": lat if lat is not None else "",
        "Longitude": lon if lon is not None else "",
        "Supplier_Type": stype,
        "Industry_Sector": c["sector"],
        "Markets_Served": "",
        "Tier Classification": c["tier"],
        "Primary_Capability": primary,
        "Secondary_Capabilities": secondary,
        "Materials_Worked": "",
        "Production_Specialization": "",
        "Website": website(r.get("website")),
        "Contact_Name": person_name(r.get("person")),
        "Contact_Email": clean(r.get("email")),
        "Contact_Phone": "",
        "Capability statement URL": "",
        "Google My Maps Location URL": f"https://www.google.com/maps?q={lat},{lon}" if lat is not None else "",
    }
    flags = []
    if lat is None:
        flags.append("address not geocoded")
    elif state == "NY" and not (NY_BOX[0] <= lat <= NY_BOX[1] and NY_BOX[2] <= lon <= NY_BOX[3]):
        flags.append("geocode falls outside New York, check address")
    if c["review"]:
        flags.append("sector or tier is a weak match, check")
    if norm_name(row["Supplier_Name"]) in known:
        flags.append(f"already in master as '{known[norm_name(row['Supplier_Name'])]}', update that row instead")
    notes = {"geocode": geo_src, **c, "flags": flags,
             "description": clean(r.get("description")), "heard": clean(r.get("heard")),
             "cap_statement": clean(r.get("cap_statement")), "procurement": clean(r.get("procurement")),
             "mailing": clean(r.get("mailing")), "projects": clean(r.get("projects")),
             "person": clean(r.get("person"))}
    return row, notes


# ---------- output ----------
def write_files(rows: list[dict], out: Path, stamp: str) -> tuple[Path, Path]:
    import openpyxl
    from openpyxl.styles import PatternFill, Font
    out.mkdir(parents=True, exist_ok=True)
    csv_path = out / f"new_form_entries_{stamp}.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=MASTER_COLUMNS)
        w.writeheader()
        w.writerows(rows)
    xlsx_path = out / f"new_form_entries_{stamp}.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "New entries"
    ws.append(MASTER_COLUMNS)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    derived_fill = PatternFill("solid", fgColor="DDEBF7")
    for r in rows:
        ws.append([r[c] for c in MASTER_COLUMNS])
        for c in DERIVED + ["Google My Maps Location URL"]:
            ws.cell(row=ws.max_row, column=MASTER_COLUMNS.index(c) + 1).fill = derived_fill
    wb.save(xlsx_path)
    return csv_path, xlsx_path


def email_html(rows: list[dict], notes: list[dict], since: str) -> str:
    e = html.escape
    th = "".join(f"<th style='border:1px solid #999;padding:4px;background:{'#DDEBF7' if c in DERIVED else '#eee'}'>{e(c)}</th>"
                 for c in MASTER_COLUMNS)
    body = []
    for r, n in zip(rows, notes):
        tds = []
        for c in MASTER_COLUMNS:
            warn = c in ("Industry_Sector", "Tier Classification") and n["review"] or \
                c in ("Latitude", "Longitude") and r["Latitude"] == ""
            bg = "#FFF2CC" if warn else ("#DDEBF7" if c in DERIVED else "#fff")
            tds.append(f"<td style='border:1px solid #999;padding:4px;background:{bg}'>{e(str(r[c]))}</td>")
        body.append("<tr>" + "".join(tds) + "</tr>")
    detail = []
    for r, n in zip(rows, notes):
        nn = "".join(f"<li>{e(str(name))}: {e(str(t))}, {e(str(s))} (similarity {sim})</li>"
                     for sim, name, t, s in n["neighbours"])
        flags = "".join(f"<li><b>{e(f)}</b></li>" for f in n["flags"]) or "<li>none</li>"
        detail.append(f"""
<h3>{e(r['Supplier_Name'])}</h3>
<p><b>Tier</b> {e(r['Tier Classification'] or 'none')} ({e(n['tier_rule'])}, vote share {n['tier_share']:.0%}).
<b>Sector</b> {e(r['Industry_Sector'] or 'none')} (vote share {n['sector_share']:.0%}).
<b>Location</b> {e(n['geocode'])}.</p>
<p>Checks:</p><ul>{flags}</ul>
<p>Nearest master suppliers:</p><ul>{nn or '<li>none</li>'}</ul>
<p>Form extras (not in the 23 columns): person {e(n['person'])}; description: {e(n['description'] or 'none')};
capability statement help: {e(n['cap_statement'] or 'blank')}; procurement sharing: {e(n['procurement'] or 'blank')};
mailing list: {e(n['mailing'] or 'blank')}; component projects: {e(n['projects'] or 'blank')}; heard via: {e(n['heard'] or 'blank')}.</p>""")
    return f"""<html><body style="font-family:Arial,sans-serif;font-size:13px">
<p>{len(rows)} new SCAN intake form response(s) since {e(since)}, mapped to the 23 master listing columns.
The attached .xlsx and .csv hold the same rows with exactly these columns in master order, ready to paste.</p>
<p>Blue cells are derived by rule (Latitude, Longitude, Industry_Sector, Tier Classification, Maps URL).
Yellow cells are weak matches to check. Blank columns are not asked on the form.
This email holds contact emails, so do not forward it outside the SCAN team.</p>
<div style="overflow-x:auto"><table style="border-collapse:collapse">
<tr>{th}</tr>{''.join(body)}</table></div>
<h2>Why each derived value</h2>{''.join(detail)}
<p style="color:#666">Sent by scripts/form_intake.py (GitHub Action form-intake.yml).</p>
</body></html>"""


def send_email(subject: str, html_body: str, files: list[Path], to: str) -> None:
    user = os.environ.get("SMTP_USER", "").strip() or stop("SMTP_USER is not set.")
    pwd = os.environ.get("SMTP_PASSWORD", "").strip() or stop("SMTP_PASSWORD is not set.")
    host = os.environ.get("SMTP_HOST", "").strip() or "smtp.gmail.com"
    port = int(os.environ.get("SMTP_PORT", "").strip() or 465)
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, user, to
    msg.set_content("This email has an HTML table. Open it in a mail client that shows HTML, or use the attachments.")
    msg.add_alternative(html_body, subtype="html")
    for f in files:
        sub = "csv" if f.suffix == ".csv" else "vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        msg.add_attachment(f.read_bytes(), maintype="text" if f.suffix == ".csv" else "application",
                           subtype=sub, filename=f.name)
    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=60) as s:
            s.login(user, pwd)
            s.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=60) as s:
            s.starttls()
            s.login(user, pwd)
            s.send_message(msg)
    say(f"  emailed {to}")


# ---------- state ----------
def load_state() -> dict:
    try:
        return json.loads(STATE.read_text())
    except (OSError, ValueError):
        return {}


def save_state(last_ts: dt.datetime, count: int) -> None:
    prev = load_state()
    STATE.write_text(json.dumps({
        "last_timestamp": last_ts.isoformat(timespec="seconds"),
        "last_run_utc": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "last_batch": count,
        "total_sent": prev.get("total_sent", 0) + count,
    }, indent=2) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--local-csv", help="read responses from a CSV export instead of Google")
    ap.add_argument("--since", help="ignore the saved watermark; send responses after this date (YYYY-MM-DD)")
    ap.add_argument("--init", action="store_true", help="only set the watermark to the newest response, send nothing")
    ap.add_argument("--dry-run", action="store_true", help="write files, do not email, do not move the watermark")
    ap.add_argument("--out", default="form_intake_out", help="folder for the .xlsx, .csv and .html")
    ap.add_argument("--no-geocode", action="store_true", help="skip geocoding (offline tests)")
    args = ap.parse_args()

    say("Form responses")
    if args.local_csv:
        values = read_form_csv(args.local_csv)
    else:
        sheet_id = os.environ.get("FORM_SHEET_ID", "").strip() or stop("FORM_SHEET_ID is not set.")
        values = read_form_google(sheet_id, os.environ.get("FORM_SHEET_TAB", "").strip() or None)
    rows = responses(values)
    say(f"  {len(rows)} responses in the sheet")

    state = load_state()
    if args.since:
        since = dt.datetime.fromisoformat(args.since)
    elif state.get("last_timestamp"):
        since = dt.datetime.fromisoformat(state["last_timestamp"])
    else:
        since = dt.datetime(2000, 1, 1)   # first run: every response so far is new
    new = sorted((r for r in rows if r["_ts"] > since), key=lambda r: r["_ts"])
    say(f"  watermark {since.isoformat(timespec='seconds')}: {len(new)} new")

    if args.init:
        if rows:
            save_state(max(r["_ts"] for r in rows), 0)
            say("  watermark set to the newest response; nothing sent")
        return
    if not new:
        say("No new responses. Nothing to send.")
        Path(os.environ.get("GITHUB_OUTPUT", os.devnull)).open("a").write("sent=false\n")
        return

    ref = json.loads(REFERENCE.read_text(encoding="utf-8"))["suppliers"]
    nb = Neighbours(ref)
    known = {norm_name(s["supplier_name"]): s["supplier_name"] for s in ref}
    http = (lambda url, params: {}) if args.no_geocode else real_http

    say("\nMapping")
    master_rows, notes = [], []
    for r in new:
        row, n = to_master_row(r, nb, known, http)
        master_rows.append(row)
        notes.append(n)
        # The repo is public, so Action logs are public: no names or emails here.
        say(f"  response {len(master_rows)}: geocode {n['geocode']}, {len(n['flags'])} check(s)")

    stamp = dt.date.today().isoformat()
    out = Path(args.out)
    csv_path, xlsx_path = write_files(master_rows, out, stamp)
    body = email_html(master_rows, notes, since.strftime("%d %b %Y %H:%M"))
    (out / f"new_form_entries_{stamp}.html").write_text(body, encoding="utf-8")
    say(f"  wrote {xlsx_path}, {csv_path}")

    if args.dry_run:
        say("\nDry run: no email, watermark not moved.")
        return
    to = os.environ.get("MAIL_TO", "").strip() or DEFAULT_TO
    send_email(f"SCAN intake: {len(new)} new form entr{'y' if len(new) == 1 else 'ies'} for the master listing ({stamp})",
               body, [xlsx_path, csv_path], to)
    save_state(new[-1]["_ts"], len(new))
    Path(os.environ.get("GITHUB_OUTPUT", os.devnull)).open("a").write("sent=true\n")
    say("Done. Watermark moved to " + new[-1]["_ts"].isoformat(timespec="seconds"))


if __name__ == "__main__":
    main()
