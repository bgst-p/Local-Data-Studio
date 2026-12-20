# Local Data Studio

A fast, privacy-first **CSV, Excel, and SQLite workbench** built to run **100% in your browser** using **WebAssembly (`sql.js`)** and **Web Workers**. Import spreadsheets or database files, clean messy rows, run SQL `JOIN` queries, build charts, and export results—without ever uploading your data to a server.

## Features

- **100% Client-Side & Private:** All file parsing, SQLite execution, cleaning, charting, and exports run locally inside browser memory. `sql-wasm.wasm` is bundled in `static/` so there are zero server uploads and no external CDN dependencies.
- **Multi-Format Import:** Drag and drop multiple files at once across:
  - **CSV / TSV / TXT** — Automatic delimiter detection (comma `,`, semicolon `;`, tab) powered by [`PapaParse`](https://www.npmjs.com/package/papaparse).
  - **Excel (`.xlsx`, `.xls`)** — Multi-sheet workbook support powered by [`SheetJS`](https://www.npmjs.com/package/xlsx) (each sheet becomes a queryable SQLite table).
  - **SQLite (`.sqlite`, `.db`, `.sqlite3`)** — Open existing relational databases directly via [`sql.js`](https://www.npmjs.com/package/sql.js).
- **Leading-Zero & Long-ID Safe:** Automatically preserves values such as phone numbers (`0812...`), SKUs (`00101`), and long numeric IDs (>15 safe-integer digits) as `TEXT` instead of stripping leading zeros or converting them into scientific notation like Excel.
- **Non-Blocking Web Worker Engine:** Heavy CSV/Excel parsing, transactional bulk SQLite inserts, data cleaning, SQL queries, and file exports run in a dedicated background **Web Worker** so the UI stays responsive.
- **One-Click Data Cleaner:**
  - **Trim Whitespace:** Strip leading and trailing spaces from text cells.
  - **Remove Empty Rows:** Delete rows where every column is empty or `NULL`.
  - **Remove Duplicates:** Deduplicate identical rows while preserving the first occurrence.
  - **Fill Empty Cells:** Replace `NULL`/blank values across all columns or a selected column.
- **High-Performance Virtual Table (`VirtualTable`):**
  - Renders only visible rows (fixed-height windowing with overscan) so large datasets scroll smoothly.
  - Preview limit of `5,000` rows by default for instant rendering, with a **Load all rows** toggle.
  - **Global search** and **per-column quick filters** (debounced) supporting plain text, `>`, `>=`, `<`, `<=`, `=`, `!=`, `is:null` / `is:empty`, and `!null` / `is:notnull`.
  - **3-state column sorting** on header click (`Asc → Desc → Default`) with numeric comparison, natural text sorting, and `NULL` values pinned to the bottom.
- **SQL Playground & Schema Explorer:**
  - Browse imported tables, row/column counts, column data types, and primary keys (`PK`).
  - Run full SQLite queries (`SELECT`, `JOIN`, `GROUP BY`, `PRAGMA`, etc.) with **`Ctrl + Enter`** (`Cmd + Enter` on macOS).
  - Built-in quick snippets (`SELECT *`, `COUNT`, `GROUP BY`, and cross-table `JOIN Tables`) plus execution-time tracking.
- **Instant Chart Builder (`Chart.js`):**
  - Visualize active tables or SQL query results directly as **Bar**, **Line / Area**, **Pie**, **Doughnut**, or **Scatter** charts.
  - Supports aggregations (`SUM`, `COUNT`, `AVERAGE`, `MIN`, `MAX`, `None`), sorting, Top-N limits (`10`, `20`, `50`, `All`), custom chart titles, and **PNG export** with a white background.
- **Multi-Format Export:** Download the active table or SQL query result as **`.csv`** (with UTF-8 BOM for Excel compatibility), **`.xlsx`**, **`.json`**, or export the entire in-memory database as **`.sqlite`**.
- **Built-in Sample Dataset:** Click **Try Sample Dataset (Customers & Orders)** to instantly load two related tables (complete with duplicates, trailing spaces, and empty cells) to test cleaning, SQL `JOIN`, and charting.
- **Unsaved Data Guard:** Prompts a confirmation modal when navigating away (e.g., to `/about`) or triggers the browser unload warning when refreshing/closing the tab while tables are loaded.

## Tech Stack

- **Framework:** [SvelteKit](https://svelte.dev/) (Svelte 5 Runes) + TypeScript
- **Styling:** [Tailwind CSS v4](https://tailwindcss.com/) (`@tailwindcss/vite`)
- **SQLite Engine (WASM):** [`sql.js`](https://github.com/sql-js/sql.js)
- **CSV Parser:** [`papaparse`](https://github.com/mholt/PapaParse)
- **Excel Parser/Exporter:** [`xlsx`](https://sheetjs.com/) (SheetJS)
- **Charts:** [`chart.js`](https://www.chartjs.org/)
- **Deployment Adapter:** `@sveltejs/adapter-static` (`prerender = true`, `ssr = false`)
- **Concurrency:** Web Workers API (ES module format)

## Project Structure

```text
local-data-studio/
├── src/
│   ├── lib/
│   │   ├── assets/
│   │   │   ├── favicon.svg
│   │   │   └── 125743117.webp        # Developer avatar on /about
│   │   ├── components/
│   │   │   ├── ChartBuilder.svelte   # Interactive Chart.js builder & PNG exporter
│   │   │   └── VirtualTable.svelte   # Virtual scrolling table with search, filter & sort
│   │   ├── types/
│   │   │   └── data.ts               # Shared TypeScript types for worker & UI
│   │   ├── workers/
│   │   │   └── data.worker.ts        # Web Worker: PapaParse, SheetJS & sql.js (WASM)
│   │   └── index.ts
│   ├── routes/
│   │   ├── about/
│   │   │   └── +page.svelte          # App overview, open-source credits & developer info
│   │   ├── +layout.svelte            # Sticky navigation header & global layout
│   │   ├── +layout.ts                # Static prerender & client-side SPA config
│   │   ├── +page.svelte              # Main workspace, dropzone, cleaner, SQL & export
│   │   └── layout.css                # Tailwind CSS v4 entry point
│   ├── app.d.ts
│   └── app.html
├── static/
│   ├── robots.txt
│   └── sql-wasm.wasm                 # Local SQLite WebAssembly binary
├── package.json
├── tsconfig.json
└── vite.config.ts                    # Vite config (adapter-static, Tailwind v4, ES worker)
```

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v18 or newer recommended)
- `npm`

### Installation & Local Development

1. **Clone the repository:**
   ```bash
   git clone [https://github.com/bgst-p/local-data-studio.git](https://github.com/bgst-p/local-data-studio.git)
   cd local-data-studio
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Start the development server:**
   ```bash
   npm run dev
   ```
   Open `http://localhost:5173` in your browser.

> **Upgrading `sql.js`:** `static/sql-wasm.wasm` is already included in the repo. If you later upgrade `sql.js`, copy the updated binary into `static/`:
> - Windows (CMD): `copy node_modules\sql.js\dist\sql-wasm.wasm static\sql-wasm.wasm`
> - macOS / Linux: `cp node_modules/sql.js/dist/sql-wasm.wasm static/sql-wasm.wasm`
>
> **Vite Note:** Keep `sql.js` pre-bundled (do **not** add it to `optimizeDeps.exclude`) and keep `worker: { format: 'es' }` in `vite.config.ts` so Vite handles its CommonJS/UMD module correctly inside the ES Web Worker.

### Building for Production

```bash
npm run build
```

Because `@sveltejs/adapter-static` is configured with `prerender = true` and `ssr = false`, the compiled output in `build/` can be deployed directly to **GitHub Pages**, **Netlify**, **Cloudflare Pages**, or any static web host.

## Example Quick Filter Syntax

Inside the **Column Filters** row of the data table, you can type:

| Input | Effect |
| :--- | :--- |
| `jakarta` | Case-insensitive partial match |
| `>1000000` / `<=500` | Numeric comparison (`>`, `>=`, `<`, `<=`) |
| `=Paid` / `!=Pending` | Exact match / not equal (leading-zero safe) |
| `is:null` / `is:empty` | Match `NULL` or blank cells |
| `!null` / `is:notnull` | Match non-empty cells |

## Open-Source Credits

- **[sql.js](https://www.npmjs.com/package/sql.js)** — SQLite compiled to WebAssembly (`MIT`)
- **[PapaParse](https://www.npmjs.com/package/papaparse)** — Fast in-browser CSV parser & serializer (`MIT`)
- **[SheetJS (`xlsx`)](https://www.npmjs.com/package/xlsx)** — Excel reader & writer (`Apache-2.0`)
- **[Chart.js](https://www.npmjs.com/package/chart.js)** — HTML5 Canvas charting library (`MIT`)
- **[SvelteKit](https://svelte.dev/)** & **[Tailwind CSS](https://tailwindcss.com/)** (`MIT`)

## License

This project is open-source and available under the [MIT License](LICENSE).
