/**
 * Client runtime for cincinnati.soccer:
 * - Lazy global search (`/search-index.json`) with accessible ARIA combobox navigation
 * - Declarative in-page directory/table filtering (`[data-filter-target]`)
 * - Centralized AdSense slot pushing and IntersectionObserver lazy loading
 */
(() => {
    const MAX_SEARCH_RESULTS = 10;

    // Mirrors server-side `securityHelpers.isSafeSearchUrl`; keep both allowlists in sync.
    function isSafeUrl(url) {
        if (typeof url !== 'string') return false;
        const trimmed = url.trim();
        if (!trimmed || /^(\/\/|\/\\)/.test(trimmed) || trimmed.includes('\\')) return false;
        try {
            if (trimmed.startsWith('/')) {
                const parsed = new URL(trimmed, 'https://cincinnati.soccer');
                return parsed.origin === 'https://cincinnati.soccer';
            }
            const parsed = new URL(trimmed);
            return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
            return false;
        }
    }

    function initGlobalSearch() {
        const searchInput = document.getElementById('global-search');
        const searchResults = document.getElementById('search-results');
        const searchStatus = document.getElementById('search-status');
        if (!searchInput || !searchResults) return;

        let searchIndex = null;
        let fetchPromise = null;
        let activeOptionIndex = -1;

        // Reset fetchPromise on error so transient failures can retry on next focus/input.
        function ensureIndexLoaded() {
            if (searchIndex) return Promise.resolve(searchIndex);
            if (!fetchPromise) {
                fetchPromise = fetch('/search-index.json')
                    .then((res) => {
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        return res.json();
                    })
                    .then((data) => {
                        searchIndex = Array.isArray(data) ? data : [];
                        return searchIndex;
                    })
                    .catch((err) => {
                        fetchPromise = null;
                        console.error('Failed to load search index:', err);
                        return [];
                    });
            }
            return fetchPromise;
        }

        function setExpanded(expanded) {
            searchInput.setAttribute('aria-expanded', expanded ? 'true' : 'false');
            if (!expanded) {
                activeOptionIndex = -1;
                searchInput.removeAttribute('aria-activedescendant');
                searchResults.classList.remove('active');
            } else {
                searchResults.classList.add('active');
            }
        }

        function updateActiveOption(nextIndex) {
            const options = searchResults.querySelectorAll('[role="option"]');
            if (options.length === 0) {
                activeOptionIndex = -1;
                searchInput.removeAttribute('aria-activedescendant');
                return;
            }
            options.forEach((opt) => opt.setAttribute('aria-selected', 'false'));
            if (nextIndex < 0 || nextIndex >= options.length) {
                activeOptionIndex = -1;
                searchInput.removeAttribute('aria-activedescendant');
                return;
            }
            activeOptionIndex = nextIndex;
            const activeEl = options[activeOptionIndex];
            activeEl.setAttribute('aria-selected', 'true');
            searchInput.setAttribute('aria-activedescendant', activeEl.id);
            activeEl.scrollIntoView({ block: 'nearest' });
        }

        function renderResults(allMatches, query) {
            const fragment = document.createDocumentFragment();
            const shown = allMatches.slice(0, MAX_SEARCH_RESULTS);
            activeOptionIndex = -1;
            searchInput.removeAttribute('aria-activedescendant');

            if (shown.length > 0) {
                shown.forEach((item, idx) => {
                    // Build result DOM via createElement/textContent/isSafeUrl (never innerHTML) to prevent XSS.
                    const link = document.createElement('a');
                    link.id = `search-opt-${idx}`;
                    link.className = 'search-item';
                    link.setAttribute('role', 'option');
                    link.setAttribute('aria-selected', 'false');
                    link.setAttribute('href', isSafeUrl(item.url) ? item.url : '#');

                    const main = document.createElement('span');
                    main.className = 'search-item-main';

                    const title = document.createElement('span');
                    title.className = 'search-item-title';
                    title.textContent = item.name || '';
                    main.appendChild(title);

                    if (item.meta) {
                        const sub = document.createElement('span');
                        sub.className = 'search-item-sub';
                        sub.textContent = item.meta;
                        main.appendChild(sub);
                    }

                    const badge = document.createElement('span');
                    badge.className = 'search-item-meta';
                    badge.textContent = (item.type || '').toUpperCase();

                    link.append(main, badge);
                    fragment.appendChild(link);
                });

                if (allMatches.length > MAX_SEARCH_RESULTS) {
                    const overflowNote = document.createElement('div');
                    overflowNote.className = 'search-overflow-note';
                    overflowNote.textContent = `Showing ${MAX_SEARCH_RESULTS} of ${allMatches.length} matches — keep typing to narrow results`;
                    fragment.appendChild(overflowNote);
                }

                if (searchStatus) {
                    searchStatus.textContent = `${allMatches.length} result${allMatches.length === 1 ? '' : 's'} found. Showing top ${shown.length}.`;
                }
            } else {
                const emptyRow = document.createElement('div');
                emptyRow.className = 'search-item';
                const msg = document.createElement('span');
                msg.className = 'search-item-title';
                msg.textContent = `No results found for "${query}"`;
                emptyRow.appendChild(msg);
                fragment.appendChild(emptyRow);

                if (searchStatus) {
                    searchStatus.textContent = `No results found for ${query}.`;
                }
            }

            searchResults.replaceChildren(fragment);
            setExpanded(true);
        }

        async function runSearchQuery() {
            const query = searchInput.value.toLowerCase().trim();
            if (query.length < 2) {
                setExpanded(false);
                if (searchStatus) searchStatus.textContent = '';
                return;
            }
            const index = await ensureIndexLoaded();
            // Discard stale async results if the user changed the query while fetching.
            if (searchInput.value.toLowerCase().trim() !== query) return;

            const matches = index.filter((item) => {
                return (
                    (item.name && item.name.toLowerCase().includes(query)) ||
                    (item.club && item.club.toLowerCase().includes(query)) ||
                    (item.meta && item.meta.toLowerCase().includes(query))
                );
            });
            renderResults(matches, query);
        }

        // Preload index on first focus; drive live ARIA combobox filtering on input.
        searchInput.addEventListener('focus', () => {
            void ensureIndexLoaded();
        }, { once: true });

        searchInput.addEventListener('input', () => {
            void runSearchQuery();
        });

        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (searchResults.classList.contains('active')) {
                    e.preventDefault();
                    setExpanded(false);
                }
                return;
            }
            if (!searchResults.classList.contains('active')) return;
            const options = searchResults.querySelectorAll('[role="option"]');
            if (options.length === 0) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                updateActiveOption((activeOptionIndex + 1) % options.length);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                updateActiveOption(activeOptionIndex <= 0 ? options.length - 1 : activeOptionIndex - 1);
            } else if (e.key === 'Enter' && activeOptionIndex >= 0 && options[activeOptionIndex]) {
                e.preventDefault();
                options[activeOptionIndex].click();
            }
        });

        document.addEventListener('click', (e) => {
            if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
                setExpanded(false);
            }
        });
    }

    /**
     * Binds `[data-filter-target]` inputs to filter child `[data-filter-item]` cards,
     * hide mid-list `[data-hide-on-filter]` ad slots while searching, and update `[data-filter-empty]`.
     */
    function initPageFilters() {
        const filterInputs = document.querySelectorAll('[data-filter-target]');
        filterInputs.forEach((input) => {
            const targetId = input.getAttribute('data-filter-target');
            const container = targetId ? document.getElementById(targetId) : null;
            if (!container) return;

            const itemSelector = input.getAttribute('data-filter-item') || '.team-card';
            const emptyId = input.getAttribute('data-filter-empty');
            const emptyEl = emptyId ? document.getElementById(emptyId) : null;

            const applyFilter = () => {
                const query = input.value.toLowerCase().trim();
                const items = container.querySelectorAll(itemSelector);
                let visibleCount = 0;

                items.forEach((item) => {
                    const sourceText = item.getAttribute('data-search') || item.textContent || '';
                    const isMatch = !query || sourceText.toLowerCase().includes(query);
                    item.hidden = !isMatch;
                    item.style.display = isMatch ? '' : 'none';
                    if (isMatch) visibleCount++;
                });

                container.querySelectorAll('[data-hide-on-filter]').forEach((slot) => {
                    slot.hidden = Boolean(query);
                });

                if (emptyEl) {
                    if (visibleCount === 0 && items.length > 0) {
                        emptyEl.hidden = false;
                        emptyEl.textContent = query
                            ? `No matching results for "${input.value.trim()}".`
                            : 'No matching items found.';
                    } else {
                        emptyEl.hidden = true;
                        emptyEl.textContent = '';
                    }
                }
            };

            input.addEventListener('input', applyFilter);
        });
    }

    /**
     * Initializes manual AdSense `<ins class="adsbygoogle">` slots cleanly without inline script blocks.
     * Eager slots push on DOMContentLoaded; `[data-ad-lazy="true"]` slots wait for IntersectionObserver (600px margin).
     */
    function initAdSlots() {
        const slots = document.querySelectorAll('ins.adsbygoogle[data-ad-slot]');
        if (slots.length === 0) return;

        const pushSlot = (el) => {
            if (el.dataset.adPushed === 'true') return;
            el.dataset.adPushed = 'true';
            try {
                (window.adsbygoogle = window.adsbygoogle || []).push({});
            } catch {
                // Ignore AdSense push errors when blocked or offline
            }
        };

        const lazySlots = [];
        slots.forEach((el) => {
            if (el.getAttribute('data-ad-lazy') === 'true') {
                lazySlots.push(el);
            } else {
                pushSlot(el);
            }
        });

        if (lazySlots.length === 0) return;

        if (typeof IntersectionObserver === 'undefined') {
            lazySlots.forEach(pushSlot);
            return;
        }

        const observer = new IntersectionObserver(
            (entries, obs) => {
                entries.forEach((entry) => {
                    if (!entry.isIntersecting) return;
                    pushSlot(entry.target);
                    obs.unobserve(entry.target);
                });
            },
            { rootMargin: '600px 0px' }
        );

        lazySlots.forEach((el) => observer.observe(el));
    }

    document.addEventListener('DOMContentLoaded', () => {
        initGlobalSearch();
        initPageFilters();
        initAdSlots();
    });
})();
