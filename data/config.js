/**
 * Global season and Google AdSense configuration for cincinnati.soccer.
 *
 * - `currentSeason`: Interpolated into league descriptions, page metadata, and titles.
 * - `adsense.client` / `adsense.slots`: Consumed by `partials/head.ejs` and
 *   `partials/ad-slot.ejs`, and validated by `cincy-soccer-website/validate.js`.
 */
module.exports = {
    currentSeason: 'Fall 2026',
    adsense: {
        client: 'ca-pub-7915021068737339',
        slots: {
            homeFooter: '6389192521',
            teamPrimary: '5076110857',
            listMid: '1647826729',
            listFooter: '2449947515'
        }
    }
};
