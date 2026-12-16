/**
 * Active youth soccer league definitions scraped into `data/scraped_divisions.csv`.
 *
 * Each entry requires:
 * - `id`: Short uppercase league identifier (matches `clean_teams.csv` `LEAGUE`).
 * - `name`: Display title for league hub cards and headers.
 * - `season`: Season label (typically `CONFIG.currentSeason`).
 * - `url`: GotSport event divisions URL scraped by `cincy-soccer-scraper/scrape.js`.
 * - `website`: Official public league URL linked from league pages.
 * - `about`: Narrative summary rendered on `/leagues` and `/league-<id>`.
 */
const CONFIG = require('./config.js');

module.exports = [
    {
        id: 'CPL',
        name: 'Cardinal Premier League',
        season: CONFIG.currentSeason,
        url: 'https://system.gotsport.com/org_event/events/55642',
        website: 'https://www.cardinalpremier.com/',
        about: `The Cardinal Premier League (CPL) is a cornerstone of competitive youth soccer in Greater Cincinnati, offering a vital development pathway for clubs across the region. Sanctioned by the Ohio South Youth Soccer Association, CPL provides structured, tiered divisions from U6 up to U20, ensuring players find the right balance of player development and premier competition. For the ${CONFIG.currentSeason} soccer season, CPL continues its tradition of high-quality local match play, making it a top choice for Cincinnati soccer families looking to elevate their child's game.`
    },
    {
        id: 'BPYSL',
        name: 'Buckeye Premier League',
        season: CONFIG.currentSeason,
        url: 'https://system.gotsport.com/org_event/events/54982',
        website: 'https://ohio-soccer.org/buckeye/',
        about: `As a nationally recognized US Youth Soccer affiliate, the Buckeye Premier Youth Soccer League (BPYSL) serves as the premier proving ground for elite and developing teams across central and southern Ohio, Indiana, and Kentucky. With over 650 participating youth soccer teams, BPYSL provides exceptional competitive diversity, allowing clubs to test their rosters against top-tier regional talent without extensive travel. Currently underway for the ${CONFIG.currentSeason} youth soccer season, the league remains a gold standard for Ohio families focused on long-term athletic growth and high-level collegiate exposure.`
    },
    {
        id: 'OSSL',
        name: 'Ohio Soccer State League',
        season: CONFIG.currentSeason,
        url: 'https://system.gotsport.com/org_event/events/55610',
        website: 'https://ohio-soccer.org/state-league/',
        about: `The Ohio Soccer State League (OSSL) is the premier, statewide youth competitive soccer league managed by the Ohio Soccer Association (OSA). Operating as a highly selective division for teams from the 11U to 19U age groups, it utilizes a promotion and relegation structure to offer elite-level competition. Additionally, the league acts as a critical advancement gateway, giving successful teams a direct pathway to qualify for regional and national US Youth Soccer leagues.`
    }
];