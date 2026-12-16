# Cincinnati Soccer Architecture & Operations Guide

Deep-dive technical reference for [`wolskinj/cincinnati-soccer`](../README.md) (`https://cincinnati.soccer`). Covers the end-to-end scraping pipeline, `data/` schemas, static site generation, security/CSP rules, zero-CLS AdSense setup, Cloudflare edge configuration, CI/CD, and the seasonal rollover runbook.

---

## 1. System Overview & Data Flow

```text
Upstream Portals
  ├── GotSport         (CPL, BPYSL, OSSL leagues; Summer End Showdown)
  ├── TourneyCentral   (Party on the Pitch)
  └── Exposure Events  (Community Kickoff)
           │
           ▼  Puppeteer + Gemini (cincy-soccer-scraper/)
   Central Data Store (data/*.js, data/*.json, data/*.csv)
           │
           ▼  EJS Static Factory + Validators (cincy-soccer-website/)
    Static Output (cincy-soccer-website/dist/)
           │
           ▼  Wrangler Pages Deploy
Cloudflare Edge & Pages (https://cincinnati.soccer)
```

- **No runtime backend or SSR worker:** Production serves purely static HTML, CSS, JS, images, and metadata from Cloudflare Pages (`functions/_middleware.js` and `_worker.js` were intentionally removed so HTML and assets remain edge-cacheable).
- **In-place seasonal replacement:** Spring and Fall seasons overwrite the active CSV snapshot cleanly in git rather than maintaining multi-season archives on disk.

---

## 2. Scraper Pipelines & Safety Guarantees (`cincy-soccer-scraper/`)

### League Pipeline (`npm run scrape` -> [`run-scrape.js`](../cincy-soccer-scraper/run-scrape.js))
1. **[`scrape.js`](../cincy-soccer-scraper/scrape.js)** — Discovers division schedule links for all leagues in [`data/leagues.js`](../data/leagues.js) and writes `data/scraped_divisions.csv`.
2. **[`harvest.js`](../cincy-soccer-scraper/harvest.js)** — Visits each division URL (recycling the Chromium instance every 10 divisions to bound memory), extracts team names, raw club labels, and GotSport team schedule links, and writes `data/all_teams.csv`.
3. **[`ai-mapper.js`](../cincy-soccer-scraper/ai-mapper.js)** — Finds unmapped entries across `data/all_teams.csv` and `data/all_tournament_teams.csv`. If `GEMINI_API_KEY` is configured, batches new teams through Gemini (`responseSchema` JSON enforcement) and appends canonical team/club pairs to `data/ai_team_mappings.json` per batch. (If `all_teams.csv` does not exist or no key is configured, it skips cleanly without failing the pipeline.)
4. **[`clean.js`](../cincy-soccer-scraper/clean.js)** — Applies `data/ai_team_mappings.json`, explicit [`club_mappings.json`](../cincy-soccer-scraper/club_mappings.json) aliases, stem-based club clustering ([`clubNormalizer.js`](../cincy-soccer-scraper/clubNormalizer.js)), and suffix canonicalization ([`data/teamCanonicalizer.js`](../data/teamCanonicalizer.js)) to deduplicate teams and write `data/clean_teams.csv`.
   - **Cross-file side effect:** When canonical club names evolve in `clubNormalizer.js` or `club_mappings.json`, `clean.js` automatically reconciles and atomically rewrites `data/ai_team_mappings.json` so cached AI mappings stay aligned.

### Tournament Pipeline (`npm run scrape:tournaments` -> [`run-tournaments.js`](../cincy-soccer-scraper/run-tournaments.js))
1. **[`scrape-tournaments.js`](../cincy-soccer-scraper/scrape-tournaments.js)** — Discovers divisions for active tournaments in [`data/tournaments.js`](../data/tournaments.js) (skipping announcement-mode entries where `url: null`) and merges them into `data/scraped_tournament_divisions.csv`.
2. **[`harvest-tournaments.js`](../cincy-soccer-scraper/harvest-tournaments.js)** — Extracts participating teams via platform adapters and merges them into `data/all_tournament_teams.csv` (filtering incrementally by target tournament while preserving untouched events).
3. **[`clean-tournaments.js`](../cincy-soccer-scraper/clean-tournaments.js)** — Standardizes tournament rows across all configured events into `data/clean_tournament_teams.csv`, flags local Cincinnati clubs (`IS_LOCAL_CLUB`), and **also rewrites `data/clean_teams.csv`** (replacing prior `'Tournament Play Only'` rows with any local-club tournament teams not already active in league CSVs).

