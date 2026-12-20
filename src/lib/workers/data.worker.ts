import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from 'sql.js';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import type {
	CellValue,
	CleanAction,
	ColumnInfo,
	ExportFormat,
	TableSchema,
	WorkerRequest,
	WorkerResponse
} from '../types/data';

let SQL: SqlJsStatic | null = null;
let db: Database | null = null;

const workerScope = self as unknown as Worker;

function send(message: WorkerResponse, transfer?: Transferable[]) {
	if (transfer && transfer.length > 0) {
		workerScope.postMessage(message, transfer);
	} else {
		workerScope.postMessage(message);
	}
}

function escapeIdent(name: string): string {
	return `"${name.replace(/"/g, '""')}"`;
}

function formatDate(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	const hasTime = date.getHours() !== 0 || date.getMinutes() !== 0 || date.getSeconds() !== 0;
	if (!hasTime) return datePart;
	return `${datePart} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function normalizeCell(value: unknown): SqlValue {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return formatDate(value);
	if (typeof value === 'boolean') return value ? 1 : 0;
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value === 'string') {
		const trimmed = value;
		return trimmed === '' ? null : trimmed;
	}
	return String(value);
}

function toDisplayCell(value: SqlValue): CellValue {
	if (value === null || value === undefined) return null;
	if (value instanceof Uint8Array) return `[BLOB ${value.byteLength} B]`;
	return value;
}

function inferColumnType(values: SqlValue[]): 'INTEGER' | 'REAL' | 'TEXT' {
	const sampleLimit = 500;
	let checked = 0;
	let hasReal = false;

	for (const raw of values) {
		if (raw === null || raw === undefined) continue;
		if (typeof raw === 'number') {
			if (!Number.isInteger(raw)) hasReal = true;
			checked++;
		} else if (typeof raw === 'string') {
			const s = raw.trim();
			if (s === '') continue;

			// Preserving leading zeros (in mobile numbers / postal codes / SKUs) by treating them as TEXT
			if (/^0\d+$/.test(s)) return 'TEXT';

			if (/^-?(?:0|[1-9]\d*)$/.test(s)) {
				const num = Number(s);
				// Retain long IDs to avoid loss of precision
				if (!Number.isSafeInteger(num)) return 'TEXT';
			} else if (/^-?(?:0|[1-9]\d*)\.\d+$/.test(s)) {
				const num = Number(s);
				if (!Number.isFinite(num)) return 'TEXT';
				hasReal = true;
			} else {
				return 'TEXT';
			}
			checked++;
		} else {
			return 'TEXT';
		}

		if (checked >= sampleLimit) break;
	}

	if (checked === 0) return 'TEXT';
	return hasReal ? 'REAL' : 'INTEGER';
}

function castValueForType(value: SqlValue, colType: 'INTEGER' | 'REAL' | 'TEXT'): SqlValue {
	if (value === null || value === undefined) return null;
	if (colType === 'TEXT') return typeof value === 'string' ? value : String(value);
	if (typeof value === 'number') return value;
	if (typeof value === 'string') {
		const num = Number(value.trim());
		return Number.isFinite(num) ? num : value;
	}
	return String(value);
}

function sanitizeTableName(rawName: string, existingNames: string[]): string {
	let base = rawName
		.replace(/\.[^/.]+$/, '')
		.trim()
		.replace(/[^a-zA-Z0-9_]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.toLowerCase();

	if (!base) base = 'table_data';
	if (/^\d/.test(base)) base = `t_${base}`;

	let candidate = base;
	let counter = 2;
	while (existingNames.some((n) => n.toLowerCase() === candidate.toLowerCase())) {
		candidate = `${base}_${counter}`;
		counter++;
	}
	return candidate;
}

function sanitizeColumnNames(rawHeaders: string[]): string[] {
	const result: string[] = [];

	rawHeaders.forEach((raw, idx) => {
		const base = String(raw ?? '').trim() || `column_${idx + 1}`;
		let candidate = base;
		let counter = 2;
		while (result.some((c) => c.toLowerCase() === candidate.toLowerCase())) {
			candidate = `${base}_${counter}`;
			counter++;
		}
		result.push(candidate);
	});

	return result;
}

function getSchema(): TableSchema[] {
	if (!db) return [];

	const tablesRes = db.exec(
		`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`
	);
	if (tablesRes.length === 0) return [];

	const schemas: TableSchema[] = [];

	for (const row of tablesRes[0].values) {
		const tableName = String(row[0]);
		const quoted = escapeIdent(tableName);

		const infoRes = db.exec(`PRAGMA table_info(${quoted});`);
		const columns: ColumnInfo[] =
			infoRes.length > 0
				? infoRes[0].values.map((colRow) => ({
						name: String(colRow[1]),
						type: String(colRow[2] || 'TEXT').toUpperCase(),
						notNull: Number(colRow[3]) === 1,
						isPrimaryKey: Number(colRow[5]) > 0
					}))
				: [];

		const countRes = db.exec(`SELECT COUNT(*) FROM ${quoted};`);
		const rowCount = countRes.length > 0 ? Number(countRes[0].values[0][0]) : 0;

		schemas.push({
			name: tableName,
			rowCount,
			columns
		});
	}

	return schemas;
}

function ensureDb(): Database {
	if (!SQL) {
		throw new Error('SQLite engine is not initialized yet.');
	}
	if (!db) {
		db = new SQL.Database();
	}
	return db;
}

function insertTabularData(
	rawTableName: string,
	rawHeaders: string[],
	rawRows: Record<string, unknown>[]
): string {
	const database = ensureDb();
	const existingNames = getSchema().map((t) => t.name);
	const tableName = sanitizeTableName(rawTableName, existingNames);
	const columns = sanitizeColumnNames(rawHeaders);

	if (columns.length === 0) {
		throw new Error(`No columns detected in "${rawTableName}".`);
	}

	// Normalize all cells according to the order of the headers
	const normalizedRows: SqlValue[][] = rawRows.map((row) =>
		rawHeaders.map((header) => normalizeCell(row[header]))
	);

	// Determine the type for each column based on a data sample
	const columnTypes = columns.map((_, colIdx) => {
		const colValues = normalizedRows.map((r) => r[colIdx]);
		return inferColumnType(colValues);
	});

	const colDefs = columns.map((col, idx) => `${escapeIdent(col)} ${columnTypes[idx]}`).join(', ');
	const quotedTable = escapeIdent(tableName);
	const quotedCols = columns.map(escapeIdent).join(', ');
	const placeholders = columns.map(() => '?').join(', ');

	database.run(`CREATE TABLE ${quotedTable} (${colDefs});`);

	if (normalizedRows.length > 0) {
		database.run('BEGIN TRANSACTION;');
		const stmt = database.prepare(`INSERT INTO ${quotedTable} (${quotedCols}) VALUES (${placeholders});`);
		try {
			for (const row of normalizedRows) {
				const typedRow = row.map((val, colIdx) => castValueForType(val, columnTypes[colIdx]));
				stmt.run(typedRow);
			}
			stmt.free();
			database.run('COMMIT;');
		} catch (err) {
			stmt.free();
			database.run('ROLLBACK;');
			database.run(`DROP TABLE IF EXISTS ${quotedTable};`);
			throw err;
		}
	}

	return tableName;
}

async function handleLoadFile(id: string, file: File, replaceDb?: boolean) {
	if (!SQL) throw new Error('SQLite engine is not initialized yet.');

	const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
	const importedTables: string[] = [];

	if (ext === 'sqlite' || ext === 'db' || ext === 'sqlite3') {
		const buffer = await file.arrayBuffer();
		if (db) db.close();
		db = new SQL.Database(new Uint8Array(buffer));
		const schema = getSchema();
		send({
			id,
			type: 'FILE_LOADED',
			fileName: file.name,
			importedTables: schema.map((t) => t.name),
			schema,
			message: `Loaded SQLite database with ${schema.length} table(s).`
		});
		return;
	}

	if (replaceDb && db) {
		db.close();
		db = new SQL.Database();
	}

	if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
		const text = (await file.text()).replace(/^\uFEFF/, '');
		const parsed = Papa.parse<Record<string, unknown>>(text, {
			header: true,
			skipEmptyLines: 'greedy',
			dynamicTyping: false
		});

		const headers =
			parsed.meta.fields && parsed.meta.fields.length > 0
				? parsed.meta.fields
				: parsed.data.length > 0
					? Object.keys(parsed.data[0])
					: [];

		const tableName = insertTabularData(file.name, headers, parsed.data);
		importedTables.push(tableName);
	} else if (ext === 'xlsx' || ext === 'xls') {
		const buffer = await file.arrayBuffer();
		const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });

		if (workbook.SheetNames.length === 0) {
			throw new Error('The Excel file does not contain any sheets.');
		}

		for (const sheetName of workbook.SheetNames) {
			const sheet = workbook.Sheets[sheetName];
			if (!sheet) continue;

			const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
				header: 1,
				defval: null,
				raw: true,
				blankrows: false
			});

			if (matrix.length === 0) continue;

			const rawHeaders = (matrix[0] ?? []).map((h, i) =>
				h !== null && h !== undefined && String(h).trim() !== ''
					? String(h)
					: `column_${i + 1}`
			);

			const objectRows: Record<string, unknown>[] = [];
			for (let r = 1; r < matrix.length; r++) {
				const arrRow = matrix[r] ?? [];
				const obj: Record<string, unknown> = {};
				rawHeaders.forEach((header, cIdx) => {
					obj[header] = arrRow[cIdx] ?? null;
				});
				objectRows.push(obj);
			}

			const baseName =
				workbook.SheetNames.length === 1
					? file.name
					: `${file.name.replace(/\.[^/.]+$/, '')}_${sheetName}`;

			const tableName = insertTabularData(baseName, rawHeaders, objectRows);
			importedTables.push(tableName);
		}
	} else {
		throw new Error(`Unsupported file format ".${ext}". Please upload CSV, Excel, or SQLite files.`);
	}

	const schema = getSchema();
	send({
		id,
		type: 'FILE_LOADED',
		fileName: file.name,
		importedTables,
		schema,
		message: `Imported ${importedTables.length} table(s) from ${file.name}.`
	});
}

function handleQuery(id: string, sql: string) {
	const database = ensureDb();
	const trimmed = sql.trim();
	if (!trimmed) {
		throw new Error('SQL query cannot be empty.');
	}

	const start = performance.now();
	const results = database.exec(trimmed);
	const executionMs = Number((performance.now() - start).toFixed(2));

	const upperFirstWord = trimmed.replace(/^--.*$/gm, '').trim().split(/\s+/)[0]?.toUpperCase() ?? '';
	const isReadStatement =
		upperFirstWord === 'SELECT' ||
		upperFirstWord === 'WITH' ||
		upperFirstWord === 'PRAGMA' ||
		upperFirstWord === 'EXPLAIN' ||
		results.length > 0;

	if (isReadStatement && results.length > 0) {
		const lastResult = results[results.length - 1];
		const rows: CellValue[][] = lastResult.values.map((row) => row.map(toDisplayCell));
		send({
			id,
			type: 'QUERY_RESULT',
			result: {
				columns: lastResult.columns,
				rows,
				rowCount: rows.length,
				executionMs,
				statementType: 'select'
			}
		});
		return;
	}

	const affectedRows = database.getRowsModified();
	send({
		id,
		type: 'QUERY_RESULT',
		result: {
			columns: [],
			rows: [],
			rowCount: 0,
			executionMs,
			statementType: 'modify',
			affectedRows
		},
		schema: getSchema()
	});
}

function handleCleanTable(id: string, tableName: string, action: CleanAction) {
	const database = ensureDb();
	const schema = getSchema();
	const table = schema.find((t) => t.name === tableName);
	if (!table) {
		throw new Error(`Table "${tableName}" not found.`);
	}

	const quotedTable = escapeIdent(tableName);
	const columns = table.columns.map((c) => c.name);
	let affectedRows = 0;
	let message = '';

	if (action.type === 'trim_whitespace') {
		database.run('BEGIN TRANSACTION;');
		try {
			for (const col of columns) {
				const qCol = escapeIdent(col);
				database.run(
					`UPDATE ${quotedTable} SET ${qCol} = TRIM(${qCol}) WHERE typeof(${qCol}) = 'text' AND ${qCol} != TRIM(${qCol});`
				);
				affectedRows += database.getRowsModified();
			}
			database.run('COMMIT;');
		} catch (err) {
			database.run('ROLLBACK;');
			throw err;
		}
		message = `Trimmed whitespace in ${affectedRows} cell(s).`;
	} else if (action.type === 'remove_empty_rows') {
		const condition = columns
			.map((col) => {
				const qCol = escapeIdent(col);
				return `(${qCol} IS NULL OR TRIM(CAST(${qCol} AS TEXT)) = '')`;
			})
			.join(' AND ');

		database.run(`DELETE FROM ${quotedTable} WHERE ${condition};`);
		affectedRows = database.getRowsModified();
		message = `Removed ${affectedRows} empty row(s).`;
	} else if (action.type === 'deduplicate') {
		const groupCols = columns.map(escapeIdent).join(', ');
		database.run(
			`DELETE FROM ${quotedTable} WHERE rowid NOT IN (SELECT MIN(rowid) FROM ${quotedTable} GROUP BY ${groupCols});`
		);
		affectedRows = database.getRowsModified();
		message = `Removed ${affectedRows} duplicate row(s).`;
	} else if (action.type === 'fill_nulls') {
		const targetCols = action.column ? [action.column] : columns;
		database.run('BEGIN TRANSACTION;');
		try {
			for (const col of targetCols) {
				const qCol = escapeIdent(col);
				database.run(
					`UPDATE ${quotedTable} SET ${qCol} = ? WHERE ${qCol} IS NULL OR TRIM(CAST(${qCol} AS TEXT)) = '';`,
					[action.value]
				);
				affectedRows += database.getRowsModified();
			}
			database.run('COMMIT;');
		} catch (err) {
			database.run('ROLLBACK;');
			throw err;
		}
		message = `Filled ${affectedRows} empty cell(s) with "${action.value}".`;
	}

	send({
		id,
		type: 'TABLE_CLEANED',
		tableName,
		affectedRows,
		message,
		schema: getSchema()
	});
}

function handleExport(
	id: string,
	format: ExportFormat,
	tableName?: string,
	sql?: string,
	customName?: string
) {
	const database = ensureDb();
	const baseName = (customName ?? tableName ?? 'export').replace(/\.[^/.]+$/, '');

	if (format === 'sqlite') {
		const exported = database.export();
		const copy = exported.slice();
		send(
			{
				id,
				type: 'EXPORT_READY',
				buffer: copy.buffer,
				mimeType: 'application/x-sqlite3',
				fileName: `${baseName}.sqlite`
			},
			[copy.buffer]
		);
		return;
	}

	const query = sql?.trim() || (tableName ? `SELECT * FROM ${escapeIdent(tableName)};` : '');
	if (!query) {
		throw new Error('Specify a table or SQL query to export.');
	}

	const res = database.exec(query);
	const columns = res.length > 0 ? res[res.length - 1].columns : [];
	const rows = res.length > 0 ? res[res.length - 1].values.map((r) => r.map(toDisplayCell)) : [];

	const encoder = new TextEncoder();

	if (format === 'csv') {
		const csv = Papa.unparse({ fields: columns, data: rows });
		const bytes = encoder.encode('\uFEFF' + csv);
		send(
			{
				id,
				type: 'EXPORT_READY',
				buffer: bytes.buffer,
				mimeType: 'text/csv;charset=utf-8',
				fileName: `${baseName}.csv`
			},
			[bytes.buffer]
		);
	} else if (format === 'json') {
		const objects = rows.map((row) => {
			const obj: Record<string, CellValue> = {};
			columns.forEach((col, i) => {
				obj[col] = row[i];
			});
			return obj;
		});
		const bytes = encoder.encode(JSON.stringify(objects, null, 2));
		send(
			{
				id,
				type: 'EXPORT_READY',
				buffer: bytes.buffer,
				mimeType: 'application/json;charset=utf-8',
				fileName: `${baseName}.json`
			},
			[bytes.buffer]
		);
	} else if (format === 'xlsx') {
		const aoa: (string | number | null)[][] = [columns, ...rows];
		const ws = XLSX.utils.aoa_to_sheet(aoa);
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Data');
		const arrayOut = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
		const copy = new Uint8Array(arrayOut).slice();
		send(
			{
				id,
				type: 'EXPORT_READY',
				buffer: copy.buffer,
				mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
				fileName: `${baseName}.xlsx`
			},
			[copy.buffer]
		);
	}
}

workerScope.onmessage = async (e: MessageEvent<WorkerRequest>) => {
	const req = e.data;

	try {
		switch (req.type) {
			case 'INIT': {
				SQL = await initSqlJs({
					locateFile: () => req.wasmUrl
				});
				if (!db) {
					db = new SQL.Database();
				}
				send({ id: req.id, type: 'READY' });
				break;
			}
			case 'LOAD_FILE': {
				await handleLoadFile(req.id, req.file, req.replaceDb);
				break;
			}
			case 'QUERY': {
				handleQuery(req.id, req.sql);
				break;
			}
			case 'CLEAN_TABLE': {
				handleCleanTable(req.id, req.tableName, req.action);
				break;
			}
			case 'DROP_TABLE': {
				const database = ensureDb();
				database.run(`DROP TABLE IF EXISTS ${escapeIdent(req.tableName)};`);
				send({
					id: req.id,
					type: 'SCHEMA_UPDATED',
					schema: getSchema(),
					message: `Dropped table "${req.tableName}".`
				});
				break;
			}
			case 'RESET_DB': {
				if (db) db.close();
				if (SQL) db = new SQL.Database();
				send({
					id: req.id,
					type: 'SCHEMA_UPDATED',
					schema: [],
					message: 'Workspace cleared.'
				});
				break;
			}
			case 'EXPORT_DATA': {
				handleExport(req.id, req.format, req.tableName, req.sql, req.fileName);
				break;
			}
		}
	} catch (err) {
		send({
			id: req.id,
			type: 'ERROR',
			error: err instanceof Error ? err.message : 'Unexpected worker error.'
		});
	}
};
