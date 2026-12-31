const STORAGE_KEYS = {
  SHOW_BUTTON: 'showOnPageButton',
  INCLUDE_BOM: 'includeBom',
};
const HIGHLIGHT_OUTLINE = '3px solid #2563eb';
const HIGHLIGHT_BG = 'rgba(37, 99, 235, 0.07)';

const state = {
  tabId: null,
  tabTitle: '',
  tabUrl: '',
  tables: [],
  showAll: false,
  includeBom: true,
  showOnPageButton: true,
};

const showAllToggle = document.getElementById('showAllToggle');
const bomToggle = document.getElementById('bomToggle');
const onPageToggle = document.getElementById('onPageToggle');
const tableCountBadge = document.getElementById('tableCountBadge');
const statusMessage = document.getElementById('statusMessage');
const tableList = document.getElementById('tableList');
const footerInfo = document.getElementById('footerInfo');

function isRestrictedUrl(url) {
  if (!url) return true;
  return /^(chrome|chrome-extension|edge|about|devtools|view-source|moz-extension):/i.test(url)
    || /^https:\/\/chromewebstore\.google\.com\//i.test(url)
    || /^https:\/\/chrome\.google\.com\/webstore/i.test(url);
}

function loadPreferences() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get([STORAGE_KEYS.INCLUDE_BOM, STORAGE_KEYS.SHOW_BUTTON], (res) => {
          if (typeof res[STORAGE_KEYS.INCLUDE_BOM] === 'boolean') {
            state.includeBom = res[STORAGE_KEYS.INCLUDE_BOM];
          }
          if (typeof res[STORAGE_KEYS.SHOW_BUTTON] === 'boolean') {
            state.showOnPageButton = res[STORAGE_KEYS.SHOW_BUTTON];
          }
          bomToggle.checked = state.includeBom;
          onPageToggle.checked = state.showOnPageButton;
          resolve();
        });
        return;
      }
    } catch (_) {
      // Fallback below.
    }
    try {
      const savedBom = localStorage.getItem(STORAGE_KEYS.INCLUDE_BOM);
      if (savedBom !== null) state.includeBom = savedBom === 'true';
      const savedBtn = localStorage.getItem(STORAGE_KEYS.SHOW_BUTTON);
      if (savedBtn !== null) state.showOnPageButton = savedBtn === 'true';
    } catch (_) {
      // Ignore storage errors.
    }
    bomToggle.checked = state.includeBom;
    onPageToggle.checked = state.showOnPageButton;
    resolve();
  });
}

function savePreference(key, value) {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ [key]: value });
      return;
    }
  } catch (_) {
    // Fallback below.
  }
  try {
    localStorage.setItem(key, String(value));
  } catch (_) {
    // Ignore storage errors.
  }
}

/**
 * Injected read-only scanner executed inside the active tab.
 * Returns metadata for every <table> element in DOM order.
 */
function scanTablesInPage() {
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);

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

  function getOwnRows(table) {
    const rows = [];
    for (const tr of table.rows) {
      if (tr.closest('table') === table) {
        rows.push(tr);
      }
    }
    return rows;
  }

  function getOwnCells(tr, table) {
    const cells = [];
    for (const cell of tr.cells) {
      if (cell.closest('table') === table) {
        cells.push(cell);
      }
    }
    return cells;
  }

  function buildMatrix(table) {
    const ownRows = getOwnRows(table);
    const grid = [];
    let maxCols = 0;

    for (let r = 0; r < ownRows.length; r++) {
      if (!grid[r]) grid[r] = [];
      const cells = getOwnCells(ownRows[r], table);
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

  const allTables = Array.from(document.querySelectorAll('table'));
  return allTables.map((table, index) => {
    const { grid, rowCount, colCount, rawRowCount } = buildMatrix(table);
    const nonEmptyCells = grid.reduce(
      (sum, row) => sum + (row ? row.filter((v) => v && v.length > 0).length : 0),
      0
    );

    const role = (table.getAttribute('role') || '').toLowerCase();
    const isPresentation = role === 'presentation' || role === 'none';
    const hasHeader = Boolean(table.querySelector('thead, th'));
    const hasSingleCellOrEmpty = rowCount === 0 || colCount === 0 || (rawRowCount <= 1 && colCount <= 1) || nonEmptyCells <= 1;
    const isLikelyLayout = isPresentation || (rowCount === 1 && !hasHeader && colCount <= 2) || (colCount === 1 && !hasHeader && rowCount <= 2);
    const isHiddenTable = isHidden(table);
    const skipped = hasSingleCellOrEmpty || isLikelyLayout || isHiddenTable;

    let preview = '';
    const firstNonEmptyRow = grid.find((row) => row && row.some((v) => v && v.length > 0));
    if (firstNonEmptyRow) {
      const sample = firstNonEmptyRow.filter((v) => v && v.length > 0).slice(0, 4);
      preview = sample.join(' | ');
      if (preview.length > 90) {
        preview = preview.slice(0, 87) + '…';
      }
    }

    return {
      index,
      rowCount,
      colCount,
      nonEmptyCells,
      preview: preview || '(empty)',
      skipped,
      skipReason: isHiddenTable
        ? 'hidden'
        : isPresentation
          ? 'layout'
          : hasSingleCellOrEmpty
            ? 'empty/1-cell'
            : isLikelyLayout
              ? 'layout'
              : '',
    };
  });
}

/**
 * Injected CSV extractor executed on demand when copying or downloading.
 */
function extractTableCsvInPage(tableIndex, includeBom) {
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);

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

  const tables = document.querySelectorAll('table');
  const table = tables[tableIndex];
  if (!table) {
    return { error: 'Table no longer exists on the page. Reopen the popup to rescan.' };
  }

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

  const lines = grid.map((row) => {
    const line = [];
    for (let c = 0; c < maxCols; c++) {
      line.push(escapeCsvField(row && row[c] !== undefined ? row[c] : ''));
    }
    return line.join(',');
  });

  const csvBody = lines.join('\r\n');
  return {
    csv: includeBom ? `\uFEFF${csvBody}` : csvBody,
    rowCount: grid.length,
    colCount: maxCols,
  };
}

