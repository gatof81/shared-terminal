// npm run lint:design — the design system's CI check (#137); the rules and
// their reasons live in src/designLint.ts, the exceptions in DESIGN.md §18.
// Run by Node itself (type stripping): erasable TypeScript only.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cssFindings, judge, parseExceptions, tokenFindings } from "../src/designLint.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const stylesDir = join(repo, "frontend", "src", "styles");
const md = readFileSync(join(repo, "DESIGN.md"), "utf8");

const findings = readdirSync(stylesDir)
	.filter((f) => f.endsWith(".css"))
	.sort()
	.flatMap((f) =>
		cssFindings(`frontend/src/styles/${f}`, readFileSync(join(stylesDir, f), "utf8")),
	);
const css = judge(findings, parseExceptions(md));
const tokens = tokenFindings(md, readFileSync(join(stylesDir, "tokens.css"), "utf8"));

const errors = [...css.errors, ...tokens.errors];
for (const w of [...css.warnings, ...tokens.warnings]) console.warn(`aviso: ${w}`);
for (const e of errors) console.error(`${e.file}:${e.line} [${e.rule}] ${e.message}`);
if (errors.length > 0) {
	console.error(`\nlint:design: ${errors.length} error(es).`);
	process.exit(1);
}
console.log("lint:design: sin errores.");
