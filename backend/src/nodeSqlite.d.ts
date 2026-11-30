// @types/node 20 does not know `node:sqlite`; only what the backend uses.
declare module "node:sqlite" {
	interface StatementSync {
		all(...params: unknown[]): unknown[];
		run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
		columns(): Array<{ name: string }>;
		readonly sourceSQL: string;
		setReadBigInts(on: boolean): void;
	}
	export class DatabaseSync {
		constructor(path: string | URL);
		exec(sql: string): void;
		prepare(sql: string): StatementSync;
		close(): void;
	}
	export function backup(
		source: DatabaseSync,
		path: string,
		options?: { rate?: number },
	): Promise<number>;
}
