# Landsight — UX and product experience strategy
2026-12-07. Based on the UX analysis from the product owner (December 2026), checked against the code and an audit of landsight.pl on desktop and on a phone (iPhone 13 emulation). The companion document is `PRODUCT_STRATEGY.md`; this one covers the "UX & Product Experience" stage of its roadmap.

## Goal
Move Landsight from **presenting data** to **supporting a decision**: "can I buy or build here, and what do I still need to check?". The data and engines are already broad; what limits the product now is how quickly and clearly a person gets an answer.

## Search-first interface

Landsight serves people checking a plot, home or neighbourhood in Poland before making a decision. Search appears first in both languages. A GUGiK aerial comparison and real sample reports show what the product does. The home page groups the report around three questions: can I build, what should I check, and what is the area like?

- **Visual design:** warm paper, plum ink, and terracotta actions. Bricolage Grotesque for headlines and Manrope for reading. Use location imagery and concise captions.
- **Report:** lead with the strongest findings and coverage. Give the map and checklist direct links from the summary. Put environmental indices and point readings in collapsible sections. Keep source labels and the five checklist statuses explicit.
- **Imagery:** show a labeled satellite preview when the high-resolution parcel photo has not arrived. Preserve the original data layers in the map.
- **Accessibility:** keep native controls, keyboard selection in search, visible focus, readable contrast in both themes, and layouts that work on narrow screens.

## Principles
1. **Answer first, evidence second, layers third.** The top of the report says what is wrong and what to verify; panels and map layers are the evidence behind it.
2. **Missing data is not low risk.** Every checklist item has one of five states: no problem (`good`), to check (`warn`), serious risk (`bad`), no data (`na`, with a retry button), checking (`wait`). "No data" is never counted as fine and is printed as "not checked" in the PDF.
3. **One vocabulary everywhere.** The page, the PDF, the comparison table and the AI assistant use the same items, states and words (`verdictItems`, `vd.s.*`).
4. **Safety and law are not traded off.** A view or quiet street cannot offset a flood zone, a building ban or no road access. This also holds for the future fit score.
5. **Show progress, never stale content.** While a report is being prepared the page shows what is already known about the new address, and nothing from the previous one.

## Current state (audit, 7 Dec 2026)
Already in production before this stage: hero search on the home page (address, town or plot number), the "W skrócie" brief under the title (plot photo with the ULDK boundary, top 3 problems, status tally), a sticky section bar, a 16-item checklist with the five states and retry buttons, panels grouped by theme (plot, law, surroundings, sun and view, greenery), comparison of up to 3 addresses, PDF, shared links, 3D terrain with a flyover, a mobile layout without horizontal overflow, `--ink-3` meeting WCAG AA contrast.

Problems found in the audit:

| Problem | Evidence | Status |
|---|---|---|
| During the 11–19 s satellite analysis the new address name was shown over the **previous report's** brief, map and panels (e.g. a Warsaw plot and its heat score under a new address) | screenshots after 2, 6 and 12 s on desktop and phone | **fixed** (progressive generation, below) |
| A single 0–100 score contradicted the checklist: "Excellent location, 87" next to "3 things to check before deciding" | report for Cianowice (Skała) | **fixed** (risks and completeness, below) |
| No entry by intent ("I'm buying" / "I'm planning an investment") | home page | done (12 Dec 2026): "plot to build on" / "house or flat" |
| No Pro level (exports, cross-sections) and no fullscreen map | report | fullscreen map done (12 Dec 2026); Pro open, P1 |
| No fit to personal needs | — | done (12 Dec 2026): Fit indicator from personal weights |

## Report levels
- **Summary:** title and plot line, the brief, the two indicators, the checklist. Answers "is there a deal-breaker?" in under 30 s.
- **Analysis:** themed groups with the evidence behind each item (maps, charts, sources, dates).
- **Pro (P1):** a separate tab with exports (GeoTIFF, GeoJSON, GLB), cross-sections, setbacks and the methodology of each layer. Introduce it only after interviews with architects (see `PRODUCT_STRATEGY.md`, Pro Lite).

## Indicators instead of a single 0–100 score
Done (7 Dec 2026) in the panel next to the map, in the PDF and in the comparison table:
- **Risks:** the number of serious concerns (`bad`), with the number of things to check (`warn`) underneath. Clicking it scrolls to the checklist.
- **Checked (completeness):** checked items out of all checklist items (`good + warn + bad` of `n`), with a bar and either "in progress: N" or "no data: N".
- The engine's 0–100 score stays only as a described secondary number, the **satellite environment index** (flooding, heat, greenery, terrain, change within 500 m), with a note that it does not cover zoning, access or surroundings. The "Excellent / Good / Average location" grades are gone.
- **Fit (P1):** the third indicator, from the personal weights described as the Land Match Score in `PRODUCT_STRATEGY.md`. It must show its coverage, never count missing data as zero, and never offset safety or legal items. Until it exists, the panel shows two indicators, not a placeholder.

