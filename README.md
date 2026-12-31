# Table to CSV Exporter (v2)

A lightweight, 100% local Manifest V3 Chrome extension for exporting HTML `<table>` elements to RFC 4180 CSV — either from the toolbar popup or with a single click on the floating **CSV ↓** button when hovering over a table.

## Install (Unpacked)

1. Unzip `table-to-csv-extension-v2.zip` to a local folder.
2. Open `chrome://extensions` in Chrome and enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the unzipped `table-to-csv-extension` folder.

## Features

- **Minimal permissions:** Uses only `activeTab`, `scripting`, and `storage` — zero external servers, zero tracking.
- **Floating on-page hover button:** Displays a small fixed-position **CSV ↓** button in the top-right corner of non-trivial `<table>` elements using `getBoundingClientRect()` (never modifies site CSS or wraps tables). Click to download immediately with a checkmark confirmation flash.
- **Toolbar popup scanner:** Lists discovered tables with index, `rows × cols`, and preview snippet, filters empty/1-cell/layout tables (with **Show all tables**), highlights tables on hover, and offers one-click **Download CSV** / **Copy CSV**.
- **Toggleable preferences:** Turn **Show on-page export button** or **UTF-8 BOM** (for Excel compatibility) on or off from the popup; settings persist via `chrome.storage.local`.
- **Clean CSV output:** Expands `colspan`/`rowspan`, ignores hidden/`script`/`style` elements, normalizes whitespace, and RFC 4180 escapes fields.
