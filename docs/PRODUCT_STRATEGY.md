# Landsight — Product strategy and Claude handoff
2026-12-06 — Product strategy. The consumer experience leads with search and a plain-language report. Revised the same day after a review against the code (`CLAUDE.md`, `site/assets/app.js`, `worker/src/index.js`) and the daily data-source check (`scripts/health.js`).

## Vision
Land Intelligence Platform: **See the land before you sign.** Understand the past, explore the present, plan the future. One analytical engine, two experiences: Home for buyers and Pro for architects, planners, developers and agents.

## Consumer first

Landsight Home is the public entry point. Its first job is to help a person find a place and understand what to check before buying or planning. Prioritise search, plain-language risk summaries, the coverage of available data and evidence people can explore at their own pace. The home page uses real location imagery to demonstrate the product. The report leads with findings and coverage, with technical details available on demand. See [UX strategy](UX_STRATEGY.md) for the visual system and status rules.

Landsight Pro follows once professional workflows have been validated. It builds on the same data and analysis engine, with exports and specialist tools in a separate experience.

## Current state (from the code, December 2026)
The first draft was based on the README, which is out of date. Most of the original P0/P1 list is already shipped.

**Report engine.** Reports are computed in the user's browser: Sentinel-2 COGs over HTTP range requests (~40 MB, ~11 s of engine work), stored in IndexedDB. The Cloudflare Worker is a thin proxy with an edge cache. The report grid is 4 × 4 km at 10 m. The terrain is GUGiK LiDAR (NMT), with Copernicus GLO-30 only as a fallback.

**Checklist and panels already in production:**
- **Hazards:** official ISOK flood maps and the 2024 flood, SOPO landslides (PIG-PIB), noise (GIOŚ official maps, otherwise an estimate from OSM), air quality (CAMS), summer surface temperature (Landsat) and climate (ERA5-Land).
- **Planning and law:** zoning plan (KIMPZP), plot boundary (ULDK), building permits within 500 m (GUNB register).
- **Surroundings:** utilities from county GESUT (KIUT), power lines, nature protection, services and stops (OSM), sunlight from buildings and trees (NMPT), mountain view.
- **History:** aerial photo archive with a year slider and before/after, Sentinel-2 history, NDVI, land cover, change detection.
- **Tools:** comparing up to 3 addresses, PDF, shared links (the AI assistant was removed in December 2026: the report is a plain set of data, layers and the checklist).
- **3D:** LiDAR terrain in three.js on the report map; a 1 m close-up of the plot (512 × 512 m); flyover; 3D image in the PDF.

**Really missing:**
- legal road access (physical access and general plans shipped in Dec 2026);
- transaction prices;
- privacy;
- personal weights;
- monitoring and alerts;
- accounts and payments;
- Pro exports.

The completeness estimates (house buyer 65%, land buyer 55%, agent 50%, architect 35%, developer 30%) understated what exists. They remain guesses until interviews are done.

## The biggest risk: unreliable public data sources
The weak point today is not the number of layers but the availability and response time of public services. From the daily check (28 sources) and tests in December 2026:
- **GUGiK NMPT** takes 15 s to over 90 s per area (central Kraków); smaller areas are not reliably faster. The Worker now waits up to 140 s and keeps the connection alive; after the first success the area is cached for 30 days.
- **GUGiK NMT, the orthophoto and ULDK** have occasional timeouts.
- **County GESUT servers** often lack CORS, return 522, and some reject traffic from outside Poland. Our tests and Cloudflare traffic run from the US, so they understate availability.
- **Public Overpass servers** are overloaded. The static OSM index (built weekly) is the primary source.
- **Municipal zoning services (KIMPZP)** often don't respond.
- **Planetary Computer tokens:** one address returned errors for two days; there is now a fallback address.

**Conclusion: data reliability is step 0 of the roadmap.** Status (2026-12-06), done:
- a durable cache in R2 (KV without R2) for NMT and NMPT, plus utilities and zoning plans with a last-good-copy fallback;
- warming the 3D terrain when a report opens;
- "not checked" items in the PDF;
- a 7-day pass rate and a < 3 s cache-timing check in the daily check.

Outstanding: enabling R2 on the account. Cost estimate: free at beta scale (10 GB, 1M writes/month free; beyond that $0.015/GB-month, $4.50 per million writes, no egress fees).
1. Start the slow sources (NMPT, NMT 1 m for the close-up, KIMPZP, KIUT) as soon as the report is computed, not when a panel scrolls into view.
2. Cache them on our side. The Cloudflare edge cache is per data centre and can be evicted; consider R2 for confirmed answers.
3. Show plainly what couldn't be checked, and keep "missing data" separate from "low risk". This exists in the checklist (`na` with a retry button); extend it to the PDF.
4. Keep the daily data-source check as a contract. Mark fallback sources as warnings, primary sources as errors.