/**
 * Injected highlighter that outlines a table and scrolls it into view.
 */
function highlightTableInPage(tableIndex, outlineStyle, bgStyle) {
  const STATE_KEY = '__tableToCsvHighlight';

  if (window[STATE_KEY] && window[STATE_KEY].el) {
    const prev = window[STATE_KEY];
    prev.el.style.outline = prev.outline;
    prev.el.style.outlineOffset = prev.outlineOffset;
    prev.el.style.backgroundColor = prev.backgroundColor;
    if (prev.timer) clearTimeout(prev.timer);
    window[STATE_KEY] = null;
  }

  if (tableIndex === null || tableIndex === undefined) {
    return;
  }

  const table = document.querySelectorAll('table')[tableIndex];
  if (!table) return;

  const saved = {
    el: table,
    outline: table.style.outline,
    outlineOffset: table.style.outlineOffset,
    backgroundColor: table.style.backgroundColor,
    timer: null,
  };

  table.style.outline = outlineStyle;
  table.style.outlineOffset = '2px';
  table.style.backgroundColor = bgStyle;
  table.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });

  // Safety cleanup in case popup closes abruptly before mouseleave fires.
  saved.timer = setTimeout(() => {
    if (window[STATE_KEY] && window[STATE_KEY].el === table) {
      table.style.outline = saved.outline;
      table.style.outlineOffset = saved.outlineOffset;
      table.style.backgroundColor = saved.backgroundColor;
      window[STATE_KEY] = null;
    }
  }, 8000);

  window[STATE_KEY] = saved;
}

function sendHighlight(tableIndex) {
  if (state.tabId === null) return;
  chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    func: highlightTableInPage,
    args: [tableIndex, HIGHLIGHT_OUTLINE, HIGHLIGHT_BG],
  }).catch(() => {});
}

function sanitizeFilenamePart(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function buildFilename(tableIndex) {
  let base = sanitizeFilenamePart(state.tabTitle);
  if (!base && state.tabUrl) {
    try {
      base = sanitizeFilenamePart(new URL(state.tabUrl).hostname.replace(/^www\./, ''));
    } catch (_) {
      base = 'page';
    }
  }
  if (!base) base = 'page';

  const now = new Date();
  const dateStr = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');

  return `${base}-table-${tableIndex + 1}-${dateStr}.csv`;
}

function triggerDownload(csvContent, filename) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

function flashButtonSuccess(btn, tempLabel) {
  const original = btn.textContent;
  btn.textContent = tempLabel;
  btn.classList.add('btn-success');
  btn.disabled = true;
  setTimeout(() => {
    btn.textContent = original;
    btn.classList.remove('btn-success');
    btn.disabled = false;
  }, 1400);
}

async function fetchCsvForTable(tableIndex) {
  const results = await chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    func: extractTableCsvInPage,
    args: [tableIndex, state.includeBom],
  });
  const payload = results && results[0] ? results[0].result : null;
  if (!payload || payload.error) {
    throw new Error(payload?.error || 'Could not extract CSV from table.');
  }
  return payload.csv;
}

function showState(title, description, actionButton) {
  statusMessage.innerHTML = '';
  const pTitle = document.createElement('p');
  pTitle.className = 'state-title';
  pTitle.textContent = title;
  statusMessage.appendChild(pTitle);

  if (description) {
    const pDesc = document.createElement('p');
    pDesc.className = 'state-desc';
    pDesc.textContent = description;
    statusMessage.appendChild(pDesc);
  }

  if (actionButton) {
    const wrap = document.createElement('div');
    wrap.className = 'state-action';
    wrap.appendChild(actionButton);
    statusMessage.appendChild(wrap);
  }

  statusMessage.hidden = false;
  tableList.hidden = true;
}

