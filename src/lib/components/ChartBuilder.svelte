<script lang="ts">
	import Chart from 'chart.js/auto';
	import type { ChartConfiguration, Plugin } from 'chart.js';
	import type { CellValue } from '../types/data';

	interface Props {
		columns: string[];
		rows: CellValue[][];
		title?: string;
	}

	type VisualType = 'bar' | 'line' | 'pie' | 'doughnut' | 'scatter';
	type AggType = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'none';
	type SortType = 'default' | 'value_desc' | 'value_asc' | 'label_asc';

	let { columns, rows, title = 'chart' }: Props = $props();

	let chartType = $state<VisualType>('bar');
	let xCol = $state('');
	let yCol = $state('');
	let aggregation = $state<AggType>('sum');
	let sortBy = $state<SortType>('value_desc');
	let limit = $state<'10' | '20' | '50' | 'all'>('20');
	let chartTitle = $state('');

	let canvasEl: HTMLCanvasElement | undefined = $state();
	let chartInstance: Chart | null = null;

	const PALETTE = [
		'#4f46e5',
		'#0891b2',
		'#059669',
		'#d97706',
		'#e11d48',
		'#7c3aed',
		'#0284c7',
		'#ea580c',
		'#16a34a',
		'#475569'
	];

	function toNumber(val: CellValue): number | null {
		if (typeof val === 'number' && Number.isFinite(val)) return val;
		if (typeof val === 'string') {
			const cleaned = val.trim();
			if (cleaned === '') return null;
			const parsed = Number(cleaned);
			return Number.isFinite(parsed) ? parsed : null;
		}
		return null;
	}

	let numericColumns = $derived.by(() => {
		const found: string[] = [];
		const sampleSize = Math.min(rows.length, 200);
		if (sampleSize === 0) return found;

		columns.forEach((col, colIdx) => {
			let numCount = 0;
			let nonNullCount = 0;
			for (let r = 0; r < sampleSize; r++) {
				const v = rows[r]?.[colIdx];
				if (v === null || v === undefined || v === '') continue;
				nonNullCount++;
				if (toNumber(v) !== null) numCount++;
			}
			if (nonNullCount > 0 && numCount / nonNullCount >= 0.7) {
				found.push(col);
			}
		});
		return found;
	});

	// Automatically select sensible default axes when the dataset changes
	$effect(() => {
		if (columns.length === 0) {
			xCol = '';
			yCol = '';
			return;
		}

		if (!columns.includes(xCol)) {
			const firstCategory = columns.find((c) => !numericColumns.includes(c));
			xCol = firstCategory ?? columns[0];
		}

		if (!columns.includes(yCol)) {
			const candidateY = numericColumns.find((c) => c !== xCol) ?? numericColumns[0];
			if (candidateY) {
				yCol = candidateY;
				if (aggregation === 'count' && columns.length > 1) aggregation = 'sum';
			} else {
				yCol = columns[0];
				aggregation = 'count';
			}
		}
	});

	interface PreparedSeries {
		labels: string[];
		values: number[];
		scatterPoints: { x: number; y: number }[];
		metricLabel: string;
	}

	let prepared = $derived.by<PreparedSeries>(() => {
		const xIdx = columns.indexOf(xCol);
		const yIdx = columns.indexOf(yCol);

		if (xIdx === -1 || rows.length === 0) {
			return { labels: [], values: [], scatterPoints: [], metricLabel: '' };
		}

		if (chartType === 'scatter') {
			if (yIdx === -1) return { labels: [], values: [], scatterPoints: [], metricLabel: '' };
			const points: { x: number; y: number }[] = [];
			const maxPoints = limit === 'all' ? rows.length : Math.min(rows.length, Number(limit) * 10);
			for (let i = 0; i < rows.length && points.length < maxPoints; i++) {
				const xv = toNumber(rows[i][xIdx]);
				const yv = toNumber(rows[i][yIdx]);
				if (xv !== null && yv !== null) {
					points.push({ x: xv, y: yv });
				}
			}
			return {
				labels: [],
				values: [],
				scatterPoints: points,
				metricLabel: `${yCol} vs ${xCol}`
			};
		}

		let items: { label: string; value: number }[] = [];
		let metricLabel = '';

		if (aggregation === 'none') {
			metricLabel = yCol;
			items = rows.map((row) => ({
				label: row[xIdx] === null || row[xIdx] === '' ? '(Empty)' : String(row[xIdx]),
				value: yIdx !== -1 ? (toNumber(row[yIdx]) ?? 0) : 0
			}));
		} else {
			metricLabel =
				aggregation === 'count' ? `COUNT(${xCol})` : `${aggregation.toUpperCase()}(${yCol})`;

			const groups: Record<
				string,
				{ sum: number; count: number; numCount: number; min: number; max: number }
			> = Object.create(null);
			const order: string[] = [];

			for (let i = 0; i < rows.length; i++) {
				const rawX = rows[i][xIdx];
				const key = rawX === null || rawX === '' ? '(Empty)' : String(rawX);

				if (!groups[key]) {
					groups[key] = { sum: 0, count: 0, numCount: 0, min: Infinity, max: -Infinity };
					order.push(key);
				}

				const g = groups[key];
				g.count++;

				if (aggregation !== 'count' && yIdx !== -1) {
					const num = toNumber(rows[i][yIdx]);
					if (num !== null) {
						g.sum += num;
						g.numCount++;
						if (num < g.min) g.min = num;
						if (num > g.max) g.max = num;
					}
				}
			}

			items = order.map((label) => {
				const g = groups[label];
				let value = 0;
				if (aggregation === 'count') value = g.count;
				else if (aggregation === 'sum') value = g.sum;
				else if (aggregation === 'avg') value = g.numCount > 0 ? g.sum / g.numCount : 0;
				else if (aggregation === 'min') value = g.numCount > 0 ? g.min : 0;
				else if (aggregation === 'max') value = g.numCount > 0 ? g.max : 0;

				return { label, value: Number(value.toFixed(4)) };
			});
		}

		if (sortBy === 'value_desc') items.sort((a, b) => b.value - a.value);
		else if (sortBy === 'value_asc') items.sort((a, b) => a.value - b.value);
		else if (sortBy === 'label_asc') items.sort((a, b) => a.label.localeCompare(b.label));

		if (limit !== 'all') {
			items = items.slice(0, Number(limit));
		}

		return {
			labels: items.map((d) => d.label),
			values: items.map((d) => d.value),
			scatterPoints: [],
			metricLabel
		};
	});

	let hasPlottableData = $derived(
		chartType === 'scatter' ? prepared.scatterPoints.length > 0 : prepared.labels.length > 0
	);

	const whiteBgPlugin: Plugin = {
		id: 'whiteBg',
		beforeDraw: (chart) => {
			const { ctx, width, height } = chart;
			ctx.save();
			ctx.globalCompositeOperation = 'destination-over';
			ctx.fillStyle = '#ffffff';
			ctx.fillRect(0, 0, width, height);
			ctx.restore();
		}
	};

	$effect(() => {
		const canvas = canvasEl;
		const data = prepared;
		const type = chartType;
		const customTitle = chartTitle.trim();
		const xLabel = xCol;
		const yLabel = data.metricLabel;

		if (!canvas || !hasPlottableData) {
			if (chartInstance) {
				chartInstance.destroy();
				chartInstance = null;
			}
			return;
		}

		if (chartInstance) {
			chartInstance.destroy();
			chartInstance = null;
		}

		const isCircular = type === 'pie' || type === 'doughnut';

		if (type === 'scatter') {
			const config: ChartConfiguration<'scatter'> = {
				type: 'scatter',
				data: {
					datasets: [
						{
							label: yLabel,
							data: data.scatterPoints,
							backgroundColor: 'rgba(79, 70, 229, 0.72)',
							borderColor: '#4f46e5',
							pointRadius: 4
						}
					]
				},
				options: {
					responsive: true,
					maintainAspectRatio: false,
					plugins: {
						legend: { display: true, position: 'top' },
						title: customTitle
							? { display: true, text: customTitle, font: { size: 15 } }
							: { display: false }
					},
					scales: {
						x: { title: { display: true, text: xLabel } },
						y: { title: { display: true, text: yCol } }
					}
				},
				plugins: [whiteBgPlugin]
			};
			chartInstance = new Chart(canvas, config);
		} else {
			const colors = isCircular
				? data.labels.map((_, i) => PALETTE[i % PALETTE.length])
				: type === 'line'
					? '#4f46e5'
					: data.labels.map((_, i) => (data.labels.length <= 12 ? PALETTE[i % PALETTE.length] : '#4f46e5'));

			const config: ChartConfiguration<'bar' | 'line' | 'pie' | 'doughnut'> = {
				type,
				data: {
					labels: data.labels,
					datasets: [
						{
							label: yLabel,
							data: data.values,
							backgroundColor: type === 'line' ? 'rgba(79, 70, 229, 0.14)' : colors,
							borderColor: isCircular ? '#ffffff' : '#4f46e5',
							borderWidth: isCircular ? 2 : type === 'line' ? 2.5 : 0,
							borderRadius: type === 'bar' ? 6 : 0,
							fill: type === 'line',
							tension: 0.25
						}
					]
				},
				options: {
					responsive: true,
					maintainAspectRatio: false,
					plugins: {
						legend: { display: isCircular, position: 'right' },
						title: customTitle
							? { display: true, text: customTitle, font: { size: 15 } }
							: { display: false }
					},
					scales: isCircular
						? undefined
						: {
								x: {
									ticks: { maxRotation: 45, autoSkip: true },
									grid: { display: false }
								},
								y: {
									beginAtZero: true,
									title: { display: true, text: yLabel }
								}
							}
				},
				plugins: [whiteBgPlugin]
			};
			chartInstance = new Chart(canvas, config);
		}

		return () => {
			if (chartInstance) {
				chartInstance.destroy();
				chartInstance = null;
			}
		};
	});

	function downloadPng() {
		if (!chartInstance) return;
		const url = chartInstance.toBase64Image('image/png', 1);
		const a = document.createElement('a');
		const safeName = (chartTitle.trim() || title || 'chart')
			.replace(/[^a-zA-Z0-9_-]+/g, '_')
			.toLowerCase();
		a.href = url;
		a.download = `${safeName}.png`;
		a.click();
	}
