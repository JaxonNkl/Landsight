# Landsight — Product strategy and Claude handoff
2026-12-06 — Discussion proposal, not an approved implementation specification.

## Vision
Land Intelligence Platform: **See the land before you sign.** Understand the past, explore the present, plan the future. One analytical engine, two experiences: Home for buyers and Pro for architects, planners, developers and agents.

## Current state
Based on README, not full code audit. Existing capabilities: address/parcel reports, GUGiK orthophotos (~25 cm/px), ULDK boundaries, official flood layers, Sentinel-2 history, NDVI, land cover, change detection, terrain, timeline, before/after, pixel inspector, score 0–100, AI assistant, PDF and source provenance. Browser Web Worker uses geotiff.js, proj4, COG HTTP range requests, IndexedDB and Cloudflare Workers proxy/geocoding. README reports 19 seconds and 28 MB in a production example, typically 20–40 seconds. Current Copernicus DEM GLO-30 and approximate heat/HAND indicators are limitations. No dedicated compute server; free-tier capacity is not unlimited.

Subjective completeness estimates, not user research: house buyer 65%, land buyer 55%, agent 50%, architect 35%, developer 30%.

## Home — purchase decision support
Lead with plain-language risks, unknowns, benefits, evidence and what to verify before purchase. Keep detailed layers accessible. Distinguish missing data from low risk.

| Priority | Capability |
|---|---|
| P0 | MPZP, general plans, planning restrictions and WZ context |
| P0 | GESUT utilities; connection feasibility explicitly unconfirmed |
| P0 | Physical and legal road access |
| P0 | GUGiK NMT 1 m |
| P0 | SOPO landslide inventory |
| P1 | Nearby construction permits and development changes |
| P1 | Road/rail noise, privacy, seasonal sunlight |
| P1 | Compare and shortlist properties |
| P2 | Transaction prices, schools, shops, transport |

Verify coverage, licensing, endpoints, freshness and legal interpretation for each source.

### Personalised Land Match Score
Adjustable weights for privacy, quiet, views, infrastructure, building potential and services. Weighted mean of reliable available criteria; display coverage and uncertainty. Never silently score missing data as zero. Keep safety and legal constraints separate; attractive views cannot offset flood warnings or building prohibitions. Example persona: secluded mountain plot away from neighbours, roads and future development.

## Pro — preliminary architectural site analysis
- High-resolution 3D terrain, contours, cross-sections, elevation differences, slope and aspect.
- Preliminary buildable envelope and setbacks with explicit planning assumptions and legal verification.
- Seasonal/hourly sunlight and shadows, including terrain, buildings and vegetation where reliable.
- Surface runoff, depressions and flow paths; not a hydrological engineering study.
- Indicative cut/fill volumes for a proposed building platform.
- Viewshed from windows/terrace and privacy from neighbours.
- Conceptual house model placement; export DXF, GeoJSON, GeoTIFF, GeoPackage, OBJ, GLB, CSV and PDF as justified by professional workflows.
- Client/project management and reproducible reports.

Professional outputs must expose source, acquisition date, resolution, CRS, vertical datum, accuracy, methodology, missing data and limitations. Not a substitute for certified surveys/maps for design purposes, geotechnical investigations, planning decisions or engineering assessments.

## Differentiation
OnGeo is a relevant competitor; its planning and CAD/GIS coverage needs independent verification. Do not compete solely on layer count.
1. Land Time Machine: historical vegetation loss, construction, flooding and land use with provenance.
2. Privacy Score: distance to neighbours/roads, visibility, vegetation screening and potential future development; disclose proxy limitations.
3. Digital Twin: actual terrain, buildings and vegetation where available, interactive 3D and conceptual house placement.
4. AI Land Advisor: evidence-grounded interpretation tailored to user priorities, source citations and uncertainty; no unsupported legal conclusions.