function renderTables() {
  const visible = state.showAll
    ? state.tables
    : state.tables.filter((t) => !t.skipped);

  const hiddenCount = state.tables.length - visible.length;

  tableCountBadge.textContent = String(visible.length);
  tableCountBadge.hidden = false;

  if (visible.length === 0) {
    if (state.tables.length > 0) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = `Show ${state.tables.length} hidden/layout table${state.tables.length === 1 ? '' : 's'}`;
      btn.addEventListener('click', () => {
        showAllToggle.checked = true;
        state.showAll = true;
        renderTables();
      });
      showState(
        'No data tables found',
        `Found ${state.tables.length} empty, 1-cell, or layout table${state.tables.length === 1 ? '' : 's'}. Toggle "Show all tables" to inspect them.`,
        btn
      );
    } else {
      showState(
        'No HTML tables found',
        'This page has no <table> elements. Some modern sites render data using CSS <div> grids instead of standard HTML tables.'
      );
    }
    footerInfo.textContent = '0 tables visible.';
    return;
  }

  tableList.innerHTML = '';
  for (const item of visible) {
    const li = document.createElement('li');
    li.className = 'table-card';

    li.addEventListener('mouseenter', () => sendHighlight(item.index));
    li.addEventListener('mouseleave', () => sendHighlight(null));

    const top = document.createElement('div');
    top.className = 'card-top';

    const meta = document.createElement('div');
    meta.className = 'card-meta';

    const title = document.createElement('span');
    title.className = 'table-index';
    title.textContent = `Table #${item.index + 1}`;
    meta.appendChild(title);

    const dims = document.createElement('span');
    dims.className = 'dims-pill';
    dims.textContent = `${item.rowCount} × ${item.colCount}`;
    meta.appendChild(dims);

    if (item.skipped && item.skipReason) {
      const tag = document.createElement('span');
      tag.className = 'layout-pill';
      tag.textContent = item.skipReason;
      meta.appendChild(tag);
    }

    top.appendChild(meta);
    li.appendChild(top);

    const preview = document.createElement('p');
    preview.className = 'preview';
    preview.title = item.preview;
    preview.textContent = item.preview;
    li.appendChild(preview);

    const actions = document.createElement('div');
    actions.className = 'actions';

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'btn btn-primary';
    downloadBtn.textContent = 'Download CSV';
    downloadBtn.addEventListener('click', async () => {
      try {
        const csv = await fetchCsvForTable(item.index);
        triggerDownload(csv, buildFilename(item.index));
        flashButtonSuccess(downloadBtn, 'Downloaded');
      } catch (err) {
        footerInfo.textContent = err.message || 'Download failed.';
      }
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary';
    copyBtn.textContent = 'Copy CSV';
    copyBtn.addEventListener('click', async () => {
      try {
        const csv = await fetchCsvForTable(item.index);
        await copyToClipboard(csv);
        flashButtonSuccess(copyBtn, 'Copied!');
      } catch (err) {
        footerInfo.textContent = err.message || 'Copy failed.';
      }
    });

    actions.appendChild(downloadBtn);
    actions.appendChild(copyBtn);
    li.appendChild(actions);

    tableList.appendChild(li);
  }

  statusMessage.hidden = true;
  tableList.hidden = false;
  footerInfo.textContent = hiddenCount > 0
    ? `Hover to highlight • ${hiddenCount} filtered`
    : 'Hover a table to highlight it on the page.';
}

async function init() {
  await loadPreferences();

  showAllToggle.addEventListener('change', () => {
    state.showAll = showAllToggle.checked;
    renderTables();
  });

  bomToggle.addEventListener('change', () => {
    state.includeBom = bomToggle.checked;
    savePreference(STORAGE_KEYS.INCLUDE_BOM, state.includeBom);
  });

  onPageToggle.addEventListener('change', () => {
    state.showOnPageButton = onPageToggle.checked;
    savePreference(STORAGE_KEYS.SHOW_BUTTON, state.showOnPageButton);
  });

  window.addEventListener('pagehide', () => sendHighlight(null));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      sendHighlight(null);
    }
  });

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id === undefined) {
      showState('No active tab', 'Switch to a webpage and open the extension again.');
      return;
    }

    state.tabId = tab.id;
    state.tabTitle = tab.title || '';
    state.tabUrl = tab.url || '';

    if (isRestrictedUrl(state.tabUrl)) {
      tableCountBadge.hidden = true;
      showState(
        'Cannot scan this page',
        'Chrome restricts extensions from reading internal browser pages (like chrome:// or the Web Store).'
      );
      footerInfo.textContent = 'Open a standard webpage to export tables.';
      return;
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId: state.tabId },
      func: scanTablesInPage,
    });

    state.tables = (results && results[0] && Array.isArray(results[0].result))
      ? results[0].result
      : [];
    renderTables();
  } catch (err) {
    showState(
      'Unable to scan page',
      err && err.message ? err.message : 'Make sure this tab allows scripting.'
    );
  }
}

document.addEventListener('DOMContentLoaded', init);