## Home — purchase decision support
Lead with plain-language risks, unknowns, benefits, evidence and what to verify before purchase. Keep detailed layers accessible. Distinguish missing data from low risk.

| Priority | Capability | Status |
|---|---|---|
| P0 | Road access: physical (OSM roads touching the plot), legal only as "to verify" (land and mortgage register, EGiB) | done (step 1): "Dojazd" checklist item and panel |
| P0 | General plan (plan ogólny) and zoning-decision context: whether the plot lies in an infill area | done (step 1): GUGiK national general-plan services, adopted and draft |
| P0 | Data reliability (section above) | partly done |
| P1 | Transaction prices from the RCN register (free since 13.02.2026, WMS/WFS service `mapy.geoportal.gov.pl/wss/service/rcn`) | missing; licence and API to verify |
| P1 | Privacy: distance to neighbouring buildings and roads, screening by trees (NMPT + OSM) | done (Dec 2026): "Privacy" panel and checklist item from NMPT − NMT 1 m and orthophoto greenness (buildings vs trees), nearest neighbour from the ULDK boundary, buildings within 100 m, tall greenery in the 15 m strip; a proxy, never `bad`; also in Fit ("quiet and privacy"). Roads are in the access and noise items |
| P1 | 1 m slopes and height differences across the plot itself, in the report (not only in 3D) | done (step 1): slope map and checklist item |
| P1 | Personal weights (Land Match Score) | done (Dec 2026): the Fit indicator with six weighted criteria |
| done | Zoning plan, utilities (GESUT), landslides (SOPO), LiDAR NMT, permits, noise, sunlight, comparisons, services and stops | in production |

Verify coverage, licensing, endpoints, freshness and legal interpretation for each new source.

**General plans.** Under the 2023 reform, after the deadline (31.08.2026, after several extensions), zoning decisions (WZ) may only be issued in "infill areas" once a municipality's general plan is in force. Many municipalities had none on the deadline. Before building the feature, confirm the current legal state and a machine-readable source: spatial-planning acts (APP) in GML, the town-planning register.

### Personalised Land Match Score
Adjustable weights for privacy, quiet, views, infrastructure, building potential and services. Weighted mean of reliable available criteria; display coverage and uncertainty. Never silently score missing data as zero. Keep safety and legal constraints separate; attractive views cannot offset flood warnings or building prohibitions (today `applyGov` already caps the flood score using ISOK). Example persona: secluded mountain plot away from neighbours, roads and future development.

## Pro — preliminary architectural site analysis
Professional outputs must expose source, acquisition date, resolution, CRS, vertical datum, accuracy, methodology, missing data and limitations. Not a substitute for certified surveys/maps for design purposes, geotechnical investigations, planning decisions or engineering assessments.

**Cheap, because the data and 3D already exist:**
- cross-sections, elevation differences, slope and aspect from 1 m LiDAR;
- sunlight and shadows (the "Sun and shadows" layer already animates shadows from NMPT);
- terrain mesh export to GLB/OBJ (three.js exporters), GeoTIFF of the AOI, GeoJSON of the boundary and layers;
- viewshed from a chosen point (the horizon module exists for the pin).

**Harder than the first draft assumed:**
- **Buildable envelope:** zoning-plan parameters (building lines, maximum height, density limits) live in municipal resolution texts, not in data; we can only read plan zones unevenly. Realistic version: setbacks from the building regulations (§ 12) computed from the plot boundary and neighbouring buildings, plus plan parameters typed in by the architect.
- **Runoff and flow paths:** feasible on 1 m NMT within the AOI; describe it as an illustration, not a hydrological study (the same applies to the water level in 3D today).
- **Cut and fill volumes:** simple to compute for a flat platform; accuracy is limited by NMT's vertical accuracy (~0.1–0.2 m on open ground, worse under trees).
- **DXF and project management:** need accounts and server-side storage (see business model).

GUGiK data (NMT, NMPT, orthophoto) has been free to reuse since 2020; check the attribution requirements for Pro exports.

