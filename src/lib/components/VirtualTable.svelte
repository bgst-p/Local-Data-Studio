<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { CellValue, ColumnInfo } from '../types/data';

	interface Props {
		columns: string[];
		rows: CellValue[][];
		columnMeta?: ColumnInfo[];
		maxHeightClass?: string;
	}

	type SortDir = 'asc' | 'desc';
	type FilterMatcher = (val: CellValue) => boolean;

	let {
		columns,
		rows,
		columnMeta = [],
		maxHeightClass = 'h-130'
	}: Props = $props();

	const ROW_HEIGHT = 34;
	const OVERSCAN = 8;
	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

	let scrollEl: HTMLDivElement | undefined = $state();
	let scrollTop = $state(0);
	let containerHeight = $state(520);

	// Search, per-column filter, & sort state
	let showFilters = $state(true);
	let globalSearchInput = $state('');
	let globalSearch = $state('');
	let filterInputs = $state<Record<number, string>>({});
	let activeFilters = $state<Record<number, string>>({});
	let sortColIdx = $state<number | null>(null);
	let sortDir = $state<SortDir>('asc');
	let filterTimer: ReturnType<typeof setTimeout> | undefined;

	onDestroy(() => {
		if (filterTimer) clearTimeout(filterTimer);
	});

	function scheduleFilterApply() {
		if (filterTimer) clearTimeout(filterTimer);
		filterTimer = setTimeout(() => {
			globalSearch = globalSearchInput;
			activeFilters = { ...filterInputs };
		}, 120);
	}

	function handleColumnFilterInput(colIdx: number, value: string) {
		if (value === '') {
			const next = { ...filterInputs };
			delete next[colIdx];
			filterInputs = next;
		} else {
			filterInputs = { ...filterInputs, [colIdx]: value };
		}
		scheduleFilterApply();
	}

	function clearGlobalSearch() {
		if (filterTimer) clearTimeout(filterTimer);
		globalSearchInput = '';
		globalSearch = '';
		activeFilters = { ...filterInputs };
	}

	function clearColumnFilter(colIdx: number) {
		if (filterTimer) clearTimeout(filterTimer);
		const nextInputs = { ...filterInputs };
		delete nextInputs[colIdx];
		filterInputs = nextInputs;
		globalSearch = globalSearchInput;
		activeFilters = { ...nextInputs };
	}

	function clearSort() {
		sortColIdx = null;
		sortDir = 'asc';
	}

	function clearAllControls() {
		if (filterTimer) clearTimeout(filterTimer);
		globalSearchInput = '';
		globalSearch = '';
		filterInputs = {};
		activeFilters = {};
		sortColIdx = null;
		sortDir = 'asc';
	}

	function handleSort(colIdx: number) {
		if (sortColIdx !== colIdx) {
			sortColIdx = colIdx;
			sortDir = 'asc';
		} else if (sortDir === 'asc') {
			sortDir = 'desc';
		} else {
			sortColIdx = null;
			sortDir = 'asc';
		}
	}

	function buildMatcher(raw: string): FilterMatcher | null {
		const trimmed = raw.trim();
		if (!trimmed) return null;

		const lower = trimmed.toLowerCase();
		if (lower === 'is:null' || lower === 'is:empty') {
			return (val) => val === null || val === undefined || String(val).trim() === '';
		}
		if (lower === 'is:notnull' || lower === '!null' || lower === 'is:notempty') {
			return (val) => val !== null && val !== undefined && String(val).trim() !== '';
		}

		const opMatch = trimmed.match(/^(>=|<=|!=|>|<|=)\s*(.*)$/);
		if (opMatch) {
			const op = opMatch[1];
			const rhs = opMatch[2].trim();
			if (rhs === '') return null;

			if (op === '=' || op === '!=') {
				const rhsLower = rhs.toLowerCase();
				const isEq = op === '=';
				if (rhsLower === 'null') {
					return (val) => (val === null) === isEq;
				}
				const rhsNum = Number(rhs);
				const rhsIsNum = Number.isFinite(rhsNum) && !/^0\d+$/.test(rhs);
				return (val) => {
					if (val === null) return !isEq;
					const matches =
						typeof val === 'number' && rhsIsNum
							? val === rhsNum
							: String(val).toLowerCase() === rhsLower;
					return isEq ? matches : !matches;
				};
			}

			const targetNum = Number(rhs);
			if (!Number.isFinite(targetNum)) return null;

			return (val) => {
				if (val === null) return false;
				if (typeof val === 'number') {
					if (!Number.isFinite(val)) return false;
					if (op === '>') return val > targetNum;
					if (op === '>=') return val >= targetNum;
					if (op === '<') return val < targetNum;
					if (op === '<=') return val <= targetNum;
					return false;
				}
				const str = String(val).trim();
				if (str === '') return false;
				const num = Number(str);
				if (!Number.isFinite(num)) return false;
				if (op === '>') return num > targetNum;
				if (op === '>=') return num >= targetNum;
				if (op === '<') return num < targetNum;
				if (op === '<=') return num <= targetNum;
				return false;
			};
		}

		return (val) => (val === null ? false : String(val).toLowerCase().includes(lower));
	}

	// Reset filters & sorting when switching tables or if the column structure changes
	let columnsKey = $derived(columns.join('\u0000'));
	let prevColumnsKey = '';

	$effect(() => {
		const currentKey = columnsKey;
		if (currentKey !== prevColumnsKey) {
			prevColumnsKey = currentKey;
			if (filterTimer) clearTimeout(filterTimer);
			globalSearchInput = '';
			globalSearch = '';
			filterInputs = {};
			activeFilters = {};
			sortColIdx = null;
			sortDir = 'asc';
		}
	});

	// Filtering and sorting are performed in memory without mutating the `rows` prop.
	let processedRows = $derived.by(() => {
		const globalLower = globalSearch.trim().toLowerCase();
		const colMatchers: { colIdx: number; match: FilterMatcher }[] = [];

		for (const [idxStr, raw] of Object.entries(activeFilters)) {
			const match = buildMatcher(raw);
			if (match) {
				colMatchers.push({ colIdx: Number(idxStr), match });
			}
		}

		const hasFilter = globalLower !== '' || colMatchers.length > 0;
		let result: CellValue[][] = rows;

		if (hasFilter) {
			const colCount = columns.length;
			result = rows.filter((row) => {
				if (globalLower !== '') {
					let hit = false;
					for (let c = 0; c < colCount; c++) {
						const cell = row[c];
						if (cell !== null && cell !== undefined && String(cell).toLowerCase().includes(globalLower)) {
							hit = true;
							break;
						}
					}
					if (!hit) return false;
				}

				for (let m = 0; m < colMatchers.length; m++) {
					const { colIdx, match } = colMatchers[m];
					const val = row[colIdx] === undefined ? null : row[colIdx];
					if (!match(val)) return false;
				}
				return true;
			});
		}

		if (sortColIdx !== null) {
			const idx = sortColIdx;
			const dir = sortDir;
			const copy = result === rows ? rows.slice() : result;
			copy.sort((rowA, rowB) => {
				const a = rowA[idx] === undefined ? null : rowA[idx];
				const b = rowB[idx] === undefined ? null : rowB[idx];

				const aEmpty = a === null || a === '';
				const bEmpty = b === null || b === '';
				if (aEmpty && bEmpty) return 0;
				if (aEmpty) return 1; // NULL / empty is always at the bottom
				if (bEmpty) return -1;

				const cmp =
					typeof a === 'number' && typeof b === 'number'
						? a - b
						: collator.compare(String(a), String(b));
				return dir === 'asc' ? cmp : -cmp;
			});
			result = copy;
		}

		return result;
	});

	let activeColumnFilterCount = $derived(
		Object.values(filterInputs).filter((v) => v.trim() !== '').length
	);
	let isFiltered = $derived(processedRows.length !== rows.length);
	let hasActiveControls = $derived(
		globalSearchInput.trim() !== '' || activeColumnFilterCount > 0 || sortColIdx !== null
	);

	// Reset the vertical scroll position when filter/sort results or the table change
	$effect(() => {
		const _len = processedRows.length;
		const _key = columnsKey;
		const _sc = sortColIdx;
		const _sd = sortDir;
		void _len;
		void _key;
		void _sc;
		void _sd;
		scrollTop = 0;
		if (scrollEl) scrollEl.scrollTop = 0;
	});

	let startIndex = $derived(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN));
	let endIndex = $derived(
		Math.min(processedRows.length, Math.ceil((scrollTop + containerHeight) / ROW_HEIGHT) + OVERSCAN)
	);
	let visibleRows = $derived(processedRows.slice(startIndex, endIndex));
	let topPad = $derived(startIndex * ROW_HEIGHT);
	let bottomPad = $derived(Math.max(0, (processedRows.length - endIndex) * ROW_HEIGHT));

	function getColumnType(colName: string): string | undefined {
		return columnMeta.find((c) => c.name === colName)?.type;
	}

	function handleScroll(e: Event) {
		scrollTop = (e.currentTarget as HTMLDivElement).scrollTop;
	}