### Platform Adapter Contract (`cincy-soccer-scraper/adapters/`)
All three tournament adapters ([`gotsport.js`](../cincy-soccer-scraper/adapters/gotsport.js), [`tourneycentral.js`](../cincy-soccer-scraper/adapters/tourneycentral.js), [`exposure.js`](../cincy-soccer-scraper/adapters/exposure.js)) export:
- `discoverDivisions(page, tournament, options?)` -> `[{ tournament, division, url, platform }]`
- `extractTeamsFromDivision(page, divisionName, tournamentId)` -> `[{ tournament, division, team, clubRaw, state, scheduleLink, platform }]`

Key platform nuances:
- **`gotsport.js` & `tourneycentral.js`** expect the caller to have already navigated `page` to `tournament.url`. `tourneycentral.js` first attempts a lightweight HTTP `GET` to `/fmt/team_file.txt` (upgrading `http:` to `https:`) before falling back to `select[name="t_div"]` DOM options.
- **`exposure.js`** receives `{ headed }`, computes `${baseUrl}/teams`, navigates directly to the single shared `/teams` page, and matches division `h2`/`h3` headings to parent card containers.
- Unknown `platform` values in `scrape-tournaments.js` / `harvest-tournaments.js` fall back to `gotsport.js`.

### Hardening & Safety Invariants ([`pipelineSafety.js`](../cincy-soccer-scraper/pipelineSafety.js) & [`browserHelper.js`](../cincy-soccer-scraper/browserHelper.js))
- **Fail-closed CAPTCHA gate (`assertNotCaptchaBlocked`):** Inspects URL paths, `<title>`, and the first 500 characters of `document.body.innerText` for GotSport `/verify_captchas/` or Cloudflare challenge pages.
  - **Headless mode:** Immediately throws `CaptchaBlockedError` (`CAPTCHA_BLOCKED`) and aborts before modifying existing `data/*.csv` files.
  - **Headed mode (`--headed`, `HEADLESS=false`, or `HEADED=true`):** Disables asset request interception so CAPTCHA widgets render, creates a session-scoped Chrome profile (`createHeadedSessionProfile` -> `os.tmpdir()/cincy-chrome-*`) so verification cookies persist across 10-division browser recycles, pauses for terminal `Enter`, and re-verifies the page before continuing.
- **Browser OS sandbox:** [`getPuppeteerLaunchArgs`](../cincy-soccer-scraper/browserHelper.js) keeps Chromium's OS sandbox enabled by default (`--disable-dev-shm-usage` only). `--no-sandbox --disable-setuid-sandbox` is added strictly when `PUPPETEER_NO_SANDBOX=true`.
- **Atomic writes & staged CSV sessions:**
  - `writeFileAtomic` writes to a crypto-random temp file in the target directory, calls `fs.fsyncSync`, and renames via `renameAtomic` (with up to 4 Windows `EPERM`/`EBUSY`/`EACCES` backoff retries).
  - `writeCsvAtomic` enforces `minRecords` (unless `allowEmpty: true`) so failed runs never truncate prior CSVs.
  - `createStagedCsvSession` buffers multi-batch writes to a staging file and only commits on full completion (`harvest.js` and `harvest-tournaments.js` abort on `failedDivisions > 0`).
- **AI output validation:** Both `ai-mapper.js` and `generate-clubs.js` parse config JSON strictly (`readJsonFileIfExists`), enforce Gemini structured output (`responseMimeType: 'application/json'` + `responseSchema`), filter hallucinated team keys against `batchInputSet`, and abort if all batches fail.

---

## 3. Central Data Store (`data/`)