</script>

<div class="space-y-4">
	<!-- Controls -->
	<div class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
			<div>
				<label for="chart-type" class="mb-1 block text-xs font-medium text-slate-600">
					Chart Type
				</label>
				<select
					id="chart-type"
					bind:value={chartType}
					class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
				>
					<option value="bar">Bar Chart</option>
					<option value="line">Line / Area Chart</option>
					<option value="pie">Pie Chart</option>
					<option value="doughnut">Doughnut Chart</option>
					<option value="scatter">Scatter Plot</option>
				</select>
			</div>

			<div>
				<label for="x-axis" class="mb-1 block text-xs font-medium text-slate-600">
					{chartType === 'scatter' ? 'X Axis (Numeric)' : 'X Axis / Category'}
				</label>
				<select
					id="x-axis"
					bind:value={xCol}
					class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
				>
					{#each columns as col (col)}
						<option value={col}>{col}</option>
					{/each}
				</select>
			</div>

			<div>
				<label for="agg" class="mb-1 block text-xs font-medium text-slate-600">Aggregation</label>
				<select
					id="agg"
					bind:value={aggregation}
					disabled={chartType === 'scatter'}
					class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
				>
					<option value="sum">SUM</option>
					<option value="count">COUNT (Rows)</option>
					<option value="avg">AVERAGE</option>
					<option value="min">MIN</option>
					<option value="max">MAX</option>
					<option value="none">None (Raw Rows)</option>
				</select>
			</div>

			<div>
				<label for="y-axis" class="mb-1 block text-xs font-medium text-slate-600">
					Y Axis / Value
				</label>
				<select
					id="y-axis"
					bind:value={yCol}
					disabled={chartType !== 'scatter' && aggregation === 'count'}
					class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
				>
					{#each columns as col (col)}
						<option value={col}>
							{col}{numericColumns.includes(col) ? ' (#)' : ''}
						</option>
					{/each}
				</select>
			</div>

			<div>
				<label for="sort-by" class="mb-1 block text-xs font-medium text-slate-600">Sort</label>
				<select
					id="sort-by"
					bind:value={sortBy}
					disabled={chartType === 'scatter'}
					class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
				>
					<option value="value_desc">Value (High → Low)</option>
					<option value="value_asc">Value (Low → High)</option>
					<option value="label_asc">Label (A → Z)</option>
					<option value="default">Original Order</option>
				</select>
			</div>

			<div>
				<label for="limit-n" class="mb-1 block text-xs font-medium text-slate-600">Max Items</label>
				<select
					id="limit-n"
					bind:value={limit}
					class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
				>
					<option value="10">Top 10</option>
					<option value="20">Top 20</option>
					<option value="50">Top 50</option>
					<option value="all">All</option>
				</select>
			</div>
		</div>

		<div class="mt-3 flex flex-col gap-2.5 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
			<input
				type="text"
				bind:value={chartTitle}
				placeholder="Optional chart title (shown on exported PNG)..."
				class="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
			/>
			<button
				type="button"
				disabled={!hasPlottableData}
				onclick={downloadPng}
				class="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
			>
				Download PNG
			</button>
		</div>
	</div>

	<!-- Chart Canvas -->
	<div class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
		{#if !hasPlottableData}
			<div class="flex h-95 flex-col items-center justify-center text-center text-sm text-slate-500">
				<p class="font-medium text-slate-700">No plottable data for this selection.</p>
				<p class="mt-1 text-xs">
					{chartType === 'scatter'
						? 'Scatter plots require numeric columns on both X and Y axes.'
						: 'Try selecting a different column or switching Aggregation to COUNT.'}
				</p>
			</div>
		{:else}
			<div class="relative h-105 w-full">
				<canvas bind:this={canvasEl}></canvas>
			</div>
		{/if}
	</div>
</div>
