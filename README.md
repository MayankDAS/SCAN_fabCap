# SCAN_fabCap

**[Live dashboard: SCAN Supply Chain Activation Network](https://mayankdas.github.io/SCAN_fabCap/)**

https://mayankdas.github.io/SCAN_fabCap/

This is the main published dashboard for the project. It hosts the capability statement widget used in the SCAN dashboard and opens in any browser.

# Workflow Runs

##workflow - clarity, goatcounter
  Autoruns twice a day 6:00am EST, 2pm EST. Hits 2 API calls per run. Max day limit 10(clarity)

##metric.html - encrypted by secret

Metrics dashboard: https://mayankdas.github.io/SCAN_fabCap/metrics.html

# Supplier data

`index.html` holds no supplier records. It fetches `data/suppliers.json` at
load, which `scripts/build_dashboard_data.py` generates from the master Excel
workbook in the same run that writes the Tableau workbooks in `tableau/`. That
is what keeps this page and the Tableau viz on one source.

The master workbook is deliberately **not** in this repo. It carries columns
that are withheld from publication (contact emails, revenue bands,
certification status, match scores) and this repo is public. `.gitignore`
blocks it.

## To update the data

1. Edit the master workbook. It is the only file edited by hand.
2. `python scripts/build_dashboard_data.py --source <master>.xlsx --out data/suppliers.json --tableau tableau`
3. Read `build_report.txt`, commit `data/suppliers.json` and the `tableau/` files.
4. Refresh and republish the Tableau Public workbook in the same sitting.
   Tableau Public extracts on publish and does not refresh an Excel source on
   its own, so skipping this is how the two dashboards drift apart.

`data_version` is stamped into `data/suppliers.json`, into the `Data Version`
column of both Tableau workbooks, and into the page footer. Matching footers
mean matching data.

## Capability mapping

The cutaway lights fab zones from 18 fixed capability keys. The workbook
describes suppliers in free text, so `scripts/make_capability_map.py` proposes
a phrase to key mapping and writes `data/capability_map.xlsx` for review. Put
corrections in its `Approved Key` column, which overrides the suggestion, then
paste the sheet into the master workbook as a tab named `Capability_Map`.

Rerun with `--existing data/capability_map.xlsx` to keep approvals when new
phrases appear. Suppliers with no key still appear in search and lists; they
just do not light a zone.

# Export: PDF, email and share

When a company, industry sector, capability or fab zone is selected, the details panel shows **Download PDF** and **Email** buttons (plus **Share** on devices that can share files, such as most phones).

* **Download PDF** saves the list on screen: same companies, same sort order, same "only suppliers with a capability statement" filter. Lists get a summary table and then one detail block per company; a single company gets its profile. Only the public fields the page already shows are printed; contact email stays withheld.
* **Email** saves the PDF and opens a draft in the visitor's mail app with the list, a link back to this exact view and a reminder to attach the saved PDF. A static page cannot send email itself and a mailto link cannot carry an attachment, so attaching is the visitor's step.
* **Share** hands the PDF to the device's share menu (Mail, Messages, Teams and so on).
* Every PDF and email links back with a deep link: `?company=<id>`, `?sector=<name>`, `?capability=<key>` or `?zone=<key>`.
* The PDF libraries (jsPDF 4.2.1 and jsPDF AutoTable 5.0.9, MIT licensed) live in `assets/vendor/` and load only on the first export.
* Clarity events: `pdf_download`, `email_share`, `share_sheet`, with tag `export_kind`.
* Tests: `tests/export/export.test.mjs` (37 checks, headless Chrome plus pypdf).

# Tier tiles: list companies by tier

Clicking a tier tile in the Tableau dashboard (the KPI sheets: Tier 1, Tier 2, Tier 3, Support) lists that tier's suppliers in the details panel, with the usual sort, statement filter and PDF or email export.

* Names in the tier list open the company and highlight it on the map; the tier tile stays selected and a **Back to Tier N suppliers** button returns to the list.
* Clicking the same tile again resets the details panel. Picking another tile replaces the list and clears the previous tile.
* The tile is found by its `Tier Classification` field on any sheet that has no company field, so no Tableau change is needed. Tile labels match the page tier names (`Tier 1`, `Tier 2`, `Tier 3`, `Support Organization`).
* The **Fab** tile lists the fabs themselves (Tier Classification `Fab`, published as tier 5). A tile label the supplier list has no tier for shows a short note instead of a list. Unclassified suppliers have no tile.
* Deep link: `?tier=2` or `?tier=Support%20Organization` opens the list and highlights its tile.
* **Sector AND tier:** when an industry sector is selected (in the dashboard, or via `?sector=`), a tier tile filters within it: only that sector's suppliers in that tier are listed. Picking a sector while a tier tile is selected works the same way. Deselecting the tier goes back to the whole sector; deselecting the sector goes back to the whole tier. With no sector selected, a tier tile lists the whole tier. Buttons in the panel drop either filter. Deep link: `?sector=Semiconductor&tier=2`. The company map follows: a selected tier filters the map (on `Tier Classification`) on top of Tableau's own sector filter, and the filter is removed when the tier is cleared, on Reset, or when a company outside the tier is picked.
* Clarity events: `tableau_tier_click` (tag `tableau_tier`), `tableau_tier_clear`.
* Tests: `tests/tableau_link/tier.test.mjs` (55 checks, including sector AND tier and the map filter).

# One step data update (Box or Google Sheet)

Edit the **master Tech Hub listing** only. It can live in **Box** (edited in Excel Online) or in the **master Google Sheet**. The workflow uses Box whenever a `BOX_*` secret is set, otherwise the Google Sheet.

* **Box:** checked every 15 minutes. Each run downloads the workbook and hashes it; if that exact workbook was already handled, the run stops in about 20 seconds. A new workbook is checked with the normal build (and refused if it has under 80% of the live supplier count), then copied tab by tab into the **master Google Sheet** (`scripts/box_to_master.py`: values only, same tab names, master tabs the workbook lacks are left alone). The normal sync below then runs from the master. So a save in Excel Online reaches the master, the dashboard and the published sheet within about 15 to 20 minutes (GitHub can delay scheduled runs at busy times). In Box mode, edits made directly in the master Google Sheet are overwritten by the next Box change.
* **Google Sheet:** checked nightly at about 2 AM Eastern.
* Either way, **Actions > Update data from the master listing > Run workflow** runs it at once.

The workflow (`.github/workflows/sync-data.yml`, scripts `scripts/box_fetch.py` and `scripts/sync_google.py`):
1. downloads the master Google Sheet through the Google service account (in Box mode, after the Box copy above),
2. runs `build_dashboard_data.py` (cleaning, privacy filter, capability mapping); if the build finds an error, nothing is published and GitHub emails the failure,
3. commits `data/suppliers.json` and `tableau/*.xlsx` to main, so the HTML dashboard updates within minutes,
4. rewrites the **published Google Sheet** (tabs `Suppliers` and `Capabilities`, public fields only). Tableau Public refreshes from it once a day, or at once with **Request update** on the viz page.

If nothing changed for any supplier, the run stops without committing or publishing. The master may hold a `Capability_Map` tab; if not, `data/capability_map.xlsx` from the repo is used.

Secrets (Settings > Secrets and variables > Actions):

* Always: `GOOGLE_SERVICE_ACCOUNT_JSON`, `MASTER_SHEET_ID`, `PUBLISHED_SHEET_ID`. In Box mode the service account needs **Editor** on the master (Viewer is enough otherwise).
* Box master, option A (Box app, file stays private): `BOX_CLIENT_ID`, `BOX_CLIENT_SECRET`, `BOX_SUBJECT_ID` (enterprise id), `BOX_FILE_ID` (the number in `https://<x>.box.com/file/<id>`), optional `BOX_SUBJECT_TYPE` (`enterprise` by default, or `user`). Create a Custom App with **Client Credentials Grant** in the Box Developer Console, have the Box admin authorize it, then share the workbook with the app's `AutomationUser_...@boxdevedition.com` address as Viewer.
* Box master, option B (no Box app): `BOX_SHARED_LINK`, a shared link with access **People with the link**. Anyone who holds the link can download the whole master, withheld columns included, so prefer option A.

The workbook is never committed (it is in `.gitignore`) and no cell data is printed in the public Actions log.

Tableau must connect to the **published** sheet, never the master: anyone viewing a Tableau Public dashboard can download its data.

### Phone layout of the Tableau panel

On phones (viewport 500 px and narrower) Tableau Public's own phone layout stacks every tier tile into a block about 1,800 px tall. For phones only, the page asks Tableau for the compact dashboard layout, draws it at 560 by 470 px and scales it down to the panel width (CSS variable `--ps`, set in `fitPhone()`), so the whole dashboard is about 280 px tall. Tier tiles, bars and map stay clickable and linked to the search panel. Wider screens are unchanged. The constants are `LINK.phoneW` and the `560/470` ratio in the CSS.

# Company scorecard, testimonials and fab distance

Selecting a single company shows a **Scorecard** of up to 5 stars:

* **Location, up to 4:** 4 inside the Buffalo, Rochester or Syracuse metro (within 25 miles of the city center); 2.5 elsewhere in Western New York (inside the NY SMART I-Corridor, or in NY west of 77.0 W); anywhere else `1 + 1.5 × (1 − miles ÷ 200)` to the nearer of Micron (Clay, NY) and GlobalFoundries Fab 8 (Malta, NY), never below 1.
* **Capability statement on file:** 0.5.
* **Capability keywords, up to 1:** `distinct primary and secondary capabilities ÷ 6`, full marks at 6 or more.
* The parts can add to 5.5, so the total is capped at 5 and rounded to the nearest half star. Every company gets at least 1 star, every Western New York company at least 2.5 and every metro company at least 4. Fabs (tier 5) are the reference points and are not scored.
* The formula is shown on the page under **How the score works**, and the score is printed in PDF exports. Constants (`METRO_MI`, `WNY_LON`, `KW_FULL`, `SCORE_RANGE`) sit beside `scoreOf` in `index.html`.

Sector and tier lists show each company's stars beside its distance, and **Sort** has a **Star rating** option (highest first, ties nearest first).

**Distance from** (beside Sort and on the company card) switches every distance and the distance sort between Micron and GlobalFoundries, or hides distances. The choice is remembered in the browser (`localStorage` key `scan-dist`). Clarity events: `distance_ref_micron`, `distance_ref_gf`, `distance_ref_off`.

**Testimonials** come from `data/testimonials.json`, keyed by supplier `id` from `data/suppliers.json`. Each entry is `{quote, author, role, org, date, source_url}`; only `quote` is required. The file ships empty, so every company shows an empty state. Add testimonials only with the giver's permission: this repo is public.

**Testimonial strip:** a full width "What companies say" row sits below the search and Tableau panels. It shuffles every testimonial in `data/testimonials.json` into cards with a large opening quote mark and scrolls them slowly to the left (pauses on hover, on focus or with its Pause button; no motion when the visitor prefers reduced motion). Each card's company name opens that company. With no testimonials on file it shows an invitation line instead. `?demo=testimonials` previews the motion with cards labelled Sample.