| File | Role & Semantics |
| :--- | :--- |
| [`data/config.js`](../data/config.js) | Single source of truth for `currentSeason` and Google AdSense config (`adsense.client`, `adsense.slots.{homeFooter, teamPrimary, listMid, listFooter}`). Validated by `validate.js`. |
| [`data/leagues.js`](../data/leagues.js) | Active league definitions (`CPL`, `BPYSL`, `OSSL`), GotSport event scrape URLs, official websites, and descriptions interpolated with `CONFIG.currentSeason`. |
| [`data/tournaments.js`](../data/tournaments.js) | Tournament metadata (`id`, `name`, `dates`, ISO `startDate`/`endDate`, `month`, `hostClub`, `platform`, `url`, `website`, `venues`, `ageGroups`, `about`). Setting **`url: null`** switches the event into **announcement mode** (empty-state card, no ads, strict CSP). |
| [`data/clubs.json`](../data/clubs.json) | Array of club profiles (`name`, `about`, `website`, `confirmed`). Websites display when `confirmed` is `true` or `undefined`; **`confirmed: false`** hides unverified URLs while keeping the club bio. |
| [`data/teamCanonicalizer.js`](../data/teamCanonicalizer.js) | Shared helper (`buildClubAliasesMap`, `getTeamSuffix`, `getCanonicalTeamName`, `getNormalizedTeamKey`) used by both `cincy-soccer-scraper/` and `cincy-soccer-website/build.js` to strip duplicate club prefixes and `(OH)`/`(KY)`/`(IN)` tags identically. |
| [`data/ai_team_mappings.json`](../data/ai_team_mappings.json) | Persistent cache mapping raw scraped team names -> `{ cleanName, club }`. Preserved across seasons. |
| [`cincy-soccer-scraper/club_mappings.json`](../cincy-soccer-scraper/club_mappings.json) | Curated canonical club name -> known aliases dictionary used as reference context for AI mapping, regex cleaning, and canonicalization. |
| `data/scraped_divisions.csv`, `data/all_teams.csv`, `data/clean_teams.csv` | League division index, raw harvested teams, and final deduplicated master roster (`validate.js` warns if active clubs lack entries in `clubs.json` or share a team slug). |
| `data/scraped_tournament_divisions.csv`, `data/all_tournament_teams.csv`, `data/clean_tournament_teams.csv` | Incremental tournament division index, harvested rosters, and cleaned tournament rosters. |

---

## 4. Static Site Generator, Routing & Security (`cincy-soccer-website/`)

### Build Flow ([`cincy-soccer-website/build.js`](../cincy-soccer-website/build.js))
1. **Hash assets (`ASSET_HASHES`):** Computes 8-character SHA-256 digests (`hashAsset`) of [`assets/site.css`](../cincy-soccer-website/assets/site.css) and [`assets/site.js`](../cincy-soccer-website/assets/site.js) for `?v=<hash>` cache busting.
2. **Parse & validate inputs BEFORE touching `dist/`:** Reads `clean_tournament_teams.csv` and `clean_teams.csv`. Club slug collisions throw immediately; team slug collisions merge into `alternateNames` with a warning. If `teamGroups` is empty, the build aborts **before** `fs.emptyDirSync(OUTPUT_DIR)` runs—preserving the last known-good `dist/`.
3. **Copy static files & render EJS pages:** Copies favicons/manifest/SVGs to both `dist/assets/` and root `dist/` (browser root fallback), copies `ads.txt`, `privacy-policy.html`, and `cookie-policy.html`, and renders team, age (`Boys`/`Girls`), club, league, tournament, hub (`index`, `clubs`, `ages`, `leagues`, `tournaments`), `search-index.json`, and `404.html`.
4. **Emit SEO & edge control files:** Generates `sitemap.xml` (extensionless URLs), `robots.txt` (disallowing `/privacy-policy` and `/cookie-policy`), `_headers`, and `_redirects`.
5. **Post-build verification gates:** Executes [`verify_dist_metadata.js`](../cincy-soccer-website/verify_dist_metadata.js) and [`validate_sitemap.js`](../cincy-soccer-website/validate_sitemap.js).

### Extensionless Pretty URLs & Legacy Redirects ([`urlHelpers.js`](../cincy-soccer-website/urlHelpers.js))
- **Disk files vs. canonical URLs:** Pages are written as `dist/<slug>.html` (and `index.html`), while `<link rel="canonical">`, `og:url`, JSON-LD, `sitemap.xml`, `search-index.json`, and every internal `<a href>` emit extensionless Pretty URLs (`/club-foo`, `/team-bar`, `/`).
- **ReDoS-safe kebab-case (`collapseToKebab`):** Trims leading/trailing `-` with linear pointer loops rather than backtracking regexes.
- **Legacy 301 `_redirects` (`generateRedirects`):** Older builds left consecutive `--` or trailing `-` characters in slugs (e.g., `team-lord-s-gym-f-c--bu9`). `makeLegacySlug` reproduces those historical slugs and emits both `/<legacy>` and `/<legacy>.html` `301` rules to `/<canonical>` inside `dist/_redirects`.

