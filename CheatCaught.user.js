// ==UserScript==
// @name         Chess.com Live Archive Ban Scanner
// @namespace    http://tampermonkey.net/
// @version      2.7
// @description  Crawls chess.com game archives page-by-page handling Single Page Application (SPA) dynamic table re-renders with a resizable results view.
// @author       You
// @match        https://www.chess.com/games/archive/*
// @match        https://www.chess.com/member/*/games*
// @grant        GM_setValue
// @grant        GM_getValue
// ==/UserScript==

(function() {
    'use strict';

    let isScannerOn = GM_getValue('chess_ban_power_state', false);
    let foundBannedMap = new Map(Object.entries(GM_getValue('chess_ban_map', {})));

    let activeScanPage = -1;
    let isProcessing = false;
    let scanTimer = null;
    let nextPageTimer = null;

    function getURLPage() {
        const urlParams = new URLSearchParams(window.location.search);
        const parsed = parseInt(urlParams.get('page') || '1', 10);
        return Number.isNaN(parsed) || parsed < 1 ? 1 : parsed;
    }

    let startPage = GM_getValue('chess_ban_start_page', getURLPage());
    let endPage = GM_getValue('chess_ban_end_page', 50);

    function clearPendingTimers() {
        if (scanTimer) {
            clearTimeout(scanTimer);
            scanTimer = null;
        }
        if (nextPageTimer) {
            clearTimeout(nextPageTimer);
            nextPageTimer = null;
        }
    }

    function init() {
        if (document.getElementById('chess-ban-scanner-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'chess-ban-scanner-panel';
        panel.style.cssText = `
            position: fixed;
            top: 80px;
            right: 20px;
            width: 350px;
            background: #262421;
            color: #bababa;
            border-radius: 8px;
            box-shadow: 0 8px 24px rgba(0,0,0,0.6);
            z-index: 999999;
            display: flex;
            flex-direction: column;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13px;
            border: 1px solid #383633;
            overflow: hidden;
        `;

        panel.innerHTML = `
            <div id="chess-ban-header" style="background: #1f1d1a; padding: 12px; font-weight: bold; border-bottom: 1px solid #383633; display: flex; justify-content: space-between; align-items: center; color: #fff; cursor: move; user-select: none;">
                <div style="display: flex; align-items: center; gap: 8px;">
                    <span>Live Ban Crawler</span>
                    <span id="chess-ban-status-badge" style="font-size: 10px; padding: 2px 6px; border-radius: 10px; font-weight: normal; background: ${isScannerOn ? '#81b64c' : '#555'}; color: #fff;">
                        ${isScannerOn ? 'ON' : 'OFF'}
                    </span>
                </div>
                <button id="chess-ban-close-btn" style="background: none; border: none; color: #888; cursor: pointer; font-size: 16px;">&times;</button>
            </div>
            <div style="padding: 10px 12px; border-bottom: 1px solid #383633; background: #211f1c; display: flex; gap: 6px; align-items: center; font-size: 11px;">
                <label style="color:#aaa;">From:</label>
                <input type="number" id="chess-ban-start-input" value="${startPage}" min="1" style="width: 45px; background: #161512; border: 1px solid #383633; color: #fff; padding: 3px; border-radius: 4px; text-align: center;" />
                <label style="color:#aaa;">To:</label>
                <input type="number" id="chess-ban-end-input" value="${endPage}" min="1" style="width: 45px; background: #161512; border: 1px solid #383633; color: #fff; padding: 3px; border-radius: 4px; text-align: center;" />
                <span id="chess-ban-counter" style="color:#888; margin-left:auto;">Found: ${foundBannedMap.size}</span>
            </div>
            <div style="padding: 12px; border-bottom: 1px solid #383633; display: flex; gap: 8px; align-items: center;">
                <button id="chess-ban-toggle-btn" style="background: ${isScannerOn ? '#cc3333' : '#81b64c'}; color: #fff; border: none; padding: 6px 12px; border-radius: 4px; font-weight: bold; cursor: pointer; flex: 1;">
                    ${isScannerOn ? 'Turn OFF' : 'Turn ON'}
                </button>
                <button id="chess-ban-clear-btn" style="background: #363431; color: #ccc; border: none; padding: 6px 10px; border-radius: 4px; cursor: pointer;" title="Reset list">Reset</button>
                <button id="chess-ban-copy-btn" style="background: #363431; color: #ccc; border: none; padding: 6px 10px; border-radius: 4px; cursor: pointer; ${foundBannedMap.size === 0 ? 'display:none;' : ''}">Copy</button>
            </div>
            <div id="chess-ban-status" style="padding: 8px 12px; font-size: 11px; color: #888; background: #211f1c; border-bottom: 1px solid #383633;">
                ${isScannerOn ? 'Scanner active. Waiting for archive rows to settle...' : 'Scanner OFF. Set range and turn ON.'}
            </div>
            <div id="chess-ban-list" style="padding: 8px 12px; overflow-y: auto; flex: 1; min-height: 150px; max-height: 60vh; resize: vertical;">
                ${renderListHtml()}
            </div>
        `;

        document.body.appendChild(panel);
        makeDraggable(panel, document.getElementById('chess-ban-header'));

        document.getElementById('chess-ban-toggle-btn').addEventListener('click', togglePowerState);
        document.getElementById('chess-ban-clear-btn').addEventListener('click', clearData);
        document.getElementById('chess-ban-close-btn').addEventListener('click', () => {
            clearPendingTimers();
            panel.remove();
        });
        document.getElementById('chess-ban-copy-btn').addEventListener('click', copyResultsToClipboard);

        document.getElementById('chess-ban-start-input').addEventListener('change', (e) => {
            startPage = Math.max(1, parseInt(e.target.value, 10) || 1);
            e.target.value = startPage;
            GM_setValue('chess_ban_start_page', startPage);
        });
        document.getElementById('chess-ban-end-input').addEventListener('change', (e) => {
            endPage = Math.max(1, parseInt(e.target.value, 10) || 50);
            e.target.value = endPage;
            GM_setValue('chess_ban_end_page', endPage);
        });

        setupSPAObserver();

        if (isScannerOn) {
            scheduleScanCheck(400);
        }
    }

    function makeDraggable(element, handle) {
        let posX = 0, posY = 0, mouseX = 0, mouseY = 0;
        handle.onmousedown = (e) => {
            e.preventDefault();
            mouseX = e.clientX;
            mouseY = e.clientY;
            document.onmouseup = () => { document.onmouseup = null; document.onmousemove = null; };
            document.onmousemove = (e) => {
                e.preventDefault();
                posX = mouseX - e.clientX;
                posY = mouseY - e.clientY;
                mouseX = e.clientX;
                mouseY = e.clientY;
                element.style.right = 'auto';
                element.style.top = (element.offsetTop - posY) + "px";
                element.style.left = (element.offsetLeft - posX) + "px";
            };
        };
    }

    function togglePowerState() {
        isScannerOn = !isScannerOn;
        GM_setValue('chess_ban_power_state', isScannerOn);

        const btn = document.getElementById('chess-ban-toggle-btn');
        const badge = document.getElementById('chess-ban-status-badge');
        const statusDiv = document.getElementById('chess-ban-status');

        if (isScannerOn) {
            btn.style.backgroundColor = '#cc3333';
            btn.textContent = 'Turn OFF';
            badge.style.backgroundColor = '#81b64c';
            badge.textContent = 'ON';
            statusDiv.textContent = 'Scanner enabled! Waiting for page rows...';
            activeScanPage = -1;
            isProcessing = false;
            scheduleScanCheck(250);
        } else {
            clearPendingTimers();
            isProcessing = false;
            btn.style.backgroundColor = '#81b64c';
            btn.textContent = 'Turn ON';
            badge.style.backgroundColor = '#555';
            badge.textContent = 'OFF';
            statusDiv.textContent = 'Scanner turned OFF.';
        }
    }

    function clearData() {
        clearPendingTimers();
        foundBannedMap.clear();
        isScannerOn = false;
        activeScanPage = -1;
        isProcessing = false;

        GM_setValue('chess_ban_map', {});
        GM_setValue('chess_ban_power_state', false);

        document.getElementById('chess-ban-list').innerHTML = '<div style="color: #666; text-align: center; padding: 20px;">List reset.</div>';
        document.getElementById('chess-ban-toggle-btn').style.backgroundColor = '#81b64c';
        document.getElementById('chess-ban-toggle-btn').textContent = 'Turn ON';
        document.getElementById('chess-ban-status-badge').style.backgroundColor = '#555';
        document.getElementById('chess-ban-status-badge').textContent = 'OFF';
        document.getElementById('chess-ban-counter').textContent = 'Found: 0';
        document.getElementById('chess-ban-copy-btn').style.display = 'none';
        document.getElementById('chess-ban-status').textContent = 'Data reset.';
    }

    function renderListHtml() {
        if (foundBannedMap.size === 0) {
            return '<div style="color: #666; text-align: center; padding: 20px;">No banned players found yet.</div>';
        }
        let html = '';
        for (let [username, data] of foundBannedMap.entries()) {
            html += `
                <div style="padding: 8px 0; border-bottom: 1px solid #363431; display: flex; justify-content: space-between; align-items: center;">
                    <div style="display: flex; align-items: center; gap: 8px; overflow: hidden;">
                        ${data.flagHtml}
                        <a href="${data.profileUrl}" target="_blank" style="color: #81b64c; text-decoration: none; font-weight: bold; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px;">${username}</a>
                    </div>
                    <span style="font-size: 10px; background: #363431; padding: 2px 6px; border-radius: 3px; color: #aaa; flex-shrink: 0;">P.${data.pageNumber}</span>
                </div>
            `;
        }
        return html;
    }

    function scheduleScanCheck(delayMs = 300) {
        if (!isScannerOn || isProcessing) return;
        if (scanTimer) clearTimeout(scanTimer);
        scanTimer = setTimeout(() => {
            scanTimer = null;
            triggerScanLoop();
        }, delayMs);
    }

    function setupSPAObserver() {
        const observer = new MutationObserver(() => {
            if (isScannerOn && !isProcessing) {
                const currentPage = getURLPage();
                if (currentPage !== activeScanPage) {
                    scheduleScanCheck(350);
                }
            }
        });

        observer.observe(document.body, { childList: true, subtree: true });

        setInterval(() => {
            if (isScannerOn && !isProcessing) {
                const currentPage = getURLPage();
                if (currentPage !== activeScanPage) {
                    scheduleScanCheck(250);
                }
            }
        }, 1000);
    }

    function getTableFingerprint() {
        const rows = document.querySelectorAll('table tr, .archive-games-table-row, [data-test-element="archive-game-row"]');
        const banIcons = document.querySelectorAll('img[alt="Closed: Fair Play"]').length;
        return `${rows.length}:${banIcons}`;
    }

    function waitForStableRows(currentPage, onReady, elapsedMs = 0, lastFingerprint = '', stableTicks = 0) {
        if (!isScannerOn) {
            isProcessing = false;
            return;
        }

        const statusDiv = document.getElementById('chess-ban-status');
        const fingerprint = getTableFingerprint();
        const hasRows = !fingerprint.startsWith('0:');

        if (hasRows && fingerprint === lastFingerprint) {
            stableTicks += 1;
        } else {
            stableTicks = 0;
        }

        // Wait until rows exist and stay unchanged across two checks (~900ms total), or up to 6500ms max
        if ((hasRows && stableTicks >= 2) || elapsedMs >= 6500) {
            onReady();
            return;
        }

        if (statusDiv) {
            statusDiv.textContent = `Page ${currentPage}: waiting for rows to finish rendering (${(elapsedMs / 1000).toFixed(1)}s)...`;
        }

        scanTimer = setTimeout(() => {
            waitForStableRows(currentPage, onReady, elapsedMs + 450, fingerprint, stableTicks);
        }, 450);
    }

    function harvestCurrentPage(currentPage) {
        const bannedImages = document.querySelectorAll('img[alt="Closed: Fair Play"]');
        let newBansCount = 0;

        bannedImages.forEach(img => {
            const userBlock = img.closest('.cc-user-block-component') || img.parentElement;
            if (!userBlock) return;

            const usernameEl = userBlock.querySelector('[data-test-element="user-tagline-username"]') ||
                               userBlock.querySelector('.cc-user-username-component');
            if (!usernameEl) return;

            const username = usernameEl.textContent.trim();
            if (!username) return;

            if (!foundBannedMap.has(username)) {
                const profileUrl = `https://www.chess.com/member/${encodeURIComponent(username)}`;
                const flagEl = userBlock.querySelector('.cc-country-flag-component');
                const flagHtml = flagEl ? flagEl.outerHTML : '<span style="color:#666; font-size:10px;">[No Flag]</span>';

                foundBannedMap.set(username, { profileUrl, flagHtml, pageNumber: currentPage });
                newBansCount++;
            }
        });

        GM_setValue('chess_ban_map', Object.fromEntries(foundBannedMap));
        document.getElementById('chess-ban-list').innerHTML = renderListHtml();
        document.getElementById('chess-ban-counter').textContent = `Found: ${foundBannedMap.size}`;
        if (foundBannedMap.size > 0) {
            document.getElementById('chess-ban-copy-btn').style.display = 'block';
        }

        return newBansCount;
    }

    function triggerScanLoop() {
        if (!isScannerOn || isProcessing) return;

        const currentPage = getURLPage();
        if (currentPage === activeScanPage) return;

        isProcessing = true;
        activeScanPage = currentPage;

        const statusDiv = document.getElementById('chess-ban-status');

        if (currentPage > endPage) {
            stopScanner(`Reached end page limit (${endPage}). Scanner stopped.`);
            isProcessing = false;
            return;
        }

        if (statusDiv) {
            statusDiv.textContent = `Scanning page ${currentPage} (Target: ${endPage})...`;
        }

        waitForStableRows(currentPage, () => {
            if (!isScannerOn) {
                isProcessing = false;
                return;
            }

            // Extra 600ms grace period after row count stabilizes so badges/usernames settle
            scanTimer = setTimeout(() => {
                if (!isScannerOn) {
                    isProcessing = false;
                    return;
                }

                const newBansCount = harvestCurrentPage(currentPage);

                if (currentPage >= endPage) {
                    stopScanner(`Finished scanning page ${currentPage} (End boundary reached).`);
                    isProcessing = false;
                    return;
                }

                if (statusDiv) {
                    statusDiv.textContent = `Page ${currentPage} harvested (+${newBansCount} bans). Moving to page ${currentPage + 1}...`;
                }

                nextPageTimer = setTimeout(() => {
                    if (!isScannerOn) {
                        isProcessing = false;
                        return;
                    }

                    const nextButton = document.querySelector('button[aria-label="Next Page"]') ||
                                       document.querySelector('a[aria-label="Next Page"]') ||
                                       document.querySelector('.pagination-next') ||
                                       document.querySelector('button.icon-font-chess.angle-right') ||
                                       document.querySelector('a.pagination-item.next') ||
                                       document.querySelector('.ui_pagination-item-component[aria-label="Next Page"]');

                    isProcessing = false;

                    if (nextButton && !nextButton.disabled && !nextButton.classList.contains('disabled')) {
                        nextButton.click();
                    } else {
                        const nextUrl = new URL(window.location.href);
                        nextUrl.searchParams.set('page', currentPage + 1);
                        window.location.assign(nextUrl.toString());
                    }
                }, 1400);
            }, 600);
        });
    }

    function stopScanner(message) {
        clearPendingTimers();
        isScannerOn = false;
        GM_setValue('chess_ban_power_state', false);
        const statusDiv = document.getElementById('chess-ban-status');
        if (statusDiv) {
            statusDiv.textContent = message;
            document.getElementById('chess-ban-toggle-btn').style.backgroundColor = '#81b64c';
            document.getElementById('chess-ban-toggle-btn').textContent = 'Turn ON';
            document.getElementById('chess-ban-status-badge').style.backgroundColor = '#555';
            document.getElementById('chess-ban-status-badge').textContent = 'OFF';
        }
    }

    function copyResultsToClipboard() {
        const links = Array.from(foundBannedMap.values()).map(data => data.profileUrl).join('\n');
        navigator.clipboard.writeText(links).then(() => {
            const copyBtn = document.getElementById('chess-ban-copy-btn');
            copyBtn.textContent = 'Copied!';
            setTimeout(() => copyBtn.textContent = 'Copy', 2000);
        });
    }

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();