</script>

<div class="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
	{#if columns.length === 0}
		<div class="flex h-48 items-center justify-center p-6 text-sm text-slate-500">
			No columns to display.
		</div>
	{:else}
		<!-- Toolbar Search & Filter Controls -->
		<div
			class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/80 px-3 py-2"
		>
			<div class="relative min-w-48 flex-1 sm:max-w-72">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
					aria-hidden="true"
				>
					<circle cx="11" cy="11" r="8" />
					<path d="m21 21-4.3-4.3" />
				</svg>
				<input
					type="text"
					bind:value={globalSearchInput}
					oninput={scheduleFilterApply}
					placeholder="Search across all columns..."
					aria-label="Search across all columns"
					class="w-full rounded-lg border border-slate-200 bg-white py-1 pr-7 pl-8 text-xs text-slate-700 placeholder-slate-400 focus:border-indigo-500 focus:outline-none"
				/>
				{#if globalSearchInput}
					<button
						type="button"
						onclick={clearGlobalSearch}
						aria-label="Clear search"
						class="absolute top-1/2 right-2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-700"
					>
						✕
					</button>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-1.5">
				{#if sortColIdx !== null && columns[sortColIdx] !== undefined}
					<button
						type="button"
						onclick={clearSort}
						title="Click to reset sorting"
						class="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 transition hover:bg-indigo-100"
					>
						<span>{columns[sortColIdx]} {sortDir === 'asc' ? '↑' : '↓'}</span>
						<span class="opacity-65">✕</span>
					</button>
				{/if}

				<button
					type="button"
					onclick={() => (showFilters = !showFilters)}
					class="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition {showFilters
						? 'border-indigo-200 bg-indigo-50 text-indigo-700'
						: 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'}"
				>
					<span>Column Filters</span>
					{#if activeColumnFilterCount > 0}
						<span class="rounded-full bg-indigo-600 px-1.5 text-[10px] font-semibold text-white">
							{activeColumnFilterCount}
						</span>
					{/if}
				</button>

				{#if hasActiveControls}
					<button
						type="button"
						onclick={clearAllControls}
						class="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
					>
						Clear
					</button>
				{/if}
			</div>
		</div>

		<!-- Virtualized Table Container -->
		<div
			bind:this={scrollEl}
			bind:clientHeight={containerHeight}
			onscroll={handleScroll}
			class="overflow-auto {maxHeightClass}"
		>
			<table class="min-w-full border-collapse text-left text-xs">
				<thead>
					<!-- Header Row 1: Sortable Column Titles -->
					<tr>
						<th
							class="sticky top-0 z-20 h-9 w-12 border-r border-slate-200 bg-slate-100 px-2.5 text-right font-medium text-slate-400 shadow-[0_1px_0_0_#e2e8f0] select-none"
						>
							#
						</th>
						{#each columns as col, colIdx (colIdx)}
							{const colType = $derived(getColumnType(col))}
							{const isSorted = $derived(sortColIdx === colIdx)}
							<th
								aria-sort={isSorted ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
								class="sticky top-0 z-20 h-9 min-w-32 border-r border-slate-200 p-0 whitespace-nowrap shadow-[0_1px_0_0_#e2e8f0] last:border-r-0 {isSorted
									? 'bg-indigo-50 text-indigo-800'
									: 'bg-slate-100 text-slate-700'}"
							>
								<button
									type="button"
									onclick={() => handleSort(colIdx)}
									title="Click to sort by {col} (Asc → Desc → Default)"
									class="flex h-9 w-full items-center justify-between gap-2 px-3 text-left font-semibold transition hover:bg-indigo-50/70"
								>
									<span class="flex items-center gap-1.5">
										<span>{col}</span>
										{#if colType}
											<span
												class="rounded px-1 py-0.5 text-[10px] font-medium {isSorted
													? 'bg-indigo-100 text-indigo-600'
													: 'bg-slate-200/80 text-slate-500'}"
											>
												{colType}
											</span>
										{/if}
									</span>
									<span
										aria-hidden="true"
										class="text-[11px] leading-none {isSorted
											? 'font-bold text-indigo-600'
											: 'text-slate-300'}"
									>
										{#if isSorted}
											{sortDir === 'asc' ? '↑' : '↓'}
										{:else}
											↕
										{/if}
									</span>
								</button>
							</th>
						{/each}
					</tr>

					<!-- Header Row 2: Per-Column Quick Filter -->
					{#if showFilters}
						<tr>
							<th
								class="sticky top-9 z-10 h-9 border-r border-slate-200 bg-slate-50 px-1.5 text-center text-[10px] text-slate-400 shadow-[0_1px_0_0_#e2e8f0] select-none"
							>
								⌕
							</th>
							{#each columns as col, colIdx (colIdx)}
								{const filterVal = $derived(filterInputs[colIdx] ?? '')}
								<th
									class="sticky top-9 z-10 h-9 border-r border-slate-200 bg-slate-50 px-1.5 py-1 font-normal shadow-[0_1px_0_0_#e2e8f0] last:border-r-0"
								>
									<div class="relative flex items-center">
										<input
											type="text"
											value={filterVal}
											oninput={(e) => handleColumnFilterInput(colIdx, e.currentTarget.value)}
											placeholder="Filter..."
											aria-label="Filter {col}"
											title="Filter {col} — supports text, >100, <=50, =value, !=value, is:null, !null"
											class="w-full rounded border px-2 py-0.5 pr-5 text-[11px] text-slate-700 placeholder-slate-400 focus:border-indigo-500 focus:outline-none {filterVal
												? 'border-indigo-300 bg-indigo-50/40'
												: 'border-slate-200 bg-white'}"
										/>
										{#if filterVal}
											<button
												type="button"
												onclick={() => clearColumnFilter(colIdx)}
												aria-label="Clear {col} filter"
												class="absolute right-1 text-[10px] text-slate-400 hover:text-slate-700"
											>
												✕
											</button>
										{/if}
									</div>
								</th>
							{/each}
						</tr>
					{/if}
				</thead>

				<tbody class="divide-y divide-slate-100 bg-white">
					{#if processedRows.length === 0}
						<tr>
							<td
								colspan={columns.length + 1}
								class="px-4 py-12 text-center text-sm text-slate-400"
							>
								{#if rows.length > 0 && hasActiveControls}
									<span>No rows match the current filter.</span>
									<button
										type="button"
										onclick={clearAllControls}
										class="ml-1.5 font-medium text-indigo-600 underline hover:text-indigo-800"
									>
										Reset filters
									</button>
								{:else}
									0 rows returned.
								{/if}
							</td>
						</tr>
					{:else}
						{#if topPad > 0}
							<tr aria-hidden="true">
								<td
									colspan={columns.length + 1}
									style="height: {topPad}px; padding: 0; border: 0;"
								></td>
							</tr>
						{/if}

						{#each visibleRows as row, localIdx (startIndex + localIdx)}
							{const rowIndex = $derived(startIndex + localIdx)}
							<tr class="hover:bg-indigo-50/40">
								<td
									class="h-8.5 border-r border-slate-100 bg-slate-50/70 px-2.5 text-right font-mono text-[11px] text-slate-400 select-none"
								>
									{rowIndex + 1}
								</td>
								{#each columns as _, colIdx (colIdx)}
									{const val = $derived(row[colIdx])}
									<td
										title={val === null ? 'NULL' : String(val)}
										class="h-8.5 max-w-65 truncate border-r border-slate-100 px-3 whitespace-nowrap last:border-r-0 {typeof val ===
										'number'
											? 'text-right font-mono text-slate-800'
											: 'text-slate-700'}"
									>
										{#if val === null}
											<span
												class="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 italic"
											>
												NULL
											</span>
										{:else}
											{val}
										{/if}
									</td>
								{/each}
							</tr>
						{/each}

						{#if bottomPad > 0}
							<tr aria-hidden="true">
								<td
									colspan={columns.length + 1}
									style="height: {bottomPad}px; padding: 0; border: 0;"
								></td>
							</tr>
						{/if}
					{/if}
				</tbody>
			</table>
		</div>

		<!-- Footer's Status -->
		<div
			class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500"
		>
			<span>
				{#if isFiltered}
					Showing <strong class="font-semibold text-slate-700">{processedRows.length.toLocaleString()}</strong>
					of {rows.length.toLocaleString()} row(s)
				{:else}
					Showing {processedRows.length.toLocaleString()} row(s)
				{/if}
				&bull; {columns.length} column(s)
			</span>
			{#if processedRows.length > 0}
				<span>
					Rows {(startIndex + 1).toLocaleString()}–{Math.min(endIndex, processedRows.length).toLocaleString()} rendered
				</span>
			{/if}
		</div>
	{/if}
</div>
