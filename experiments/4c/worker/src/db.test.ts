import { mkdtempSync } from "node:fs";
import { expect, it } from "vitest";
import { check, start } from "./db.js";
it("self-contained worker", async () => { const r = await check(`${mkdtempSync("/tmp/4c-w-")}/x`); console.log(r); expect(r).toContain('"errcode":2067'); });
it("worker with ./dep.js import", async () => { const r = await start("dbWorkerImports").then((x) => x.ready, (e) => `FAIL ${e.message.split("\n")[0]}`); console.log(r); });
it('worker with import "node:sqlite"', async () => { console.log(await start("dbWorkerImport", { workerData: { path: `${mkdtempSync("/tmp/4c-w-")}/x` } }).then((x) => x.ready, (e) => `FAIL ${e.message.split("\n")[0]}`)); });
it("./dep.js import + execArgv tsx", async () => { console.log(await start("dbWorkerImports", { execArgv: ["--import", "tsx"] }).then((x) => x.ready, (e) => `FAIL ${e.message.split("\n")[0]}`)); });
