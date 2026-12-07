# Landsight — UX and product experience strategy
2026-12-07. Based on the UX analysis from the product owner (December 2026), checked against the code and an audit of landsight.pl on desktop and on a phone (iPhone 13 emulation). The companion document is `PRODUCT_STRATEGY.md`; this one covers the "UX & Product Experience" stage of its roadmap.

## Goal
Move Landsight from **presenting data** to **supporting a decision**: "can I buy or build here, and what do I still need to check?". The data and engines are already broad; what limits the product now is how quickly and clearly a person gets an answer.

## Atlas Nouveau

Landsight is a consumer-first atlas for people looking up a plot, home or neighbourhood in Poland. Lead with one search by address or plot identifier, then offer a sample report. Use the bilingual home page to explain what people can learn before buying. Professional exports and workflows belong to a later stage.

- **Palette:** warm paper `#F2F0EB`, ink `#171B32`, ultramarine `#4935E8`, sun yellow `#F4C842` and white `#FFFFFF`. Ultramarine marks actions and links in light mode. Use a lighter violet in dark mode and pair sun yellow with dark ink.
- **Type and layout:** Space Grotesk for headings, Manrope for reading and controls, and IBM Plex Mono for technical readouts. On the home page, use a large headline, asymmetric columns, real GUGiK aerial imagery and decorative contour lines. On narrow screens, put search before the imagery in one column.
- **Report:** use quiet surfaces and clear section boundaries. Keep the summary, risks, completeness and checklist prominent. Keep themed analysis, sources, the map and 3D close to the questions they answer. Preserve colours and legends that encode data.
- **Accessibility:** use text and symbols for checklist statuses alongside colour. Keep warnings distinct from the yellow brand accent, maintain visible keyboard focus and aim for WCAG 2.2 AA text contrast in both themes. Respect reduced-motion preferences.

## Living Atlas

Living Atlas extends Atlas Nouveau with a spatial, consumer-first view of the selected location. The home page links to a Szczyrk example. Every completed report with elevation data shows the atlas immediately after “At a glance”, with the existing 2D map, checklist, comparison and PDF available through their existing controls. The atlas stays hidden while a different report is being generated.

| Layer | Interaction | Data and scope |
|---|---|---|
| Landscape | Move the sun and see the position of the parcel on a relief model | The same elevation raster and cadastral boundary as the active report. A pin marks the searched point when a boundary is unavailable. The vertical scale is exaggerated for readability. |
| Light | Choose a date and move the time slider in Polish local time | The report's astronomical sun-position calculation drives the position and shading. The scene is an illustration of lighting on the terrain. The report retains its separate building and tree shadow analysis. |
| Water | Show flood hazard zones and recorded flooding as distinct marks | Wody Polskie masks already loaded for the report, generalized to the resolution of the atlas. Partial coverage is labeled and the detailed 2D map remains available. Water level is not simulated. |
| History | Scrub between available Sentinel-2 scenes | Images use the active report's coordinates and available years. The detail button opens the selected year on the 2D map. |
| Planning | Read the planning result for the searched point and open the source panel | The existing zoning result and status. Missing or pending information stays explicit. Use the detailed map for zoning boundaries and the planning panel for documents. |

The scene loads on approach, runs without WebGL and renders on interaction or resize. It supports PL/EN, native keyboard and touch controls, and reduced motion. Optional audio starts only after the user turns it on. Translation keeps the selected location, date and layer. A location change resets the scene and audio. The print layout omits the interactive panel.

### Release verification

Check the home-to-example route, a generated and reopened report, language switching with date and layer preserved, time at night and during the day, the history year handoff, and water legends with both, one or neither raster. Test slow and failed requests while changing reports. On small screens, check touch target size, full scene and report scroll access. Build the demo and API-enabled variants and confirm the fingerprinted module is next to the app. Verify deployment separately from the PR checks.

The pull request workflow runs the browser regression with local source fixtures. To repeat it, build the static site and run `node scripts/atlas_e2e.js` with Playwright and Chromium available. This verifies interface behavior. Live-source checks remain separate.

### Follow-up

Measure first visual response and interaction latency on low-end Android and iOS Safari. The largest gap between the atlas and the detailed report is local shadow geometry. Validate whether the switch from the overview to the detailed shadow map is obvious before moving that calculation into the scene. Evaluate an aerial before/after reveal only after checking image alignment, source availability and handling of missing tiles.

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
| No entry by intent ("I'm buying" / "I'm planning an investment") | home page | open, P1 |
| No Pro level (exports, cross-sections) and no fullscreen map | report | open, P1 |
| No fit to personal needs | — | open, P1 (needs personal weights) |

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

## Backlog

| Priority | Item | Status |
|---|---|---|
| P0 | Summary at the top (brief, top problems, tally) | done (before this stage) |
| P0 | Risks and completeness instead of the 0–100 score | done |
| P0 | Progressive generation with a per-source progress list, no stale report | done |
| P0 | Mobile: no overflow, sticky section bar, one-column lists | done; check on real phones |
| P0 | Section hierarchy: themed groups, links from checklist items to panels and map layers | done |
| P1 | Entry by intent on the home page: "I'm buying" / "I'm planning an investment", changing the order of groups and the wording of the brief | open |
| P1 | Pro tab (exports, cross-sections, methodology) | open, after interviews |
| P1 | Picking a point or plot on the map (not only by search) | open |
| P0 | Living Atlas in completed reports, with date and time controls and report sources | implemented |
| P1 | "Explore": fullscreen map and 3D on desktop, with layers and the checklist in a side drawer | open |
| P1 | Personalisation: the Fit indicator from personal weights | open |
| P1 | Favourites and report history beyond the current browser | open; needs accounts (see business model) |
| P1 | Choosing sections for the PDF / export | open |
| P2 | Placing a simple house block on the plot in 3D (setbacks, shadow) | open |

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
