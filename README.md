# Cincinnati Soccer Dashboard (`cincinnati.soccer`)

A Puppeteer + Gemini data pipeline and static website generator aggregating Greater Cincinnati youth soccer leagues (**CPL**, **BPYSL**, **OSSL**), clubs, age groups, and regional tournaments (`wolskinj/cincinnati-soccer`).

> Looking for internals (scraper safety/CAPTCHA gates, Pretty URLs, per-route CSP `_headers`, zero-CLS AdSense layout rules, Cloudflare edge config, or the seasonal rollover runbook)? See **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## Architecture Overview

```text
Upstream Portals (GotSport, TourneyCentral, Exposure Events)
  └─> cincy-soccer-scraper/   (Puppeteer scrapers + Gemini AI mapping + CSV refinery)
        └─> data/             (Season config, leagues, tournaments, clubs JSON, CSVs)
              └─> cincy-soccer-website/  (EJS static generator + SEO/security validators)
                    └─> dist/ -> Cloudflare Pages (https://cincinnati.soccer)
```

1. **[`cincy-soccer-scraper/`](cincy-soccer-scraper/run-scrape.js)**: Puppeteer scrapers and atomic CSV refineries covering local leagues and tournaments, paired with optional Gemini AI team-name cleaning ([`ai-mapper.js`](cincy-soccer-scraper/ai-mapper.js)) and club enrichment ([`generate-clubs.js`](cincy-soccer-scraper/generate-clubs.js)).
2. **`data/`**: Central source of truth holding season/AdSense config ([`config.js`](data/config.js)), leagues ([`leagues.js`](data/leagues.js)), tournaments ([`tournaments.js`](data/tournaments.js)), curated club bios/URLs ([`clubs.json`](data/clubs.json)), shared canonicalization helpers ([`teamCanonicalizer.js`](data/teamCanonicalizer.js)), cached AI mappings ([`ai_team_mappings.json`](data/ai_team_mappings.json)), and raw/cleaned CSVs.
3. **[`cincy-soccer-website/`](cincy-soccer-website/build.js)**: Node.js + EJS static site builder outputting extensionless Pretty URL HTML pages, cache-busted CSS/JS (`?v=<hash>`), `sitemap.xml`, `robots.txt`, Cloudflare `_headers`/`_redirects`, and `search-index.json` into `cincy-soccer-website/dist/`.

---

## Quick Start

### Prerequisites
- **Node.js 24** (pinned in [`.nvmrc`](.nvmrc) and `"engines"` in [`package.json`](package.json)).

### 1. Install Dependencies
```bash
npm run setup
```