## Differentiation
OnGeo is a relevant competitor (strong on planning and legal content); its coverage needs independent verification. Do not compete solely on layer count.
1. **Land Time Machine:** the aerial photo archive with year detection and before/after already works; extend it with changes on the plot itself (new buildings, felled trees) with dates and sources. *Dec 2026:* the "Plot history" panel shows the plot cut out of every flight with its boundary (click opens the year on the map). Automatic change labels were tried and dropped: greenness and brightness jumped with season and camera (e.g. 89% → 9% → 84% green on an unchanged plot); a reliable version would need NMPT from different years or building footprints with dates.
2. **Privacy Score:** from NMPT (buildings, trees) and OSM; disclose that it is a proxy.
3. **Digital Twin:** 3D terrain with orthophoto and plot boundary exists; next come buildings and trees from NMPT in the close-up and placing a simple building block.
4. **AI Land Advisor:** evidence-grounded interpretation tailored to user priorities, with source citations and uncertainty; no unsupported legal conclusions.

## Shared GeoEngine with TrailVision.pl
Reuse architecture rather than duplicate infrastructure, but not prematurely. Landsight is vanilla JS without a bundler. The 3D view (`site/assets/terrain3d.js`, ~600 lines, with `mount()`/`snapshot()` interfaces) is self-contained and close to a reusable module. Extract a shared engine only once TrailVision's code exists and its needs are known. Natural shared pieces:
- GUGiK fetches (WCS NMT/NMPT, ortho WMS) and their quirks: 0 instead of nodata, blank images, response times;
- EPSG:2180 ↔ UTM transforms;
- hole filling, smoothing and mesh building.

### Terrain: what is measured and what is not
Landsight works on a plot AOI. A uniform 513 × 513 grid is enough there, and detail that varies with distance, quantized mesh, Cesium or shared R2 tiles would be overkill. Those matter for TrailVision's long route corridors. Measured in December 2026 (Chromium without a GPU, software rendering):

| View | Data | Cold load | Cached |
|---|---|---|---|
| Report 3D, 4 × 4 km | LiDAR ~8 m (`/api/nmt?px=1024`) | report terrain ~0.3 s, LiDAR ~11 s | ~1.6 s |
| Plot close-up, 512 × 512 m | LiDAR 1 m (`px≈600`) | ~5 s | ~1.7 s |
| three.js | — | 195 kB compressed, only after clicking 3D | — |
| PDF with 3D, without opening the view | — | ~16 s for the whole PDF | — |

**Still to measure:**
- real phones (memory, frame rate);
- a real GPU;
- vertical accuracy against a surveyed point;
- coverage of 1 m NMT outside cities.

Reference volumes: 10 × 10 km float32 is 400 MB at 1 m and 4 MB at 10 m; Poland ~1.25 TB raw at 1 m. Hence no nationwide precomputation; data is fetched for the AOI on demand and cached.

## Business model hypotheses
- **Free:** basic report, history, basic 3D, limited comparisons.
- **Home Plus:** detailed report, full 3D, comparisons, monitoring, conceptual placement. Test 29–79 PLN/report.
- **Pro:** advanced site analysis, exports, client projects, monitoring. Test 99–299 PLN/month.

Prices are unvalidated hypotheses. Avoid hiding critical safety warnings behind paywalls.

**What the first draft missed: paid tiers need infrastructure we don't have.** Today everything is free, computed in the browser and stored only in the user's browser. Payments, accounts, monitoring and alerts mean:
- server-side storage of users' locations and reports;
- GDPR handling and terms of service;
- liability for content;
- scheduled jobs.

Test demand cheaply first:
- a waitlist;
- a "detailed PDF / Pro" button with a form;
- interviews.

Compare prices with what buyers already pay: an official plan extract costs tens of złoty, and a map for design purposes costs thousands.

## Roadmap
Order revised on 7 Dec 2026 after the UX analysis: **Data reliability → UX & product experience → Property intelligence → Pro Lite → Commercial validation → Digital twin → Monitoring.** UX comes second because the data is already broad and the limit now is how fast and clearly people get an answer (details in `UX_STRATEGY.md`).

