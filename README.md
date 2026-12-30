# Landsight

**English** · [Polski](README.pl.md)

**Know the land before you buy.** Landsight turns satellite images and official registers into a plain-language report on any address or plot in Poland: flooding, zoning, road access, noise, sunlight and more.

**[Open a sample report →](https://landsight.pl/?lang=en#nysa)** · **[Check any address in Poland](https://landsight.pl/?lang=en)** · free beta, no account needed

[![Landsight home page](docs/home-en.jpg)](https://landsight.pl/?lang=en)

## The problem

Someone buying a plot or a house has to piece the facts together from many public services, each with its own map, format and jargon. Landsight checks them in one go and answers three questions: what looks good, what to watch, and what to confirm before signing.

[![Sample report for a house by the river in Nysa](docs/report-en.jpg)](https://landsight.pl/?lang=en#nysa)

## What the report covers

- **Water, terrain and hazards:** official flood maps, the September 2024 flood seen by satellite, landslides, and slopes from 1 m laser scanning.
- **Planning and utilities:** local and general zoning plans, land register class, road access, utility networks and construction within 500 m.
- **Surroundings:** noise, air quality, hours of sunlight, privacy, summer heat, services and nature protection.
- **Change over time:** archive aerial photos and satellite images, with before and after views.
- **Tools:** a 3D terrain view, comparison of up to three addresses, a PDF export and shareable links.

## My role

This is my own product. I decide what to build, choose the data sources, design the report and ship the releases. I build with AI coding agents (Claude): I set the task and the constraints, and changes go through pull requests and automated checks.

## Product decisions

- **No overall score.** An early version rated each place from 0 to 100. I removed the score: the report now shows risks, open questions and the evidence for each.
- **No AI chat.** I built an assistant and took it out. The report is clearer as data, conclusions and a checklist.
- **"No data" is not "no risk".** When a public service does not answer, the report says so and offers a retry.
- **Every card names its source** and says whether it is an official record, a measurement or an estimate.

## How it works

| Part | Approach |
|---|---|
| Report engine | Runs in the visitor's browser: a Web Worker reads only the parts of Sentinel-2 scenes it needs, about 40 MB, in about 11 s |
| Frontend | Vanilla JavaScript, MapLibre GL and three.js, in Polish and English |
| API | A small Cloudflare Worker for geocoding, caching and services the browser cannot call directly |
| Data indexes | OpenStreetMap, noise maps and building permits, rebuilt on a schedule with GitHub Actions |
| Reference engine | Python, used for the demo reports and for comparison |
| Monitoring | A daily check of the public data sources, which opens an issue when one fails |

Running the engine in the browser keeps the beta within free hosting plans.

## Run the demo locally

```bash
./scripts/build_pages.sh
cd _site && python3 -m http.server 8000
```

Open `http://localhost:8000/?lang=en#nysa`. Reports for any address also need the Cloudflare Worker: see the [Polish README](README.pl.md) for the full setup, data sources and methods.

## Limitations

The report grid is 10 m, public registers can be incomplete or unavailable, and some results are models. Landsight is for information only and does not replace an expert opinion.

## Data and credits

Contains modified Copernicus Sentinel data (2017–2025). ESA WorldCover 2021 (CC BY 4.0). Copernicus DEM GLO-30. JRC Global Surface Water (Pekel et al., 2016, *Nature*). Orthophotos, terrain models, plot boundaries and utilities: © GUGiK. Flood hazard areas: Polish Waters. Landslides: PIG-PIB (SOPO). Noise maps: GIOŚ (CC BY 4.0). Building permits: GUNB. © OpenStreetMap contributors (ODbL). Peaks: GeoNames (CC BY 4.0). Landsat: USGS via Microsoft Planetary Computer. Air quality and climate: Copernicus CAMS and ERA5-Land via Open-Meteo.

The code is public for reading; no open-source licence is granted. Third-party data and libraries keep their own licences.
