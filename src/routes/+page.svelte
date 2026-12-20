<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import type {
		CleanAction,
		ExportFormat,
		QueryResultData,
		TableSchema,
		WorkerRequest,
		WorkerResponse
	} from '../lib/types/data';
	import VirtualTable from '../lib/components/VirtualTable.svelte';
	import ChartBuilder from '../lib/components/ChartBuilder.svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';


	type WorkspaceTab = 'data' | 'sql' | 'chart';
	type StatusTone = 'info' | 'success' | 'error';

	interface PendingMeta {
		kind: 'init' | 'load' | 'query' | 'clean' | 'drop' | 'reset' | 'export';
		tableName?: string;
		autoPreview?: boolean;
		silent?: boolean;
	}

	const PREVIEW_LIMIT = 5000;

	let worker: Worker | null = null;
	let isReady = $state(false);
	let busyCount = $state(0);
	let isBusy = $derived(busyCount > 0);
	let isDragging = $state(false);

	let schema = $state<TableSchema[]>([]);
	let selectedTable = $state<string | null>(null);
	let expandedTables = $state<Record<string, boolean>>({});
	let activeTab = $state<WorkspaceTab>('data');

	let sqlText = $state('');
	let queryResult = $state<QueryResultData | null>(null);
	let queryError = $state<string | null>(null);
	let lastSourceLabel = $state<string>('');

	// Fill Empty Cells inputs
	let fillColumn = $state<string>('');
	let fillValue = $state<string>('0');

	let statusBanner = $state<{ tone: StatusTone; text: string } | null>(null);
	let statusTimer: ReturnType<typeof setTimeout> | undefined;

	let activeTableSchema = $derived(schema.find((t) => t.name === selectedTable) ?? null);

	// Track metadata requests without reactive proxies
	const pendingMeta: Record<string, PendingMeta> = {};

	function notify(tone: StatusTone, text: string) {
		statusBanner = { tone, text };
		if (statusTimer) clearTimeout(statusTimer);
		if (tone !== 'error') {
			statusTimer = setTimeout(() => {
				statusBanner = null;
			}, 4500);
		}
	}

	function escapeIdent(name: string): string {
		return `"${name.replace(/"/g, '""')}"`;
	}

	function sendToWorker(payload: WorkerRequest, meta: PendingMeta) {
		if (!worker) return;
		pendingMeta[payload.id] = meta;
		busyCount++;
		worker.postMessage(payload);
	}

	function runQuery(sql: string, sourceLabel?: string) {
		if (!sql.trim()) return;
		queryError = null;
		if (sourceLabel) lastSourceLabel = sourceLabel;
		sendToWorker(
			{ id: crypto.randomUUID(), type: 'QUERY', sql },
			{ kind: 'query' }
		);
	}

	function selectTable(tableName: string, switchToData = false) {
		selectedTable = tableName;
		expandedTables = { ...expandedTables, [tableName]: true };
		fillColumn = '';
		const previewSql = `SELECT * FROM ${escapeIdent(tableName)} LIMIT ${PREVIEW_LIMIT};`;
		sqlText = previewSql;
		if (switchToData) activeTab = 'data';
		runQuery(previewSql, tableName);
	}

	function loadFullTable() {
		if (!selectedTable) return;
		const fullSql = `SELECT * FROM ${escapeIdent(selectedTable)};`;
		sqlText = fullSql;
		runQuery(fullSql, `${selectedTable} (Full)`);
	}

	onMount(() => {
		worker = new Worker(new URL('../lib/workers/data.worker.ts', import.meta.url), {
			type: 'module'
		});

		worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
			const msg = e.data;
			const meta = pendingMeta[msg.id];
			delete pendingMeta[msg.id];
			busyCount = Math.max(0, busyCount - 1);

			if (msg.type === 'READY') {
				isReady = true;
				return;
			}

			if (msg.type === 'ERROR') {
				if (meta?.kind === 'query') {
					queryError = msg.error;
				}
				notify('error', msg.error);
				return;
			}

			if (msg.type === 'FILE_LOADED') {
				schema = msg.schema;
				if (!meta?.silent) {
					notify('success', msg.message);
				}
				if (meta?.autoPreview !== false && msg.importedTables.length > 0) {
					selectTable(msg.importedTables[0], true);
				}
				return;
			}

			if (msg.type === 'QUERY_RESULT') {
				queryResult = msg.result;
				queryError = null;
				if (msg.schema) schema = msg.schema;
				if (msg.result.statementType === 'modify' && msg.result.columns.length === 0) {
					notify(
						'info',
						`Executed in ${msg.result.executionMs} ms — ${msg.result.affectedRows ?? 0} row(s) affected.`
					);
				}
				return;
			}

			if (msg.type === 'TABLE_CLEANED') {
				schema = msg.schema;
				notify('success', msg.message);
				if (selectedTable === msg.tableName) {
					const refreshSql = `SELECT * FROM ${escapeIdent(msg.tableName)} LIMIT ${PREVIEW_LIMIT};`;
					sqlText = refreshSql;
					runQuery(refreshSql, msg.tableName);
				}
				return;
			}

			if (msg.type === 'SCHEMA_UPDATED') {
				schema = msg.schema;
				if (msg.message) notify('info', msg.message);

				if (schema.length === 0) {
					selectedTable = null;
					queryResult = null;
					sqlText = '';
					lastSourceLabel = '';
					queryError = null;
				} else if (!selectedTable || !schema.some((t) => t.name === selectedTable)) {
					selectTable(schema[0].name, false);
				}
				return;
			}

			if (msg.type === 'EXPORT_READY') {
				const blob = new Blob([msg.buffer], { type: msg.mimeType });
				const url = URL.createObjectURL(blob);
				const a = document.createElement('a');
				a.href = url;
				a.download = msg.fileName;
				a.click();
				setTimeout(() => URL.revokeObjectURL(url), 1000);
				notify('success', `Exported ${msg.fileName}`);
			}
		};

		const wasmUrl = new URL('/sql-wasm.wasm', window.location.origin).href;
		sendToWorker({ id: crypto.randomUUID(), type: 'INIT', wasmUrl }, { kind: 'init' });
	});

	onDestroy(() => {
		if (statusTimer) clearTimeout(statusTimer);
		worker?.terminate();
	});

	function handleFiles(fileList: FileList | null) {
		if (!fileList || !isReady) return;
		const files = Array.from(fileList);
		files.forEach((file, idx) => {
			sendToWorker(
				{ id: crypto.randomUUID(), type: 'LOAD_FILE', file },
				{ kind: 'load', autoPreview: idx === files.length - 1 }
			);
		});
	}

	function loadSampleDataset() {
		if (!isReady) return;
		const customersCsv = [
			'customer_id,customer_name,city,segment,phone',
			'C001,Arif Pratama,Jakarta,Enterprise,081234567890',
			'C002,Budi Santoso,Bandung,SMB,081298765432',
			'C003,Citra Lestari,Surabaya,Consumer,081355551111',
			'C004,Dewi Kusuma ,Jakarta,Enterprise,081122223333',
			'C005,Eko Nugroho,Yogyakarta,SMB,081744445555',
			'C006,Fitri Handayani,Semarang,Consumer,081866667777',
			'C007,Gilang Ramadhan,Surabaya,Enterprise,081900008888',
			'C008,Hana Wijaya,Bandung,SMB,081211119999'
		].join('\n');

		const ordersCsv = [
			'order_id,customer_id,order_date,category,amount,status',
			'ORD-101,C001,2026-01-12,Cloud Software,12500000,Paid',
			'ORD-102,C002,2026-01-15,Hardware,4800000,Paid',
			'ORD-103,C003,2026-01-20,Accessories,750000,Paid',
			'ORD-104,C004,2026-02-02,Cloud Software,18200000,Paid',
			'ORD-105,C001,2026-02-11,Consulting,9000000,Paid',
			'ORD-106,C005,2026-02-14,Hardware,6300000,Pending',
			'ORD-107,C006,2026-03-01,Accessories,1200000,Paid',
			'ORD-108,C007,2026-03-05,Cloud Software,15400000,Paid',
			'ORD-108,C007,2026-03-05,Cloud Software,15400000,Paid',
			'ORD-109,C008,2026-03-10,Consulting,5100000,Paid',
			'ORD-110,C002,2026-03-18,Accessories,,Paid',
			'ORD-111,C004,2026-04-02,Hardware,7900000,Paid',
			'ORD-112,C007,2026-04-09,Consulting,11300000,Paid',
			'     ,     ,     ,     ,     ,     '
		].join('\n');

		const customersFile = new File([customersCsv], 'customers.csv', { type: 'text/csv' });
		const ordersFile = new File([ordersCsv], 'orders.csv', { type: 'text/csv' });

		sendToWorker(
			{ id: crypto.randomUUID(), type: 'LOAD_FILE', file: customersFile },
			{ kind: 'load', autoPreview: false, silent: true }
		);
		sendToWorker(
			{ id: crypto.randomUUID(), type: 'LOAD_FILE', file: ordersFile },
			{ kind: 'load', autoPreview: true, silent: true }
		);
		notify('success', 'Loaded sample dataset: "customers" and "orders" (includes duplicates & empty row for cleaning demo).');
	}

	function applyClean(action: CleanAction) {
		if (!selectedTable) return;
		sendToWorker(
			{
				id: crypto.randomUUID(),
				type: 'CLEAN_TABLE',
				tableName: selectedTable,
				action
			},
			{ kind: 'clean', tableName: selectedTable }
		);
	}

	function dropTable(tableName: string) {
		sendToWorker(
			{ id: crypto.randomUUID(), type: 'DROP_TABLE', tableName },
			{ kind: 'drop', tableName }
		);
	}

	function resetWorkspace() {
		sendToWorker({ id: crypto.randomUUID(), type: 'RESET_DB' }, { kind: 'reset' });
	}

	function exportData(format: ExportFormat) {
		if (format === 'sqlite') {
			sendToWorker(
				{
					id: crypto.randomUUID(),
					type: 'EXPORT_DATA',
					format,
					fileName: 'local-data-studio'
				},
				{ kind: 'export' }
			);
			return;
		}

		const queryToExport =
			activeTab === 'sql' && sqlText.trim()
				? sqlText.trim()
				: selectedTable
					? `SELECT * FROM ${escapeIdent(selectedTable)};`
					: '';

		if (!queryToExport) return;

		sendToWorker(
			{
				id: crypto.randomUUID(),
				type: 'EXPORT_DATA',
				format,
				sql: queryToExport,
				tableName: selectedTable ?? 'query_result',
				fileName: activeTab === 'sql' ? 'query_result' : (selectedTable ?? 'export')
			},
			{ kind: 'export' }
		);
	}

	function handleSqlKeydown(e: KeyboardEvent) {
		if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
			e.preventDefault();
			runQuery(sqlText, 'SQL Query');
		}
	}

	function insertSnippet(kind: 'select' | 'count' | 'groupby' | 'join') {
		if (schema.length === 0) return;
		const tbl = selectedTable ?? schema[0].name;
		const qTbl = escapeIdent(tbl);
		const cols = schema.find((t) => t.name === tbl)?.columns ?? [];

		if (kind === 'select') {
			sqlText = `SELECT * FROM ${qTbl} LIMIT 100;`;
		} else if (kind === 'count') {
			sqlText = `SELECT COUNT(*) AS total_rows FROM ${qTbl};`;
		} else if (kind === 'groupby') {
			const groupCol = cols.find((c) => c.type === 'TEXT')?.name ?? cols[0]?.name ?? 'col';
			sqlText = `SELECT ${escapeIdent(groupCol)}, COUNT(*) AS count\nFROM ${qTbl}\nGROUP BY ${escapeIdent(groupCol)}\nORDER BY count DESC\nLIMIT 20;`;
		} else if (kind === 'join') {
			const hasSample =
				schema.some((t) => t.name === 'customers') && schema.some((t) => t.name === 'orders');
			if (hasSample) {
				sqlText = `SELECT c.city, c.segment, COUNT(o.order_id) AS orders, SUM(o.amount) AS total_revenue\nFROM "customers" c\nLEFT JOIN "orders" o ON c.customer_id = o.customer_id\nGROUP BY c.city, c.segment\nORDER BY total_revenue DESC;`;
			} else if (schema.length >= 2) {
				const t1 = escapeIdent(schema[0].name);
				const t2 = escapeIdent(schema[1].name);
				sqlText = `SELECT a.*, b.*\nFROM ${t1} a\nLEFT JOIN ${t2} b ON 1 = 1\nLIMIT 100;`;
			}
		}

		runQuery(sqlText, 'SQL Query');
	}

	function toggleExpand(name: string) {
		expandedTables = { ...expandedTables, [name]: !expandedTables[name] };
	}

    	// Warning before leaving the page when data has been loaded
	let showLeaveModal = $state(false);
	let pendingTarget = $state<URL | null>(null);
	let bypassLeaveGuard = false;

	beforeNavigate(({ to, willUnload, cancel }) => {
		if (bypassLeaveGuard || schema.length === 0) return;

		// When refreshing / closing a tab / navigating to an external URL -> browser-native dialog
		if (willUnload) {
			cancel();
			return;
		}

		// When navigating to another route (for example, /about or using the browser's Back button)
		if (to && to.url.pathname !== page.url.pathname) {
			cancel();
			pendingTarget = to.url;
			showLeaveModal = true;
		}
	});

	function cancelLeave() {
		showLeaveModal = false;
		pendingTarget = null;
	}

	async function confirmLeave() {
		const target = pendingTarget;
		showLeaveModal = false;
		pendingTarget = null;
		if (!target) return;

		bypassLeaveGuard = true;
		try {
			await goto(target);
		} finally {
			bypassLeaveGuard = false;
		}
	}

	function handleModalKeydown(e: KeyboardEvent) {
		if (showLeaveModal && e.key === 'Escape') {
			cancelLeave();
		}
	}