## Progressive report generation
Done (7 Dec 2026). While the browser engine analyses Sentinel-2 scenes (~11–19 s), the page switches to a "preparing the report" panel and hides everything from the previous report (`.gen` on `#v-demo`):
- the Sentinel-2 row shows the engine stage, the MB downloaded and a progress bar; on error, retry and close buttons;
- sources that do not depend on the engine start at once from a draft report with the same 4 × 4 km grid as the engine: plot (ULDK) with an aerial photo and boundary, ISOK flood maps, zoning plan, general plan and WZ, road access, air quality, power lines, nature protection, services and noise;
- each row shows its result as soon as it arrives, with the same states and texts as the checklist, and a counter "Ready: N of 11";
- when the engine finishes, the finished report takes over these results (the same object, extended with the engine's data), so nothing is fetched twice.

Measured locally on `wrangler dev` (3 addresses): the first rows within ~1.5–2 s, 10 of 11 sources after ~4 s, full report after 11–19 s; each source requested once per address.

## Premium direction: "Warstwice" (Dec 2026)

Prototype and visual language: Claude design canvas "Landsight — kierunek premium". Contour lines are the brand motif: cartography at night (ink #0D1210, lichen #D9F26B) and paper by day (#EDE9DF, moss #3E5C12). Type: Bricolage Grotesque (light display, semibold accent), Inter, JetBrains Mono on dark frames only.

Rollout:
1. Tokens and typography (done): new palette for light and dark, frame tokens for map controls, motion tokens, PDF palette, removed stale `.kpis` rules.
2. Home (done): hero with contour lines drawn from the Szczyrk DTM, staggered hero entrance, scroll reveals for sections, example cards, topics and FAQ.
3. Report (done): view transitions between home, report and comparison; report sections assemble in sequence on every address; checklist and generation items pop when their source answers; short camera settle over the plot (a far zoom-out was dropped: GUGiK tiles outside the report area arrive too slowly).
4. Per-plot contour mark from the DTM (done): computed in the browser from the report `dem.png` (wider window on flat terrain), shown as a seal in the report header and on the PDF cover; the generation panel loops the hero contours while the engine works. A share preview image (Open Graph) would need server-side rendering in the Worker and is not done.

Constraints: no new libraries, animate only transform and opacity, everything static under `prefers-reduced-motion`, WCAG AA, PL and EN text.

## Backlog

| Priority | Item | Status |
|---|---|---|
| P0 | Summary at the top (brief, top problems, tally) | done (before this stage) |
| P0 | Risks and completeness instead of the 0–100 score | done |
| P0 | Progressive generation with a per-source progress list, no stale report | done |
| P0 | Mobile: no overflow, sticky section bar, one-column lists | done; check on real phones |
| P0 | Section hierarchy: themed groups, links from checklist items to panels and map layers | done |
| P1 | Entry by intent on the home page: "I'm buying" / "I'm planning an investment", changing the order of groups and the wording of the brief | done: a "plot to build on" / "house or flat" switch on the home page and in the brief (`landsight.intent`) reorders the report groups, the section bar, the checklist (also in the PDF) and the top 3 of the brief; flood and landslides always stay first |
| P1 | Pro tab (exports, cross-sections, methodology) | open, after interviews |
| P1 | Picking a point or plot on the map (not only by search) | done in the report map: a crosshair button above the zoom controls, a click shows the ULDK plot and "Check this place" (new `#r-…` report); within the report area, with the API only |
| P1 | "Explore": fullscreen map and 3D on desktop, with layers and the checklist in a side drawer | done: a full-screen button in the map toolbar (2D and 3D); the drawer holds the checklist in the intent order with "Show" buttons that switch the layer, plus the layer legend; on phones the drawer sits under the map; Esc closes |
| P1 | Personalisation: the Fit indicator from personal weights | done: a "Fit" tile next to the brief with a weights panel (six criteria, 0–3, `landsight.weights`), weighted mean of checklist ratings with coverage, missing data left out, flood/landslides/legal blockers listed as "not offset"; also in the comparison header and the PDF |
| P1 | Favourites and report history beyond the current browser | open; needs accounts (see business model) |
| P1 | Choosing sections for the PDF / export | done: a split "Save report" button with six optional sections (`landsight.pdfsec`); the cover with the checklist and the sources are always included, and skipped sections are not fetched |
| P2 | Placing a simple house block on the plot in 3D (setbacks, shadow) | done: a gable-roof block in real metres on the plot zoom (width, depth, ridge height, rotation, click to move), footprint area, terrain difference under it and distance to the ULDK boundary against the 3 m / 4 m rule; its shadow on 21 March / June / December at a chosen hour (sun position from the NOAA approximation, draped on the terrain as a flat-ground sketch) |

## UX metrics

| Metric | Target | Now |
|---|---|---|
| First useful results | < 5 s | first rows within ~2 s, 10 of 11 sources after ~4 s (local) |
| Basic report (map, indicators, checklist) | < 15 s | 11–19 s, bound by the satellite engine |
| Reopening from cache | < 3 s | IndexedDB report is instant; NMT/NMPT cache checked daily (`health.js`) |
| Main risks found by a user | < 30 s | to measure in usability tests |
| Basic report understood | < 2 min | to measure in usability tests |
| 3D on a phone | ≥ 30 FPS | not measured on real devices |
| Accessibility | WCAG 2.2 AA | contrast of text tokens checked; full audit (keyboard, focus, screen reader, target size) pending |

How to measure: `scripts/engine_e2e.js` for times and MB; a script timing the first row and the counter of the progress panel; 5 moderated sessions with buyers (find the deal-breaker, explain the report in your own words) before and after the P1 items.

## Next steps
1. Deploy the P0 items and repeat the audit on production (the static OSM index and Polish municipal services behave differently there).
2. Usability sessions for the two time-to-understand metrics.
3. P1 in this order: entry by intent, Explore mode, picking on the map, then the Fit indicator together with personal weights.