### 2. Configure Environment (Optional for Builds, Needed for AI Steps)
To enable Gemini-assisted team mapping (`npm run map-teams`) or club bio generation (`npm run generate-clubs`):
1. Get an API key from [Google AI Studio](https://aistudio.google.com/app/apikey).
2. Copy [`cincy-soccer-scraper/.env.example`](cincy-soccer-scraper/.env.example) to `cincy-soccer-scraper/.env` and set `GEMINI_API_KEY`.

---

## Commands Reference

Run all commands from the repository root:

| Command | What It Does |
| :--- | :--- |
| `npm run setup` | Installs npm dependencies for root, `cincy-soccer-scraper`, and `cincy-soccer-website`. |
| `npm test` | Runs all scraper unit tests (`22` tests), website data validation (`validate.js`), and website unit/XSS tests (`21` tests). |
| `npm run scrape` | Runs the 4-step league pipeline: [`scrape.js`](cincy-soccer-scraper/scrape.js) → [`harvest.js`](cincy-soccer-scraper/harvest.js) → [`ai-mapper.js`](cincy-soccer-scraper/ai-mapper.js) → [`clean.js`](cincy-soccer-scraper/clean.js). |
| `npm run scrape:headed` | Same as `npm run scrape`, but opens visible Chrome so you can solve GotSport CAPTCHAs interactively. |
| `npm run scrape:tournaments` | Runs the 3-step tournament pipeline ([`scrape-tournaments.js`](cincy-soccer-scraper/scrape-tournaments.js) → [`harvest-tournaments.js`](cincy-soccer-scraper/harvest-tournaments.js) → [`clean-tournaments.js`](cincy-soccer-scraper/clean-tournaments.js)). Also syncs `'Tournament Play Only'` clubs into `data/clean_teams.csv`. |
| `npm run map-teams` | Runs Gemini team normalization (`ai-mapper.js`) **and** re-runs the league refinery (`clean.js`) on existing `data/all_teams.csv` without re-scraping. |
| `npm run generate-clubs` | Uses Gemini to generate "about" descriptions and website candidates in [`data/clubs.json`](data/clubs.json) for discovered clubs. |
| `npm run confirm-websites` | Interactively prompts to confirm, edit, or reject unconfirmed club website URLs in [`data/clubs.json`](data/clubs.json). |
| `npm run build` | Runs `validate.js` + website unit tests, compiles HTML/assets into `cincy-soccer-website/dist/`, and verifies output with [`verify_dist_metadata.js`](cincy-soccer-website/verify_dist_metadata.js) and [`validate_sitemap.js`](cincy-soccer-website/validate_sitemap.js). |
| `node cincy-soccer-website/audit_titles.js` | Recursively verifies every generated `<title>` in `dist/` is `<= 60` characters. |
| `npm run deploy` | Deploys `cincy-soccer-website/dist` to Cloudflare Pages (`cincinnati-soccer`). Requires a **clean git working tree** (commit any updated `data/*.csv` files first). |
| `npm run publish-all` | Chains `scrape`, `scrape:tournaments`, `build`, and `deploy`. Note: if scraping updates tracked `data/*.csv` files, commit them before `npm run deploy` runs. |

### Tournament Scraping Flags
```bash
# List all configured tournaments, platforms, and active/announcement status
npm run scrape:tournaments -- --list

# Scrape all active tournaments (pass --headed for manual CAPTCHA resolution)
npm run scrape:tournaments -- --headed

# Scrape specific tournament(s) by ID, name, or substring while preserving other tournaments in CSVs
npm run scrape:tournaments -- party-on-the-pitch-2026
npm run scrape:tournaments -- summer,kickoff
```

---

## Environment Variables

Loaded automatically via `dotenv` from `cincy-soccer-scraper/.env` (when present) or process env:

| Variable | Used By | Purpose |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | `ai-mapper.js`, `generate-clubs.js` | Gemini API key for team cleanup and club bios (scraper skips AI step cleanly when absent). |
| `HEADLESS=false` / `HEADED=true` | Scraper scripts | Opens visible Chrome with persistent per-session profile for manual GotSport CAPTCHA resolution (same as `--headed`). |
| `PUPPETEER_NO_SANDBOX=true` | [`browserHelper.js`](cincy-soccer-scraper/browserHelper.js) | Opts into `--no-sandbox` for restricted containers; OS sandbox stays enabled by default. |
| `PUPPETEER_SKIP_DOWNLOAD=true` | CI / `npm ci` | Skips downloading Chromium during dependency installation ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)). |

---

## CI & Quality Gates

Every push to `main` and pull request runs automated checks:
- **GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):** Installs all 3 lockfiles with `npm ci --ignore-scripts` on Node 24 (`PUPPETEER_SKIP_DOWNLOAD=true`), then runs `npm test`, `npm run build`, and `node cincy-soccer-website/audit_titles.js`.
- **SonarCloud & Snyk:** Static analysis, quality gate (`0` new issues / `0.0%` duplication), SAST, and dependency PR checks.

---

## Key Files & Directories

- **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)** — Detailed architecture, AdSense/CSP invariants, Cloudflare edge config, and seasonal rollover checklist.
- **[`data/config.js`](data/config.js)** — Active season string and AdSense client/slot IDs.
- **[`data/leagues.js`](data/leagues.js)** — League definitions (`CPL`, `BPYSL`, `OSSL`) and GotSport event URLs.
- **[`data/tournaments.js`](data/tournaments.js)** — Tournament metadata, dates, venues, and active vs. `url: null` announcement state.
- **[`data/clubs.json`](data/clubs.json)** — Curated club bios and confirmed website URLs.
- **[`data/teamCanonicalizer.js`](data/teamCanonicalizer.js)** — Deterministic team suffix & duplicate-prefix canonicalizer shared across scraper and website.
- **[`data/ai_team_mappings.json`](data/ai_team_mappings.json)** — Persistent JSON cache of AI-cleaned team names and club associations.
- **[`cincy-soccer-scraper/club_mappings.json`](cincy-soccer-scraper/club_mappings.json)** — Curated canonical club names and aliases for AI prompts and normalization.
- **[`cincy-soccer-scraper/pipelineSafety.js`](cincy-soccer-scraper/pipelineSafety.js)** — CAPTCHA detection/pause gates and atomic/staged CSV file writers.
- **[`cincy-soccer-website/build.js`](cincy-soccer-website/build.js)** — Main EJS static site generator, `_headers` CSP generator, and legacy `_redirects` generator.
- **[`cincy-soccer-website/validate.js`](cincy-soccer-website/validate.js)**, **[`verify_dist_metadata.js`](cincy-soccer-website/verify_dist_metadata.js)**, **[`validate_sitemap.js`](cincy-soccer-website/validate_sitemap.js)** — Data integrity, SEO, security, AdSense, `_headers`, and sitemap gates.
