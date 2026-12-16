# Antigravity Workspace Guide - Cincinnati Soccer

## Overview
This repository contains the data scraping pipeline, `data/` store, and static site generator for youth soccer schedules, standings, divisions, and tournaments in Greater Cincinnati (`wolskinj/cincinnati-soccer`, live at `https://cincinnati.soccer`).
For detailed architecture, security/CSP invariants, zero-CLS AdSense rules, Cloudflare edge settings, and the seasonal rollover runbook, see `docs/ARCHITECTURE.md`.

## Architecture & Project Structure
- **Root (`package.json`)**: Master orchestration scripts (`npm run setup`, `npm test`, `npm run scrape`, `npm run scrape:headed`, `npm run scrape:tournaments`, `npm run map-teams`, `npm run generate-clubs`, `npm run confirm-websites`, `npm run build`, `npm run deploy`, `npm run publish-all`).
- **`cincy-soccer-scraper/`**: Puppeteer + Gemini scraper pipeline (`pipelineSafety.js` CAPTCHA gates & atomic CSV writes, `browserHelper.js`, `clubNormalizer.js`, platform adapters for GotSport, TourneyCentral, and Exposure). Outputs league data to `data/scraped_divisions.csv`, `data/all_teams.csv`, `data/clean_teams.csv` and tournament data to `data/*_tournament_*.csv` (plus syncing `'Tournament Play Only'` rows into `data/clean_teams.csv`). Club aliases live in `cincy-soccer-scraper/club_mappings.json`.
- **`data/`**: Central source of truth.
  - `config.js`: Active season (`currentSeason`) and Google AdSense client/slot configuration.
  - `leagues.js`: League definitions (`CPL`, `BPYSL`, `OSSL`) and GotSport event URLs.
  - `tournaments.js`: Tournament metadata, ISO dates, venues, and active vs. `url: null` announcement state.
  - `clubs.json`: Curated club metadata, confirmed website URLs (`confirmed: false` hides unverified links), and bios.
  - `teamCanonicalizer.js`: Shared team-name & suffix canonicalizer used by both scraper and website build.
  - `ai_team_mappings.json`: Persistent AI team/club mapping cache.
  - `scraped_divisions.csv`, `all_teams.csv`, `clean_teams.csv`, `scraped_tournament_divisions.csv`, `all_tournament_teams.csv`, `clean_tournament_teams.csv`: Scraped and cleaned datasets.
- **`cincy-soccer-website/`**: Node.js + EJS static site builder (`build.js`) compiling CSV/JSON data into extensionless Pretty URLs and cache-busted assets in `cincy-soccer-website/dist/`. Includes `validate.js`, `verify_dist_metadata.js`, `validate_sitemap.js`, `audit_titles.js`, and unit/security test suites.

## Key Commands & Workflow
- **Runtime**: Node.js `24` (pinned in `.nvmrc` and `"engines"` in all 3 `package.json` files).
- **CI**: `.github/workflows/ci.yml` runs `npm ci --ignore-scripts` (with `PUPPETEER_SKIP_DOWNLOAD=true`), `npm test`, `npm run build`, and `node cincy-soccer-website/audit_titles.js`, alongside SonarCloud and Snyk PR checks.
- `npm run setup`: Installs dependencies for root, scraper, and website.
- `npm test`: Runs `cincy-soccer-scraper` unit tests (`node --test`), `validate.js`, and `cincy-soccer-website` unit/XSS tests.
- `npm run scrape` / `npm run scrape:headed`: Runs league pipeline (`run-scrape.js`: `scrape.js` -> `harvest.js` -> `ai-mapper.js` -> `clean.js`). Use `--headed` for interactive GotSport CAPTCHA resolution.
- `npm run scrape:tournaments`: Runs selective/full tournament pipeline (`run-tournaments.js`, supports `--list` and `--headed`).
- `npm run map-teams` / `npm run generate-clubs` / `npm run confirm-websites`: Runs AI team mapping + `clean.js`, generates club descriptions, and verifies club URLs.
- `npm run build`: Runs tests/validation, builds `cincy-soccer-website/dist/`, and verifies output via `verify_dist_metadata.js` and `validate_sitemap.js`.
- `node cincy-soccer-website/audit_titles.js`: Verifies all generated `<title>` tags recursively across `dist/` are `<= 60` characters.
- `npm run deploy`: Deploys `dist/` to Cloudflare Pages (`cincinnati-soccer`). Requires a clean git working tree (commit updated `data/*.csv` files after scraping before deploying).
- `npm run publish-all`: Executes league scrape, tournament scrape, build, and deploy (commit scraped `data/*.csv` updates before deploying).

## Environment & System Notes (Windows)
- **Git Location**: On Windows, if `git` is not in the system `PATH`, Git is located at `C:\Program Files\Git\cmd\git.exe`. Ensure `C:\Program Files\Git\cmd` is added to the system `PATH` environment variable.
- **PowerShell Scripting**: For multi-line tasks or script execution in PowerShell, use temporary `.ps1` files or standard Node.js scripts instead of complex inline quoted shell commands to prevent string escaping errors.

## Formatting & Development Guidelines
- Never read, print, or commit `cincy-soccer-scraper/.env`; configure `GEMINI_API_KEY` locally only when needed (`HEADLESS=false`/`HEADED=true` and `PUPPETEER_NO_SANDBOX=true` are optional).
- Always verify website changes with `npm run build` and `node cincy-soccer-website/audit_titles.js` after modifying EJS templates, partials, helpers, CSS/JS assets, or `build.js`.
- Preserve generated SEO/security files (`sitemap.xml`, `robots.txt`, `_headers`, `_redirects`, `search-index.json`, `site.webmanifest`), per-route ad-free `! Content-Security-Policy` detach rules, and zero-CLS AdSense container constraints.
