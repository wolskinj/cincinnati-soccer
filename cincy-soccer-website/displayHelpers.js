/**
 * Pure display, sorting, venue parsing, and tournament date helpers.
 */

function extractNumericTuple(label) {
    const matches = String(label || '').match(/\d+/g);
    return matches ? matches.map((n) => Number.parseInt(n, 10)) : [];
}

// Sort divisions numerically by extracted U-age tuple while placing High School brackets last.
function sortAgeGroups(a, b) {
    const isHighA = String(a).toLowerCase().includes('high');
    const isHighB = String(b).toLowerCase().includes('high');
    if (isHighA && !isHighB) return 1;
    if (!isHighA && isHighB) return -1;
    if (isHighA && isHighB) return 0;

    const numsA = extractNumericTuple(a);
    const numsB = extractNumericTuple(b);
    const len = Math.min(numsA.length, numsB.length);
    for (let i = 0; i < len; i++) {
        if (numsA[i] !== numsB[i]) {
            return numsA[i] - numsB[i];
        }
    }
    if (numsA.length !== numsB.length) {
        return numsA.length - numsB.length;
    }
    return String(a).localeCompare(String(b));
}

function formatAgeToken(rawAge) {
    if (/^U1[0-9]{3}$/i.test(rawAge)) {
        // e.g. U1415 -> U14/15
        return `U${rawAge.slice(1, 3)}/${rawAge.slice(3)}`;
    }
    if (/^U[0-9]{3}$/i.test(rawAge) && Number.parseInt(rawAge.slice(1, 3), 10) >= 10) {
        // Leave ambiguous 3-digit tokens (e.g. U109) intact; 4-digit combined ages (e.g. U1011) are handled above
        return rawAge;
    }
    return rawAge.toUpperCase();
}

// Insert spaces/slashes into concatenated TourneyCentral flight labels (e.g., `BU1415Black` -> `BU14/15 Black`).
function formatDivisionLabel(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';

    // Normalize concatenated TourneyCentral flights e.g. "BU9Premier", "GU1415Black"
    const match = /^([BG]U\d{1,4})([A-Za-z].*)$/i.exec(trimmed);
    if (match) {
        const prefix = match[1][0].toUpperCase() + formatAgeToken(match[1].slice(1));
        const suffix = match[2].trim();
        return suffix ? `${prefix} ${suffix}` : prefix;
    }
    return trimmed;
}

// Extract `"City, ST"` locality/region for Schema.org PostalAddress, defaulting to `Cincinnati, OH`.
function parseVenueAddress(cityStr) {
    const raw = typeof cityStr === 'string' ? cityStr.trim() : '';
    if (!raw) {
        return { addressLocality: 'Cincinnati', addressRegion: 'OH' };
    }
    const commaIdx = raw.lastIndexOf(',');
    if (commaIdx !== -1) {
        const locality = raw.slice(0, commaIdx).trim() || 'Cincinnati';
        const regionCandidate = raw.slice(commaIdx + 1).trim().toUpperCase();
        if (/^[A-Z]{2}$/.test(regionCandidate)) {
            return { addressLocality: locality, addressRegion: regionCandidate };
        }
    }
    return { addressLocality: raw, addressRegion: 'OH' };
}

// Strict `<` comparison against local calendar `YYYY-MM-DD` keeps ongoing final-day events active.
function isPastTournament(endDateStr, now = new Date()) {
    if (!endDateStr || typeof endDateStr !== 'string') return false;
    const trimmed = endDateStr.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const todayIso = `${year}-${month}-${day}`;
    return trimmed < todayIso;
}

module.exports = {
    sortAgeGroups,
    formatDivisionLabel,
    parseVenueAddress,
    isPastTournament
};