0. **Data reliability:** fetch slow sources early, our own cache (R2), "not checked" in the PDF, an up-to-date README. *Acceptance:* the daily check passes on ≥ 5 of 7 days; repeat opening of an address loads NMPT and NMT from cache in < 3 s.
   **Core due diligence (done, formerly step 1):** road access (physical), general plan and zoning-decision context, 1 m slopes on the plot. *Acceptance:* status and evidence for 4 demo addresses plus 10 test addresses in different municipalities; missing data shown as "not checked".
   *Status (7 Dec 2026, accepted on production):* all three items return a status and evidence on landsight.pl for the 4 demos and 10 test addresses (Potęgowo, Czosnów, Zielonki, Kiełczów, Gdańsk Osowa, Lublin Węglin, Wasilków, Zakopane Gubałówka, Suchy Las, Rzeszów). General plan: Potęgowo in an infill area (good); Warsaw, Gdańsk and Lublin show draft zones. Slopes: Gubałówka is the only steep plot (bad). Road access, read from the weekly OSM index since 7 Dec: 6 good, 5 to check (only an access or internal road at the plot, or a street 58 m away), 3 bad (no road within 150 m at the Kampinos edge in Czosnów, 130 m in Węglin, a footpath 62 m away on Gubałówka); spot checks against the index tiles confirm them. Before the index, 8 of 14 addresses had no road data because public Overpass servers refused or timed out. Missing data shows as "not checked" with a retry button.
1. **UX & product experience** (`UX_STRATEGY.md`). P0: summary at the top, risks and completeness instead of the single 0–100 score, progressive generation with per-source progress, mobile, section hierarchy. P1: entry by intent ("I'm buying" / "I'm planning an investment"), Pro tab, picking on the map, fullscreen Explore mode, the Fit indicator, favourites, choosing PDF sections. P2: placing a house block. *Acceptance:* first useful results < 5 s, basic report < 15 s, main risks found < 30 s and the basic report understood < 2 min in sessions with 5 buyers, 3D ≥ 30 FPS on a mid-range phone, WCAG 2.2 AA.
   *Status (7 Dec 2026):* P0 done in code: no stale report during generation, 10 of 11 independent sources shown after ~4 s, two indicators (risks, checked) on the page, in the PDF and in the comparison; the 0–100 score kept only as the "satellite environment index". To do: verify on production, usability sessions, P1.
2. **Property intelligence:** RCN prices, privacy, personal weights (Land Match Score, also the Fit indicator), plot changes over time. *Acceptance:* each indicator has a source, date and limitations in the PDF.
3. **Pro Lite:** only after interviews with architects (≥ 5); cross-sections, cut and fill, setbacks from the building regulations, exports.
4. **Commercial validation:** a waitlist, a "detailed PDF / Pro" button with a form, interviews, price tests (see business model), before building accounts and payments.
5. **Digital twin (3D):** buildings and trees from NMPT in the close-up, a simple building block on the plot, mesh export. *Acceptance:* close-up < 8 s cold on a mid-range phone; vertical accuracy compared at 3 surveyed points.
6. **Monitoring:** alerts after deciding on accounts and server-side storage.

## Open items to verify before implementation
- **RCN:** licence for reuse in reports, WFS limits and data freshness per county.
- **General plans (resolved Dec 2026):** GUGiK publishes adopted and draft general plans as WMS (`wss/ext/PlanyOgolneGmin`, `ProjektowanePlanyOgolneGmin`, CORS, GetFeatureInfo in GML only) with zone symbol, limits, infill areas (OUZ) and a link to the resolution. About 130 municipalities had an adopted plan in the service; drafts cover far more. The Rejestr Urbanistyczny (since 1.07.2026) has no REST API, but publishes OGC services with CORS: WFS 2.0 `rejestr-urbanistyczny.gov.pl/uslugi-sieciowe/app-pog/wfs` (adopted and draft plans in one service, GML only) and WMS `…/wms-pog/wms`, plus the same for local plans (`app-mpzp`). Checked daily in `health.js`; candidate to replace or complement the GUGiK service once compared. Legal reading: with no general plan, new WZ decisions are as a rule not issued; inside an OUZ they are; a local plan (MPZP) decides where it exists.
- **Road access (resolved Dec 2026):** the BDOT10k WFS only offers county packages, so it can't be queried per plot; we use OSM: roads are in the weekly static OSM index built from Geofabrik (since 7 Dec 2026), with Overpass and the Worker only as a fallback. Still open: completeness of rural tracks in OSM, and a free source of EGiB land use for road parcels (legal access stays "to verify").
- **NMT 1 m:** coverage and freshness outside cities; the vertical accuracy GUGiK declares.
- **OnGeo:** actual scope and prices.

## Claude handoff
Read this document and CLAUDE.md. The current state above was reviewed against the code on 2026-12-06; read it before choosing priorities. Do not implement roadmap items without the user's go-ahead; each step needs verification of the sources listed in "Open items". Preserve browser-side processing where practical, and measure every change in transfer (MB), cold/warm load time, memory and on a phone.
