declare module "node:sqlite" { export class DatabaseSync { constructor(p: string); exec(s: string): void; prepare(s: string): { all(...p: unknown[]): unknown[] }; } }
