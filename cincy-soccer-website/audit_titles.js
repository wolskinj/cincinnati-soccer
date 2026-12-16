/**
 * Standalone recursive `<title>` length audit across `cincy-soccer-website/dist/` (enforces `<= 60` chars).
 * Run manually via `node cincy-soccer-website/audit_titles.js` and automatically in GitHub Actions CI.
 */
const fs = require('fs');
const path = require('path');
const { decodeBasicEntities } = require('./securityHelpers');

const DIST_DIR = path.join(__dirname, 'dist');

function collectHtmlFiles(dir, results = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectHtmlFiles(fullPath, results);
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
            results.push(fullPath);
        }
    }
    return results;
}

function auditTitles() {
    if (!fs.existsSync(DIST_DIR)) {
        console.error("dist/ directory not found. Run npm run build first.");
        process.exitCode = 1;
        return;
    }

    const files = collectHtmlFiles(DIST_DIR);
    let over60Count = 0;
    let over65Count = 0;
    const longTitles = [];

    files.forEach(filePath => {
        const html = fs.readFileSync(filePath, 'utf8');
        const match = html.match(/<title>(.*?)<\/title>/i);
        if (match) {
            const title = decodeBasicEntities(match[1]);
            if (title.length > 60) {
                const relPath = path.relative(DIST_DIR, filePath).replace(/\\/g, '/');
                over60Count++;
                if (title.length > 65) over65Count++;
                longTitles.push({ file: relPath, length: title.length, title });
            }
        }
    });

    console.log(`Total HTML files scanned: ${files.length}`);
    console.log(`Titles over 60 chars: ${over60Count}`);
    console.log(`Titles over 65 chars: ${over65Count}`);

    if (longTitles.length > 0) {
        console.log("\nTop 15 longest titles:");
        longTitles.sort((a, b) => b.length - a.length).slice(0, 15).forEach(item => {
            console.log(`[${item.length} chars] ${item.file}: "${item.title}"`);
        });
        process.exitCode = 1;
    }
}

auditTitles();
