# Antigravity Workspace Guide - Cincinnati Soccer

## Overview
This repository contains a full data scraping pipeline and static site generator for youth soccer schedules, standings, and divisions in the Greater Cincinnati area (`wolskinj/cincinnati-soccer`).

## Architecture & Project Structure
- **Root (`package.json`)**: Master orchestration scripts (`npm run setup`, `npm run scrape`, `npm run build`, `npm run deploy`, `npm run publish-all`).
- **`cincy-soccer-scraper/`**: Puppeteer-based scraper that scans local soccer leagues (Cardinal Premier, Buckeye Premier, Ohio Soccer State League) and outputs raw data to `data/scraped_divisions.csv`, `data/all_teams.csv`, and cleaned data to `data/clean_teams.csv`. Club aliases and naming rules live in `cincy-soccer-scraper/club_mappings.json`.
- **`data/`**: Central source of truth.
  - `leagues.js`: League definitions and scraper target URLs.
  - `clubs.json`: Curated club metadata, website URLs, and descriptions.
  - `scraped_divisions.csv`, `all_teams.csv`, `clean_teams.csv`: Scraped and processed team data.
- **`cincy-soccer-website/`**: Static site builder using Node.js + EJS templates. Outputs generated HTML files to `cincy-soccer-website/dist/`.

## Key Commands & Workflow
- **Runtime**: Node.js `24` (pinned in `.nvmrc` and `"engines"` in `package.json`).
- `npm run setup`: Installs dependencies for root, scraper, and website.
- `npm test`: Runs unit tests in `cincy-soccer-scraper` plus data validation (`validate.js`) and unit tests in `cincy-soccer-website`.
- `npm run scrape`: Runs scraper pipeline (`scrape.js` -> `harvest.js` -> `ai-mapper.js` -> `clean.js`). Use `npm run scrape:headed` for interactive GotSport CAPTCHA verification.
- `npm run build`: Runs tests/validation, compiles CSV data into `cincy-soccer-website/dist/`, and verifies output via `verify_dist_metadata.js` and `validate_sitemap.js`.
- `node cincy-soccer-website/audit_titles.js`: Verifies generated `<title>` lengths across `dist/` are `<= 60` characters.
- `npm run deploy`: Deploys `dist/` to Cloudflare Pages via Wrangler (`cincinnati-soccer`). Requires a clean git working tree (commit updated `data/*.csv` files after scraping before deploying).
- `npm run publish-all`: Executes scrape, tournament scrape, build, and deploy in one pipeline (commit scraped `data/*.csv` updates before deploying).

## Environment & System Notes (Windows)
- **Git Location**: On Windows, if `git` is not in the system `PATH`, Git is located at `C:\Program Files\Git\cmd\git.exe`. Ensure `C:\Program Files\Git\cmd` is added to the system `PATH` environment variable.
- **PowerShell Scripting**: For multi-line tasks or script execution in PowerShell, use temporary `.ps1` files or standard Node.js scripts instead of complex inline quoted shell commands to prevent string escaping errors.

## Formatting & Development Guidelines
- Always verify website builds with `npm run build` after modifying EJS templates (`template.ejs`, `team_template.ejs`, etc.) or `build.js`.
- Preserve generated assets and SEO files (`sitemap.xml`, `robots.txt`, `_headers`, `_redirects`, `search-index.json`, `site.webmanifest`).
