export type CellValue = string | number | null;

export interface ColumnInfo {
	name: string;
	type: string;
	notNull: boolean;
	isPrimaryKey: boolean;
}

export interface TableSchema {
	name: string;
	rowCount: number;
	columns: ColumnInfo[];
}

export interface QueryResultData {
	columns: string[];
	rows: CellValue[][];
	rowCount: number;
	executionMs: number;
	statementType: 'select' | 'modify';
	affectedRows?: number;
}

export type CleanAction =
	| { type: 'trim_whitespace' }
	| { type: 'remove_empty_rows' }
	| { type: 'deduplicate' }
	| { type: 'fill_nulls'; column?: string; value: string };

export type ExportFormat = 'csv' | 'xlsx' | 'json' | 'sqlite';

export type WorkerRequest =
	| { id: string; type: 'INIT'; wasmUrl: string }
	| { id: string; type: 'LOAD_FILE'; file: File; replaceDb?: boolean }
	| { id: string; type: 'QUERY'; sql: string }
	| { id: string; type: 'CLEAN_TABLE'; tableName: string; action: CleanAction }
	| { id: string; type: 'DROP_TABLE'; tableName: string }
	| { id: string; type: 'RESET_DB' }
	| {
			id: string;
			type: 'EXPORT_DATA';
			format: ExportFormat;
			tableName?: string;
			sql?: string;
			fileName?: string;
	  };

export type WorkerResponse =
	| { id: string; type: 'READY' }
	| {
			id: string;
			type: 'FILE_LOADED';
			fileName: string;
			importedTables: string[];
			schema: TableSchema[];
			message: string;
	  }
	| { id: string; type: 'QUERY_RESULT'; result: QueryResultData; schema?: TableSchema[] }
	| {
			id: string;
			type: 'TABLE_CLEANED';
			tableName: string;
			affectedRows: number;
			message: string;
			schema: TableSchema[];
	  }
	| { id: string; type: 'SCHEMA_UPDATED'; schema: TableSchema[]; message?: string }
	| {
			id: string;
			type: 'EXPORT_READY';
			buffer: ArrayBuffer;
			mimeType: string;
			fileName: string;
	  }
	| { id: string; type: 'ERROR'; error: string };