## Shared GeoEngine with TrailVision.pl
Reuse architecture rather than duplicate infrastructure. Candidate modules: data providers, coordinate transforms, COG reader, Web Workers, cache, terrain generation, LOD and rendering. Keep product-specific UI and business logic separate. Landsight uses parcel AOIs; TrailVision uses GPX corridors and camera-visible surroundings.

Inspect site/assets/engine.worker.js, worker/src/index.js, pipeline/common.py, backend/landsight_engine.py, deployment workflow and CLAUDE.md. Inspect actual TrailVision code before choosing interfaces or renderer.

### Terrain architecture
GUGiK NMT 1 m for bare earth; NMPT/LiDAR for above-ground objects where appropriate; orthophoto for texture; Copernicus DEM for lower-resolution fallback/background. Grid spacing is not a guarantee of vertical accuracy.
- On-demand AOI/corridor retrieval instead of preloading Poland.
- Check IndexedDB, optional shared R2 cache, then retrieve missing WCS subsets or indexed sheets.
- Verify GUGiK WCS limits, CORS, TIFF format and HTTP range support. Do not assume source TIFFs are COGs; convert/cache if justified.
- Web Worker decodes/reprojects data and generates meshes; GPU/WebGL renders. Evaluate Three.js, CesiumJS and existing renderer.
- Adaptive mesh, camera-dependent LOD: highest detail near camera/parcel/route, coarser distant terrain. Preserve source resolution, not every sample in every frame.
- Independent texture streaming, lighting, camera prefetch, bounded concurrency and memory, cache eviction/versioning, cancellation and fallback.
- Align tile edges, horizontal/vertical CRS and GPX elevations; test seams and geometric error.
- Optional Cloudflare R2/CDN for shared tiles, COGs or quantized mesh; no nationwide precomputation for MVP.

### Volumes and costs
10×10 km Float32 elevation: 400 MB at 1 m, 100 MB at 2 m, 16 MB at 5 m, 4 MB at 10 m, 0.64 MB at 25 m, excluding texture/mesh/overheads. Poland ~1.25 TB raw at 1 m. Browser processing and open-source libraries avoid dedicated compute costs but upstream quotas, bandwidth, memory, Cloudflare limits and optional R2 operations/storage remain. Aim for zero additional monthly infrastructure costs within free limits; benchmark rather than promise. Paid alternatives: Cesium ion managed tiling/streaming, MapTiler or other managed hosting; custom data needed to retain GUGiK detail. Verify current prices/licences before purchase.

## Business model hypotheses
Free: basic report, history, basic 3D, limited comparisons.
Home Plus: detailed report, full 3D, comparisons, monitoring, conceptual placement. Test 29–79 PLN/report.
Pro: advanced site analysis, exports, client projects, monitoring. Test 99–299 PLN/month.
Prices are unvalidated hypotheses. Avoid hiding critical safety warnings behind paywalls. Validate with buyer and architect interviews and conversion tests.

## Roadmap
1. Core due diligence: planning, utilities, roads, landslides, NMT 1 m, improve risk methodology.
2. Differentiation: privacy, comparisons, historical changes, personalisation.
3. Landsight 3D: shared terrain engine, orthophoto, buildings/trees, sunlight.
4. Pro: site analysis, simulations, CAD/GIS/BIM-compatible exports, projects.
5. Land Intelligence: monitoring, nearby development alerts, preference-based property discovery.

## Claude handoff
Read this document and CLAUDE.md. Review against current codebase, architecture and implemented functionality. Challenge assumptions, identify technical/product gaps, verify data coverage/licensing and propose prioritised implementation roadmap with dependencies, acceptance criteria, benchmarks and costs. Preserve browser-side processing where practical. Start with smallest useful high-resolution terrain vertical slice on a real parcel; measure accuracy, bytes transferred, cold/warm load times, peak memory and mobile performance. Validate Home and Pro separately. Do not implement changes yet. No application code changes are authorised by this strategy document.
