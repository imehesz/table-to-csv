(() => {
  'use strict';

  if (window.__t2cContentScriptLoaded) return;
  window.__t2cContentScriptLoaded = true;

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);
  const STORAGE_KEYS = {
    SHOW_BUTTON: 'showOnPageButton',
    INCLUDE_BOM: 'includeBom',
  };

  let enabled = true;
  let includeBom = true;
  let activeTable = null;
  let hideTimer = null;
  let successTimer = null;
  let rafId = null;
  let buttonEl = null;

  function loadSettings() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get([STORAGE_KEYS.SHOW_BUTTON, STORAGE_KEYS.INCLUDE_BOM], (res) => {
          if (chrome.runtime && chrome.runtime.lastError) return;
          if (typeof res[STORAGE_KEYS.SHOW_BUTTON] === 'boolean') {
            enabled = res[STORAGE_KEYS.SHOW_BUTTON];
          }
          if (typeof res[STORAGE_KEYS.INCLUDE_BOM] === 'boolean') {
            includeBom = res[STORAGE_KEYS.INCLUDE_BOM];
          }
          if (!enabled) hideButtonImmediate();
        });

        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName !== 'local') return;
          if (changes[STORAGE_KEYS.SHOW_BUTTON]) {
            enabled = changes[STORAGE_KEYS.SHOW_BUTTON].newValue !== false;
            if (!enabled) hideButtonImmediate();
          }
          if (changes[STORAGE_KEYS.INCLUDE_BOM]) {
            includeBom = changes[STORAGE_KEYS.INCLUDE_BOM].newValue !== false;
          }
        });
      }
    } catch (_) {
      // Keep defaults if storage is unavailable.
    }
  }

  function isHidden(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden) return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    const style = window.getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden';
  }

  function extractCleanText(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }
    if (SKIP_TAGS.has(node.tagName) || isHidden(node)) {
      return '';
    }
    if (node.tagName === 'BR') {
      return ' ';
    }
    let out = '';
    for (const child of node.childNodes) {
      out += extractCleanText(child);
    }
    return out;
  }

  function normalizeText(text) {
    return text.replace(/\s+/g, ' ').trim();
  }

  function escapeCsvField(value) {
    const str = value == null ? '' : String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function buildMatrix(table) {
    const ownRows = Array.from(table.rows).filter((tr) => tr.closest('table') === table);
    const grid = [];
    let maxCols = 0;

    for (let r = 0; r < ownRows.length; r++) {
      if (!grid[r]) grid[r] = [];
      const cells = Array.from(ownRows[r].cells).filter((cell) => cell.closest('table') === table);
      let c = 0;

      for (const cell of cells) {
        while (grid[r][c] !== undefined) c++;

        const text = normalizeText(extractCleanText(cell));
        const rawColspan = parseInt(cell.getAttribute('colspan') || '1', 10);
        const rawRowspan = parseInt(cell.getAttribute('rowspan') || '1', 10);
        const colspan = Number.isFinite(rawColspan) && rawColspan > 0 ? Math.min(rawColspan, 200) : 1;
        const rowspan = Number.isFinite(rawRowspan) && rawRowspan > 0 ? Math.min(rawRowspan, 500) : 1;

        for (let dr = 0; dr < rowspan; dr++) {
          const targetRow = r + dr;
          if (!grid[targetRow]) grid[targetRow] = [];
          for (let dc = 0; dc < colspan; dc++) {
            const targetCol = c + dc;
            if (grid[targetRow][targetCol] === undefined) {
              grid[targetRow][targetCol] = text;
            }
          }
        }
        c += colspan;
        if (c > maxCols) maxCols = c;
      }
    }

    return { grid, rowCount: grid.length, colCount: maxCols, rawRowCount: ownRows.length };
  }

  function isNonTrivialTable(table) {
    if (!table || table.tagName !== 'TABLE') return false;
    if (isHidden(table)) return false;

    const role = (table.getAttribute('role') || '').toLowerCase();
    if (role === 'presentation' || role === 'none') return false;

    const rect = table.getBoundingClientRect();
    if (rect.width < 60 || rect.height < 32) return false;

    const ownRows = Array.from(table.rows).filter((tr) => tr.closest('table') === table);
    if (ownRows.length < 1) return false;

    const hasHeader = Boolean(table.querySelector('thead, th'));
    if (ownRows.length === 1 && !hasHeader) return false;

    let maxCols = 0;
    let nonEmptyCells = 0;
    for (let r = 0; r < Math.min(ownRows.length, 6); r++) {
      const cells = Array.from(ownRows[r].cells).filter((c) => c.closest('table') === table);
      const colSpanSum = cells.reduce((sum, cell) => {
        const span = parseInt(cell.getAttribute('colspan') || '1', 10);
        return sum + (Number.isFinite(span) && span > 0 ? span : 1);
      }, 0);
      if (colSpanSum > maxCols) maxCols = colSpanSum;
      for (const cell of cells) {
        if (normalizeText(extractCleanText(cell)).length > 0) nonEmptyCells++;
      }
    }

    if (maxCols < 2 || nonEmptyCells < 2) return false;
    if (ownRows.length <= 2 && maxCols === 1 && !hasHeader) return false;
    return true;
  }

  function extractTableCsv(table, withBom) {
    const { grid, colCount } = buildMatrix(table);
    const lines = grid.map((row) => {
      const line = [];
      for (let c = 0; c < colCount; c++) {
        line.push(escapeCsvField(row && row[c] !== undefined ? row[c] : ''));
      }
      return line.join(',');
    });
    const csvBody = lines.join('\r\n');
    return withBom ? `\uFEFF${csvBody}` : csvBody;
  }

  function sanitizeFilenamePart(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
  }

  function buildFilename(tableIndex) {
    let base = sanitizeFilenamePart(document.title);
    if (!base) {
      base = sanitizeFilenamePart(location.hostname.replace(/^www\./, '')) || 'page';
    }
    const now = new Date();
    const dateStr = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    return `${base}-table-${tableIndex + 1}-${dateStr}.csv`;
  }

  function downloadCsv(csvContent, filename) {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function setButtonDefaultContent(btn) {
    btn.classList.remove('t2c-success');
    btn.innerHTML = '';
    const label = document.createElement('span');
    label.textContent = 'CSV';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '2');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    icon.classList.add('t2c-icon');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10');
    icon.appendChild(path);
    btn.appendChild(label);
    btn.appendChild(icon);
  }

  function setButtonSuccessContent(btn) {
    btn.classList.add('t2c-success');
    btn.innerHTML = '';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '2.2');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    icon.classList.add('t2c-icon');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M3.2 8.5 6.4 11.7 12.8 4.8');
    icon.appendChild(path);
    const label = document.createElement('span');
    label.textContent = 'Downloaded!';
    btn.appendChild(icon);
    btn.appendChild(label);
  }

  function ensureButton() {
    if (buttonEl && document.documentElement.contains(buttonEl)) return buttonEl;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 't2c-floating-btn';
    btn.title = 'Export table to CSV';
    btn.setAttribute('aria-label', 'Export table to CSV');
    setButtonDefaultContent(btn);

    btn.addEventListener('pointerenter', () => {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    });

    btn.addEventListener('pointerleave', () => {
      scheduleHide();
    });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!activeTable || !document.contains(activeTable)) return;

      const tables = Array.from(document.querySelectorAll('table'));
      const idx = Math.max(0, tables.indexOf(activeTable));
      const csv = extractTableCsv(activeTable, includeBom);
      downloadCsv(csv, buildFilename(idx));

      if (successTimer) clearTimeout(successTimer);
      setButtonSuccessContent(btn);
      positionButton();

      successTimer = setTimeout(() => {
        setButtonDefaultContent(btn);
        positionButton();
        successTimer = null;
      }, 1500);
    });

    document.documentElement.appendChild(btn);
    buttonEl = btn;
    return btn;
  }

  function positionButton() {
    if (!enabled || !activeTable || !document.contains(activeTable)) {
      hideButtonImmediate();
      return;
    }

    const rect = activeTable.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (rect.width === 0 || rect.height === 0 || rect.bottom < 8 || rect.top > vh - 8 || rect.right < 8 || rect.left > vw - 8) {
      hideButtonImmediate();
      return;
    }

    const btn = ensureButton();
    const btnWidth = btn.offsetWidth || 62;
    const btnHeight = btn.offsetHeight || 24;
    const margin = 8;

    const top = Math.min(Math.max(rect.top + 6, margin), Math.max(margin, rect.bottom - btnHeight - 6));
    const clampedTop = Math.min(Math.max(top, margin), vh - btnHeight - margin);
    const rightEdge = Math.min(rect.right - 6, vw - margin);
    const left = Math.max(Math.max(rect.left + 6, margin), rightEdge - btnWidth);

    btn.style.setProperty('transform', `translate3d(${Math.round(left)}px, ${Math.round(clampedTop)}px, 0)`, 'important');
    btn.classList.add('t2c-visible');
  }

  function scheduleHide() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      hideButtonImmediate();
    }, 120);
  }

  function hideButtonImmediate() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    activeTable = null;
    if (buttonEl) {
      buttonEl.classList.remove('t2c-visible');
    }
  }

  function handlePointerMove(e) {
    if (!enabled) return;
    const target = e.target;
    if (!target || target.nodeType !== 1) return;

    if (buttonEl && (target === buttonEl || buttonEl.contains(target))) {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      return;
    }

    const table = target.closest('table');
    if (table && isNonTrivialTable(table)) {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      if (activeTable !== table) {
        activeTable = table;
        if (successTimer) {
          clearTimeout(successTimer);
          successTimer = null;
          if (buttonEl) setButtonDefaultContent(buttonEl);
        }
      }
      schedulePosition();
    } else if (activeTable) {
      scheduleHide();
    }
  }

  function schedulePosition() {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      positionButton();
    });
  }

  loadSettings();

  document.addEventListener('pointermove', handlePointerMove, { passive: true });
  document.addEventListener('scroll', () => {
    if (activeTable) schedulePosition();
  }, { capture: true, passive: true });
  window.addEventListener('resize', () => {
    if (activeTable) schedulePosition();
  }, { passive: true });
})();
