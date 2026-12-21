<script lang="ts">
	import Chart from 'chart.js/auto';
	import type { ArcElement, ChartConfiguration, LegendItem, Plugin } from 'chart.js';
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

	// Display options specifically for Pie and Doughnut charts
	let showPercentage = $state(true);
	let showAmount = $state(true);
	let showOnSlices = $state(true);
	let showCenterTotal = $state(true);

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

	// Exact formatter for legends, tooltips, and center total
	const numberFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
	// Compact formatter for on-slice labels so large numbers fit inside wedges
	const compactFormatter = new Intl.NumberFormat(undefined, {
		notation: 'compact',
		maximumFractionDigits: 1
	});

	function formatAmount(value: number, compact = false): string {
		if (compact && Math.abs(value) >= 10_000) {
			return compactFormatter.format(value);
		}
		return numberFormatter.format(value);
	}

	function formatPercent(percent: number): string {
		return `${Number(percent.toFixed(1))}%`;
	}

	function formatLabelSuffix(
		value: number,
		visibleTotalAbs: number,
		includePct: boolean,
		includeAmt: boolean
	): string {
		const pct = visibleTotalAbs > 0 ? (Math.abs(value) / visibleTotalAbs) * 100 : 0;
		if (includeAmt && includePct) {
			return `${formatAmount(value)} (${formatPercent(pct)})`;
		}
		if (includeAmt) {
			return formatAmount(value);
		}
		if (includePct) {
			return formatPercent(pct);
		}
		return '';
	}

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

	function createCircularLabelsPlugin(opts: {
		isDoughnut: boolean;
		includePct: boolean;
		includeAmt: boolean;
		onSlices: boolean;
		centerTotal: boolean;
		centerCaption: string;
	}): Plugin<'pie' | 'doughnut'> {
		return {
			id: 'circularLabels',
			afterDatasetsDraw: (chart) => {
				const meta = chart.getDatasetMeta(0);
				if (!meta || meta.data.length === 0) return;

				const rawValues = (chart.data.datasets[0]?.data ?? []) as number[];
				let visibleTotalAbs = 0;
				let visibleTotalSum = 0;
				let visibleCount = 0;

				for (let i = 0; i < rawValues.length; i++) {
					if (!chart.getDataVisibility(i)) continue;
					const val = Number(rawValues[i]) || 0;
					visibleTotalAbs += Math.abs(val);
					visibleTotalSum += val;
					visibleCount++;
				}

				if (visibleCount === 0) return;

				const { ctx } = chart;

				// Draw percentage and/or amount labels directly on wedges
				if (opts.onSlices && (opts.includePct || opts.includeAmt) && visibleTotalAbs > 0) {
					const showBoth = opts.includePct && opts.includeAmt;
					// Skip slices that are too narrow to hold text cleanly
					const minAngle = showBoth ? 0.34 : 0.24;

					ctx.save();
					ctx.textAlign = 'center';
					ctx.textBaseline = 'middle';
					ctx.fillStyle = '#ffffff';
					ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
					ctx.shadowBlur = 3;

					meta.data.forEach((element, i) => {
						if (!chart.getDataVisibility(i)) return;
						const val = Number(rawValues[i]) || 0;
						if (Math.abs(val) <= 0) return;

						const arc = element as ArcElement;
						const { x, y, startAngle, endAngle, innerRadius, outerRadius } = arc.getProps(
							['x', 'y', 'startAngle', 'endAngle', 'innerRadius', 'outerRadius'],
							false
						);
						// Narrow x and y from (number | null) to number
						if (x === null || y === null) return;

						const angleSpan = endAngle - startAngle;
						if (angleSpan < minAngle) return;

						const thickness = outerRadius - innerRadius;
						if (opts.isDoughnut && thickness < 28) return;

						const midAngle = (startAngle + endAngle) / 2;
						// Place text centered inside doughnut rings or in the wider outer band of pie slices
						const radius = innerRadius > 0 ? (innerRadius + outerRadius) / 2 : outerRadius * 0.68;
						const labelX = x + Math.cos(midAngle) * radius;
						const labelY = y + Math.sin(midAngle) * radius;

						const pctText = formatPercent((Math.abs(val) / visibleTotalAbs) * 100);
						const amtText = formatAmount(val, true);

						if (showBoth) {
							ctx.font = '700 11px system-ui, -apple-system, sans-serif';
							ctx.fillText(pctText, labelX, labelY - 6);
							ctx.font = '500 10px system-ui, -apple-system, sans-serif';
							ctx.fillText(amtText, labelX, labelY + 7);
						} else {
							ctx.font = '700 11px system-ui, -apple-system, sans-serif';
							ctx.fillText(opts.includePct ? pctText : amtText, labelX, labelY);
						}
					});

					ctx.restore();
				}

				// Draw total summary in the center hole of doughnut charts
				if (opts.isDoughnut && opts.centerTotal) {
					const firstArc = meta.data[0] as ArcElement;
					const { x, y, innerRadius } = firstArc.getProps(['x', 'y', 'innerRadius'], false);
					if (x === null || y === null || innerRadius < 38) return;


					const maxTextWidth = innerRadius * 1.55;
					let totalText = formatAmount(visibleTotalSum, false);

					ctx.save();
					ctx.textAlign = 'center';
					ctx.textBaseline = 'middle';

					ctx.fillStyle = '#64748b';
					ctx.font = '600 10px system-ui, -apple-system, sans-serif';
					ctx.fillText(opts.centerCaption, x, y - 10);

					ctx.fillStyle = '#0f172a';
					ctx.font = '700 20px system-ui, -apple-system, sans-serif';
					if (ctx.measureText(totalText).width > maxTextWidth) {
						totalText = formatAmount(visibleTotalSum, true);
					}
					if (ctx.measureText(totalText).width > maxTextWidth) {
						ctx.font = '700 16px system-ui, -apple-system, sans-serif';
					}
					ctx.fillText(totalText, x, y + 10);

					ctx.restore();
				}
			}
		};
	}

	$effect(() => {
		const canvas = canvasEl;
		const data = prepared;
		const type = chartType;
		const agg = aggregation;
		const customTitle = chartTitle.trim();
		const xLabel = xCol;
		const yLabel = data.metricLabel;
		const includePct = showPercentage;
		const includeAmt = showAmount;
		const onSlices = showOnSlices;
		const centerTotal = showCenterTotal;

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
		} else if (isCircular) {
			const colors = data.labels.map((_, i) => PALETTE[i % PALETTE.length]);
			const centerCaption = agg === 'sum' || agg === 'count' || agg === 'none' ? 'TOTAL' : 'SUM';

			const config: ChartConfiguration<'pie' | 'doughnut'> = {
				type,
				data: {
					labels: data.labels,
					datasets: [
						{
							label: yLabel,
							data: data.values,
							backgroundColor: colors,
							borderColor: '#ffffff',
							borderWidth: 2
						}
					]
				},
				options: {
					responsive: true,
					maintainAspectRatio: false,
					animation: { duration: 280 },
					plugins: {
						legend: {
							display: true,
							position: 'right',
							labels: {
								boxWidth: 14,
								padding: 12,
								font: { size: 12 },
								generateLabels: (chart): LegendItem[] => {
									const dataset = chart.data.datasets[0];
									const labels = chart.data.labels ?? [];
									const rawValues = (dataset?.data ?? []) as number[];
									const bgColors = Array.isArray(dataset?.backgroundColor)
										? dataset.backgroundColor
										: [];

									// Sum only visible slices so percentages always total 100%
									const visibleTotalAbs = rawValues.reduce(
										(sum, val, i) =>
											chart.getDataVisibility(i) ? sum + Math.abs(Number(val) || 0) : sum,
										0
									);

									return labels.map((lbl, i) => {
										const val = Number(rawValues[i]) || 0;
										const isVisible = chart.getDataVisibility(i);
										const baseLabel = String(lbl);
										const suffix = isVisible
											? formatLabelSuffix(val, visibleTotalAbs, includePct, includeAmt)
											: '';

										return {
											text: suffix ? `${baseLabel} — ${suffix}` : baseLabel,
											fillStyle: (bgColors[i] as string | undefined) ?? PALETTE[i % PALETTE.length],
											strokeStyle: '#ffffff',
											lineWidth: 1,
											hidden: !isVisible,
											index: i,
											datasetIndex: 0,
											fontColor: isVisible ? '#334155' : '#94a3b8'
										};
									});
								}
							}
						},
						tooltip: {
							callbacks: {
								label: (ctx) => {
									const val = typeof ctx.parsed === 'number' ? ctx.parsed : 0;
									const rawValues = (ctx.dataset.data ?? []) as number[];
									const visibleTotalAbs = rawValues.reduce(
										(sum, v, i) =>
											ctx.chart.getDataVisibility(i) ? sum + Math.abs(Number(v) || 0) : sum,
										0
									);
									const suffix =
										includePct || includeAmt
											? formatLabelSuffix(val, visibleTotalAbs, includePct, includeAmt)
											: formatLabelSuffix(val, visibleTotalAbs, true, true);
									return ` ${ctx.label}: ${suffix}`;
								}
							}
						},
						title: customTitle
							? { display: true, text: customTitle, font: { size: 15 } }
							: { display: false }
					}
				},
				plugins: [
					whiteBgPlugin,
					createCircularLabelsPlugin({
						isDoughnut: type === 'doughnut',
						includePct,
						includeAmt,
						onSlices,
						centerTotal,
						centerCaption
					})
				]
			};
			chartInstance = new Chart(canvas, config);
		} else {
			const config: ChartConfiguration<'bar' | 'line'> = {
				type,
				data: {
					labels: data.labels,
					datasets: [
						{
							label: yLabel,
							data: data.values,
							backgroundColor:
								type === 'line'
									? 'rgba(79, 70, 229, 0.14)'
									: data.labels.map((_, i) =>
											data.labels.length <= 12 ? PALETTE[i % PALETTE.length] : '#4f46e5'
										),
							borderColor: '#4f46e5',
							borderWidth: type === 'line' ? 2.5 : 0,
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
						legend: { display: false },
						title: customTitle
							? { display: true, text: customTitle, font: { size: 15 } }
							: { display: false }
					},
					scales: {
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

		{#if chartType === 'pie' || chartType === 'doughnut'}
			<div class="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
				<div class="flex flex-wrap items-center gap-4">
					<span class="text-xs font-medium text-slate-600">Data Labels:</span>

					<label class="flex cursor-pointer items-center gap-1.5 text-xs text-slate-700 select-none">
						<input
							type="checkbox"
							bind:checked={showPercentage}
							class="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
						/>
						<span>Percentage (%)</span>
					</label>

					<label class="flex cursor-pointer items-center gap-1.5 text-xs text-slate-700 select-none">
						<input
							type="checkbox"
							bind:checked={showAmount}
							class="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
						/>
						<span>Amount (Value)</span>
					</label>

					<label
						class="flex items-center gap-1.5 text-xs select-none {showPercentage || showAmount
							? 'cursor-pointer text-slate-700'
							: 'cursor-not-allowed text-slate-400'}"
					>
						<input
							type="checkbox"
							bind:checked={showOnSlices}
							disabled={!showPercentage && !showAmount}
							class="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-50"
						/>
						<span>Show on slices</span>
					</label>

					{#if chartType === 'doughnut'}
						<label class="flex cursor-pointer items-center gap-1.5 text-xs text-slate-700 select-none">
							<input
								type="checkbox"
								bind:checked={showCenterTotal}
								class="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
							/>
							<span>Center total</span>
						</label>
					{/if}
				</div>

				<span class="text-[11px] text-slate-400">
					Small slices appear in the legend &amp; hover tooltip to avoid overlap.
				</span>
			</div>
		{/if}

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
