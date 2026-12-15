# OOPSOK — Multi-Platform Job Discovery Engine
> **One platform. Multiple job sources. All opportunities organized in one place. Direct application links.**
> Inspired by the speed, simplicity, and Neo-Brutalist design principles of [Brabble.ai](https://brabble.ai/).

---

## ⚡ Key Highlights & Architecture

- **Neo-Brutalist Design System**: High contrast cream paper (`#EDE9E0`), dark ink (`#101014`), crisp borders, tactile button physics, and monospace metadata tags.
- **Immediate Discovery (Zero Pushdown)**: On the homepage above the fold, no sales pitch or giant stat blocks push listings down. The concise 2–3 line summary sits above the search bar, filter pills, and live job cards.
- **Lower Telemetry Section**: The 3 big metric stat blocks (*1,376 Open right now*, *312 Added this week*, *₹140 Cr+ Annual CTC*), the editorial manifesto, and the FAQ accordion are positioned lower down near the footer.
- **Zero Friction**: No mandatory login, no candidate accounts, no resume uploads, and no intermediary forms. 100% direct application links to the employer's official ATS or career portal.
- **Live Scraper & Ingestion Pipeline**: Dedicated scraper modules for Unstop (India jobs & internships), Ashby (Linear, Notion, Perplexity, etc.), Greenhouse (Stripe, GitLab, Discord, Cloudflare), Lever (Spotify, Palantir, Brex), Remotive & RemoteOK, Naukri Desktop, and Devfolio, with MD5 content fingerprint deduplication. Over 1,370 real, verified openings indexed.
- **Interactive Share & Calendar Integration**: Live high-contrast SVG QR code generator and 1-click Google Calendar application reminder creation.
- **Zero External npm Dependencies**: Powered by native Node.js (v24) HTTP, ESM, and standard web standards for ultra-fast startup and zero build overhead.

---

## 📁 Repository Structure

```
roon/
├── public/
│   ├── css/
│   │   └── roon.css          # Brabble-extracted Neo-Brutalist CSS tokens & physics
│   ├── js/
│   │   └── app.js            # Client-side filtering, batch rendering, modal & QR logic
│   ├── data/
│   │   └── jobs.json         # Materialized atomic hourly snapshot of 1,000+ verified jobs
│   └── index.html            # Ultra-fast single-page discovery interface
├── scripts/
│   ├── scrapers/
│   │   ├── unstop.mjs        # Unstop public API (Indian tech jobs & internships)
│   │   ├── ashby.mjs         # Ashby ATS scraper (Linear, Notion, Perplexity, etc.)
│   │   ├── greenhouse.mjs    # Greenhouse ATS scraper (Stripe, GitLab, Discord, Cloudflare)
│   │   ├── lever.mjs         # Lever ATS scraper (Spotify, Palantir, Brex)
│   │   ├── remote.mjs        # Remotive & RemoteOK live global remote feeds
│   │   ├── naukri.mjs        # Naukri desktop search API gateway
│   │   └── devfolio.mjs      # Devfolio & hackathon fellowships scraper
│   └── ingest.mjs            # Master pipeline orchestrator & MD5 deduplication
├── src/
│   └── data/
│       └── schema.ts         # TypeScript schema definitions (CanonicalJob, Snapshot)
├── server.mjs                # Production HTTP server & REST APIs (/api/jobs, /api/stats)
├── package.json
└── README.md
```

---

## 🚀 Running ROON Locally

### 1. Start the Production Server
```bash
node server.mjs
# or
npm start
```
Open **[http://localhost:4321](http://localhost:4321)** in your browser.

### 2. Run the Ingestion Pipeline
To execute a scrape pass, deduplicate records, and refresh the atomic snapshot:
```bash
node scripts/ingest.mjs
# or
npm run scrape
```

---

## 📡 REST API Endpoints

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/jobs` | `GET` | Returns filtered jobs JSON (`?category=`, `?q=`, `?type=`, `?location=`) |
| `/api/stats` | `GET` | Returns live job counts, category breakdowns, and sources health |
| `/api/scrape` | `POST` | Triggers a fresh ingestion pass and updates the active snapshot |
| `/job/:id` | `GET` | Deep-link directly to a specific job card modal |

---

## 🎯 Categories Supported

1. **Software Development & Engineering**: Frontend, Backend, Full Stack, DevOps/SRE, Mobile, Systems
2. **Product Management**: Product Manager, APM, Technical PM, Growth PM
3. **Data & AI**: Data Scientist, Data Engineer, ML/AI Engineer, Analytics
4. **UI/UX Design**: Product Designer, UI/UX Designer, Design Systems
5. **Internships (2026/27)**: Fresher & student stipend roles across all platforms