</script>

<!-- Status Toast / Banner -->
{#if statusBanner}
	<div class="fixed right-4 bottom-4 z-50 max-w-md">
		<div
			class="flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs font-medium shadow-lg {statusBanner.tone ===
			'error'
				? 'border-red-200 bg-red-50 text-red-800'
				: statusBanner.tone === 'success'
					? 'border-emerald-200 bg-emerald-50 text-emerald-800'
					: 'border-indigo-200 bg-indigo-50 text-indigo-800'}"
		>
			<span class="flex-1">{statusBanner.text}</span>
			<button
				type="button"
				onclick={() => (statusBanner = null)}
				class="text-current opacity-60 hover:opacity-100"
				aria-label="Close message"
			>
				✕
			</button>
		</div>
	</div>
{/if}

{#if schema.length === 0}
	<!-- Empty State / Hero Dropzone -->
	<div class="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-4 py-14">
		<div class="mb-8 text-center">
			<h1 class="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
				Clean, Query &amp; Visualize Data Locally
			</h1>
			<p class="mt-3 text-sm leading-relaxed text-slate-600 sm:text-base">
				Open CSV, Excel, and SQLite files directly in your browser using WebAssembly.
				Zero server uploads, leading-zero safe, and fast enough for large tables.
			</p>
		</div>

		<label
			ondragover={(e) => {
				e.preventDefault();
				isDragging = true;
			}}
			ondragleave={() => (isDragging = false)}
			ondrop={(e) => {
				e.preventDefault();
				isDragging = false;
				handleFiles(e.dataTransfer?.files ?? null);
			}}
			class="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-12 text-center transition {isDragging
				? 'border-indigo-500 bg-indigo-50/70'
				: 'border-slate-300 bg-white hover:border-indigo-400 hover:bg-slate-50/80'}"
		>
			<input
				type="file"
				accept=".csv,.tsv,.txt,.xlsx,.xls,.sqlite,.db,.sqlite3"
				multiple
				disabled={!isReady}
				class="hidden"
				onchange={(e) => handleFiles(e.currentTarget.files)}
			/>

			<div class="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-6 w-6"
				>
					<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
					<polyline points="17 8 12 3 7 8" />
					<line x1="12" x2="12" y1="3" y2="15" />
				</svg>
			</div>

			<p class="text-base font-semibold text-slate-800">
				{#if !isReady}
					Initializing SQLite WebAssembly engine...
				{:else}
					Drag &amp; drop files here, or click to browse
				{/if}
			</p>
			<p class="mt-1.5 text-xs text-slate-500">
				Supports multiple files at once so you can run SQL <code class="rounded bg-slate-100 px-1 py-0.5 font-mono">JOIN</code> across CSV &amp; Excel tables
			</p>

			<div class="mt-5 flex flex-wrap justify-center gap-1.5">
				{#each ['.CSV', '.TSV', '.XLSX', '.XLS', '.SQLITE', '.DB'] as ext (ext)}
					<span class="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
						{ext}
					</span>
				{/each}
			</div>
		</label>

		<div class="mt-6 flex flex-col items-center justify-center gap-2">
			<button
				type="button"
				disabled={!isReady || isBusy}
				onclick={loadSampleDataset}
				class="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-40"
			>
				Try Sample Dataset (Customers &amp; Orders)
			</button>
			<p class="text-[11px] text-slate-400">
				Includes duplicate rows, trailing spaces &amp; empty cells to test cleaning, SQL JOIN, and charts.
			</p>
		</div>
	</div>
{:else}
	<!-- Active Workspace -->
	<div class="flex flex-1 flex-col lg:flex-row">
		<!-- Left Sidebar: Schema Explorer -->
		<aside class="w-full shrink-0 border-b border-slate-200 bg-white lg:w-72 lg:border-r lg:border-b-0">
			<div class="flex items-center justify-between border-b border-slate-100 px-4 py-3">
				<h2 class="text-xs font-bold tracking-wider text-slate-500 uppercase">
					Tables ({schema.length})
				</h2>
				<div class="flex items-center gap-1.5">
					<label
						class="cursor-pointer rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-indigo-700"
					>
						<input
							type="file"
							accept=".csv,.tsv,.txt,.xlsx,.xls,.sqlite,.db,.sqlite3"
							multiple
							class="hidden"
							onchange={(e) => {
								handleFiles(e.currentTarget.files);
								e.currentTarget.value = '';
							}}
						/>
						+ Import
					</label>
					<button
						type="button"
						onclick={resetWorkspace}
						title="Clear all tables"
						class="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
					>
						Reset
					</button>
				</div>
			</div>

			<div class="max-h-72 overflow-y-auto p-2 lg:max-h-[calc(100vh-7.5rem)]">
				{#each schema as tbl (tbl.name)}
					{const isSelected = $derived(selectedTable === tbl.name)}
					{const isExpanded = $derived(expandedTables[tbl.name] ?? isSelected)}
					<div class="mb-1.5 rounded-lg border {isSelected ? 'border-indigo-200 bg-indigo-50/40' : 'border-transparent hover:bg-slate-50'}">
						<div class="flex items-center gap-1 px-2 py-1.5">
							<button
								type="button"
								onclick={() => toggleExpand(tbl.name)}
								class="flex h-5 w-5 items-center justify-center rounded text-[10px] text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
								aria-label="Toggle columns"
							>
								{isExpanded ? '▾' : '▸'}
							</button>
							<button
								type="button"
								onclick={() => selectTable(tbl.name, true)}
								class="min-w-0 flex-1 truncate text-left"
							>
								<span class="block truncate text-xs font-semibold {isSelected ? 'text-indigo-700' : 'text-slate-800'}">
									{tbl.name}
								</span>
								<span class="text-[10px] text-slate-400">
									{tbl.rowCount.toLocaleString()} rows &bull; {tbl.columns.length} cols
								</span>
							</button>
							<button
								type="button"
								onclick={() => dropTable(tbl.name)}
								title="Drop table"
								class="rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-red-50 hover:text-red-600"
							>
								✕
							</button>
						</div>

						{#if isExpanded}
							<div class="space-y-0.5 border-t border-slate-100/80 px-3 py-1.5 pl-7">
								{#each tbl.columns as col (col.name)}
									<div class="flex items-center justify-between gap-2 text-[11px]">
										<span class="truncate text-slate-600" title={col.name}>
											{col.name}
											{#if col.isPrimaryKey}
												<span class="ml-1 rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-700">PK</span>
											{/if}
										</span>
										<span class="shrink-0 font-mono text-[10px] text-slate-400">
											{col.type}
										</span>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</aside>

		<!-- Main Content Area -->
		<section class="min-w-0 flex-1 p-4 sm:p-5">
			<!-- Toolbar: Tabs & Export -->
			<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div class="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
					{#each [
						{ id: 'data', label: 'Data & Cleaner' },
						{ id: 'sql', label: 'SQL Playground' },
						{ id: 'chart', label: 'Chart Builder' }
					] as tab (tab.id)}
						<button
							type="button"
							onclick={() => (activeTab = tab.id as WorkspaceTab)}
							class="rounded-lg px-3.5 py-1.5 text-xs font-semibold transition {activeTab ===
							tab.id
								? 'bg-slate-900 text-white shadow-sm'
								: 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}"
						>
							{tab.label}
						</button>
					{/each}
				</div>

				<div class="flex flex-wrap items-center gap-1.5">
					{#if isBusy}
						<span class="mr-2 text-xs font-medium text-indigo-600">Processing...</span>
					{/if}
					<span class="text-[11px] font-medium text-slate-400">Export:</span>
					{#each [
						{ fmt: 'csv', label: 'CSV' },
						{ fmt: 'xlsx', label: 'Excel' },
						{ fmt: 'json', label: 'JSON' },
						{ fmt: 'sqlite', label: 'SQLite' }
					] as item (item.fmt)}
						<button
							type="button"
							disabled={isBusy}
							onclick={() => exportData(item.fmt as ExportFormat)}
							class="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-40"
						>
							{item.label}
						</button>
					{/each}
				</div>
			</div>

			<!-- Tab 1: Data & One-Click Cleaner -->
			{#if activeTab === 'data'}
				{#if activeTableSchema}
					<div class="mb-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="flex flex-wrap items-center gap-2">
								<span class="text-xs font-bold text-slate-700">Quick Clean:</span>
								<button
									type="button"
									disabled={isBusy}
									onclick={() => applyClean({ type: 'trim_whitespace' })}
									class="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
								>
									Trim Whitespace
								</button>
								<button
									type="button"
									disabled={isBusy}
									onclick={() => applyClean({ type: 'remove_empty_rows' })}
									class="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
								>
									Remove Empty Rows
								</button>
								<button
									type="button"
									disabled={isBusy}
									onclick={() => applyClean({ type: 'deduplicate' })}
									class="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
								>
									Remove Duplicates
								</button>
							</div>

							<div class="flex flex-wrap items-center gap-1.5">
								<select
									bind:value={fillColumn}
									aria-label="Column to fill"
									class="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-indigo-500 focus:outline-none"
								>
									<option value="">All columns</option>
									{#each activeTableSchema.columns as col (col.name)}
										<option value={col.name}>{col.name}</option>
									{/each}
								</select>
								<input
									type="text"
									bind:value={fillValue}
									placeholder="Fill value"
									aria-label="Default fill value"
									class="w-24 rounded-lg border border-slate-200 px-2 py-1 text-xs focus:border-indigo-500 focus:outline-none"
								/>
								<button
									type="button"
									disabled={isBusy}
									onclick={() =>
										applyClean({
											type: 'fill_nulls',
											column: fillColumn || undefined,
											value: fillValue
										})}
									class="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800"
								>
									Fill Empty
								</button>
							</div>
						</div>

						{#if queryResult && activeTableSchema.rowCount > queryResult.rowCount && lastSourceLabel === activeTableSchema.name}
							<div class="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-amber-700">
								<span>
									Preview limited to {queryResult.rowCount.toLocaleString()} of {activeTableSchema.rowCount.toLocaleString()} rows.
								</span>
								<button
									type="button"
									onclick={loadFullTable}
									class="font-semibold underline hover:text-amber-900"
								>
									Load all rows
								</button>
							</div>
						{/if}
					</div>
				{/if}

				{#if queryResult}
					<VirtualTable
						columns={queryResult.columns}
						rows={queryResult.rows}
						columnMeta={activeTableSchema?.columns ?? []}
					/>
				{/if}

			<!-- Tab 2: SQL Playground -->
			{:else if activeTab === 'sql'}
				<div class="space-y-4">
					<div class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
						<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
							<div class="flex flex-wrap items-center gap-1.5">
								<span class="text-xs font-semibold text-slate-600">Snippets:</span>
								<button
									type="button"
									onclick={() => insertSnippet('select')}
									class="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200"
								>
									SELECT *
								</button>
								<button
									type="button"
									onclick={() => insertSnippet('count')}
									class="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200"
								>
									COUNT
								</button>
								<button
									type="button"
									onclick={() => insertSnippet('groupby')}
									class="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200"
								>
									GROUP BY
								</button>
								{#if schema.length >= 2}
									<button
										type="button"
										onclick={() => insertSnippet('join')}
										class="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
									>
										JOIN Tables
									</button>
								{/if}
							</div>
							<span class="text-[11px] text-slate-400">Press Ctrl + Enter to run</span>
						</div>

						<textarea
							bind:value={sqlText}
							onkeydown={handleSqlKeydown}
							rows="5"
							spellcheck="false"
							placeholder="SELECT * FROM table_name LIMIT 100;"
							class="w-full rounded-lg border border-slate-300 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
						></textarea>

						<div class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
							<div class="text-xs text-slate-500">
								{#if queryResult}
									<span>
										{queryResult.rowCount.toLocaleString()} row(s) &bull;
										{queryResult.executionMs} ms
									</span>
								{/if}
							</div>
							<div class="flex gap-2">
								<button
									type="button"
									onclick={() => (activeTab = 'chart')}
									disabled={!queryResult || queryResult.columns.length === 0}
									class="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
								>
									Visualize Result
								</button>
								<button
									type="button"
									disabled={isBusy || !sqlText.trim()}
									onclick={() => runQuery(sqlText, 'SQL Query')}
									class="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-40"
								>
									Run Query
								</button>
							</div>
						</div>

						{#if queryError}
							<div class="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-mono text-xs text-red-700">
								{queryError}
							</div>
						{/if}
					</div>

					{#if queryResult}
						<VirtualTable
							columns={queryResult.columns}
							rows={queryResult.rows}
							maxHeightClass="h-[380px]"
						/>
					{/if}
				</div>

			<!-- Tab 3: Instant Chart Builder -->
			{:else if activeTab === 'chart'}
				{#if queryResult && queryResult.columns.length > 0}
					<ChartBuilder
						columns={queryResult.columns}
						rows={queryResult.rows}
						title={lastSourceLabel || selectedTable || 'chart'}
					/>
				{:else}
					<div class="flex h-64 items-center justify-center rounded-xl border border-slate-200 bg-white text-sm text-slate-500">
						Select a table or run a SELECT query first to build a chart.
					</div>
				{/if}
			{/if}
		</section>
	</div>
{/if}

<svelte:window onkeydown={handleModalKeydown} />

{#if showLeaveModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button
			type="button"
			tabindex="-1"
			aria-label="Cancel navigation"
			onclick={cancelLeave}
			class="fixed inset-0 bg-slate-900/50 backdrop-blur-sm"
		></button>

		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="leave-modal-title"
			class="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
		>
			<div class="flex items-start gap-3">
				<div
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-600"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-5 w-5"
						aria-hidden="true"
					>
						<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
						<path d="M12 9v4" />
						<path d="M12 17h.01" />
					</svg>
				</div>

				<div class="flex-1">
					<h2 id="leave-modal-title" class="text-base font-bold text-slate-900">
						Leave workspace and reset data?
					</h2>
					<p class="mt-1.5 text-sm leading-relaxed text-slate-600">
						You currently have <strong>{schema.length} table(s)</strong> loaded in memory.
						Navigating away will terminate the local SQLite session and reset all imported tables
						and cleaning changes.
					</p>
					<p class="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
						Tip: Stay on this page and export to CSV, Excel, or SQLite first if you want to keep
						your work.
					</p>
				</div>
			</div>

			<div class="mt-5 flex flex-wrap justify-end gap-2">
				<button
					type="button"
					onclick={cancelLeave}
					class="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
				>
					Stay &amp; Keep Data
				</button>
				<button
					type="button"
					onclick={confirmLeave}
					class="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-red-700"
				>
					Leave &amp; Reset
				</button>
			</div>
		</div>
	</div>
{/if}