### Security & Per-Route CSP Boundaries
- **Template escaping & fail-closed helpers ([`securityHelpers.js`](../cincy-soccer-website/securityHelpers.js)):**
  - All data interpolations use HTML-escaped `<%= ... %>`.
  - [`partials/header.ejs`](../cincy-soccer-website/partials/header.ejs) accepts raw `<%- heroHtml %>` for subpage hero headings, so callers (`template.ejs`, `team_template.ejs`, `tournament_template.ejs`) pre-escape all interpolated fields with a fail-closed `escapeHtmlFn` and sanitize links via `sanitizeExternalUrl` (`http:` / `https:` only).
  - `safeJsonLd` escapes `<`, `>`, `&`, `\u2028`, and `\u2029` inside `<script type="application/ld+json">`.
  - **Mirrored URL guard:** Server-side `isSafeSearchUrl` (`securityHelpers.js`) and client-side `isSafeUrl` ([`assets/site.js`](../cincy-soccer-website/assets/site.js)) must stay aligned to block `//`, `/\`, control characters, and non-HTTP schemes.
- **Cloudflare `_headers` CSP (`buildCsp` & `generateHeaders`):**
  - **Content routes (`/*`):** Allow Google AdSense, DoubleClick, Funding Choices CMP, AdTrafficQuality, and Cloudflare Web Analytics (`static.cloudflareinsights.com`).
  - **Ad-free routes (`/404`, `/privacy-policy`, `/cookie-policy`, and empty announcement tournaments):** Must emit `! Content-Security-Policy` **detach rules** first (otherwise Cloudflare Pages merges inherited `/*` headers). These routes omit `'unsafe-inline'` scripts, AdSense origins, and frames (`frame-src 'none'; object-src 'none'`), while permitting `static.cloudflareinsights.com` (`script-src`) and `cloudflareinsights.com` (`connect-src`) so Cloudflare Web Analytics works cleanly. `legalCsp` keeps `'unsafe-inline'` in `style-src` for Termly HTML, whereas `strictNoAdsCsp` enforces `style-src 'self'`.
  - **Asset caching:** `/assets/*` sends `Cache-Control: public, max-age=86400, stale-while-revalidate=604800`, paired with `?v=<hash>` cache-busting on `site.css` and `site.js`.

---

## 5. Monetization & Zero-CLS AdSense Architecture

- **Fixed-size manual slots (zero Auto In-Page/Side-Rail/Vignette):** [`partials/ad-slot.ejs`](../cincy-soccer-website/partials/ad-slot.ejs) renders bounded `<aside class="ad-slot"><div class="ad-slot__frame"><ins class="adsbygoogle">` containers using slot IDs from `data/config.js` (`6389192521` home footer, `5076110857` team primary, `1647826729` list mid, `2449947515` list footer).
- **Enforced invariants (verified by `verify_dist_metadata.js` & `test/security.test.js`):**
  - Never add `data-ad-format` or `data-full-width-responsive` (breaks fixed geometry and causes CLS).
  - Never add `<link rel="preconnect" href="https://pagead2.googlesyndication.com">` (hurts cellular LCP; `dns-prefetch` to `googleads.g.doubleclick.net` is permitted).
  - Always include `data-overlays="bottom"` on the AdSense script in [`partials/head.ejs`](../cincy-soccer-website/partials/head.ejs), paired with `110px` mobile footer/scroll padding (`@media (max-width: 767px)` in [`assets/site.css`](../cincy-soccer-website/assets/site.css)) for mobile bottom Anchor clearance.
  - Keep CSS container + `<ins>` widths exact per breakpoint (`team-primary` upgrades at `768px`; `728×90` leaderboards upgrade at `850px` so padded tablet containers never clip creatives), and keep `[data-ad-status="unfilled"]` reserved with `visibility: hidden` (never `display: none`).
  - Centralize `(adsbygoogle = window.adsbygoogle || []).push({})` in [`assets/site.js`](../cincy-soccer-website/assets/site.js) `initAdSlots()` (`IntersectionObserver` with `600px` `rootMargin` for `[data-ad-lazy="true"]` footer slots; `[data-hide-on-filter="true"]` hides mid-list slots during active text filtering).
- **Ad-free routes:** `noAds: true` suppresses all AdSense markup on `/404`, `/privacy-policy`, `/cookie-policy`, and empty announcement tournaments (which `verify_dist_metadata.js` detects via `.empty-state-card`). Match any changes in Google AdSense **Page Exclusions**.

---

## 6. Cloudflare Edge Configuration & CI/CD

### Live Cloudflare Settings (`cincinnati.soccer`)
- **TLS / SSL:** `Full (strict)` + `Always Use HTTPS: on`.
- **Canonical Host Redirects:**
  - Zone Redirect Rule: `www.cincinnati.soccer` → `https://cincinnati.soccer` (`301`).
  - Account Bulk Redirect (`cincy_pages_redirect`): `cincinnati-soccer.pages.dev/*` → `https://cincinnati.soccer/:splat` (`301`, path + query preserved, **`Include subdomains: OFF`** so Cloudflare Pages preview URLs `<hash>.cincinnati-soccer.pages.dev` keep working).
- **Web Analytics:** Zone-level Automatic Setup (`auto_install: true`) active on `cincinnati.soccer` (`static.cloudflareinsights.com/beacon.min.js`); Pages-level legacy RUM analytics was disabled so only one beacon rule exists.
- **Email & DNS Security:** `Email Address Obfuscation` is intentionally `on`; `_dmarc.cincinnati.soccer` TXT enforces `v=DMARC1; p=reject; rua=...`.
- **Clean deploys:** Root `npm run deploy` runs `npx wrangler pages deploy cincy-soccer-website/dist --project-name cincinnati-soccer` **without** `--commit-dirty=true`. Always commit data/code changes before deploying.

### CI & Quality Gates
- **GitHub Actions ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):** Triggers on `push` to `main` and all `pull_request`s with `permissions: { contents: read }`, SHA-pinned `actions/checkout` and `actions/setup-node` (Node `24` via `.nvmrc`), `PUPPETEER_SKIP_DOWNLOAD=true`, `npm ci --ignore-scripts` across all 3 packages, `npm test`, `npm run build`, and `node cincy-soccer-website/audit_titles.js`.
- **Static Analysis & Security:** SonarCloud (`wolskinj_cincinnati-soccer`, exclusions in [`.sonarcloud.properties`](../.sonarcloud.properties)) and Snyk Code/SCA PR checks run automatically on PRs.

---

## 7. Seasonal Rollover Runbook (In-Place Replacement)

1. **Snapshot previous season:** Ensure `main` is clean and create a git tag (e.g., `git tag fall-2026-final`).
2. **Update configuration (`data/`):**
   - [`data/config.js`](../data/config.js): Update `currentSeason` (e.g., `'Spring 2027'`). Also check fallback strings if any template/partial fallback was touched.
   - [`data/leagues.js`](../data/leagues.js): Update GotSport `events/<id>` URLs for CPL, BPYSL, and OSSL.
   - [`data/tournaments.js`](../data/tournaments.js): Replace previous season events (keep ISO `startDate`/`endDate`; set `url: null` for unannounced schedules).
3. **Scrape & refine rosters:**
   - Run `npm run scrape:headed` (solve GotSport CAPTCHAs manually in Chrome when prompted) and `npm run scrape:tournaments -- --headed` (or target specific events).
   - Keep `data/ai_team_mappings.json`, confirmed `data/clubs.json` entries, and `cincy-soccer-scraper/club_mappings.json`.
   - Reconcile any new/duplicate club aliases in `club_mappings.json`, generate missing club descriptions via `npm run generate-clubs`, and verify websites with `npm run confirm-websites`.
4. **Add retired-slug redirects (if needed):** If high-traffic tournament URLs are retired, add `301` redirect rules (or map them to `/tournaments`) in `build.js` `_redirects`.
5. **Verify & commit before deploy:**
   - Run `npm test`, `npm run build`, and `node cincy-soccer-website/audit_titles.js`.
   - Review `git diff --stat` and `git diff data/` row counts to ensure no partial scrape truncated rosters.
   - Commit updated `data/*.csv` / `data/*.json` / config files, merge via PR, and run `npm run deploy` from a clean `main` working tree.
