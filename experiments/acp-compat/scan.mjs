#!/usr/bin/env node
// Looks for anything of a login in the probe's evidence before it is read or published:
//   node scan.mjs <auth.json> <file or dir>… [--fix]
// Marks: every string in auth.json (≥ 8 chars), every string inside its JWTs
// (account id, user id, e-mail…), and the generic shapes of a token. Prints
// only where and which kind, NEVER the value. --fix replaces each hit with
// [REDACTED] in place. Exit 1 when something was found (and not fixed).
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const fix = argv.includes("--fix");
const [authFile, ...targets] = argv.filter((a) => a !== "--fix");
if (!authFile || !targets.length) {
	console.error("usage: node scan.mjs <auth.json> <file or dir>… [--fix]");
	process.exit(2);
}

const marks = new Map(); // value → kind
const leaves = (v, kind, min) => {
	if (typeof v === "string") {
		if (v.length >= min) marks.set(v, kind);
		const parts = v.split(".");
		// A JWT: its payload's strings are personal data too (e-mail, ids).
		if (parts.length === 3 && v.startsWith("eyJ")) {
			try {
				leaves(JSON.parse(Buffer.from(parts[1], "base64url").toString()), `${kind}/jwt`, 6);
			} catch {}
		}
	} else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) leaves(x, k, min);
};
if (existsSync(authFile)) leaves(JSON.parse(readFileSync(authFile, "utf8")), "auth.json", 8);
else console.error(`(sin ${authFile}: solo formas genéricas)`);
// Values that are not personal (booleans as text, plan names, dates) would only add noise.
for (const v of marks.keys()) if (/^(true|false|null|chatgpt|apikey|plus|pro|free)$/i.test(v) || /^\d{4}-\d\d-\d\dT/.test(v)) marks.delete(v);
const shapes = [
	["jwt", /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g],
	["openai-key", /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g],
	["token-field", /"(?:access_token|refresh_token|id_token)"\s*:\s*"[^"]{8,}"/g],
];

const files = (p) => {
	const st = statSync(p);
	return st.isDirectory() ? readdirSync(p).flatMap((f) => files(join(p, f))) : st.isFile() ? [p] : [];
};
let found = 0;
for (const f of targets.flatMap(files)) {
	let text = readFileSync(f, "utf8");
	const hits = {};
	for (const [v, kind] of marks) {
		const n = text.split(v).length - 1;
		if (n) {
			hits[kind] = (hits[kind] ?? 0) + n;
			if (fix) text = text.replaceAll(v, "[REDACTED]");
		}
	}
	for (const [kind, re] of shapes) {
		const n = (text.match(re) ?? []).length;
		if (n) {
			hits[kind] = (hits[kind] ?? 0) + n;
			if (fix) text = text.replace(re, "[REDACTED]");
		}
	}
	if (Object.keys(hits).length) {
		found++;
		console.log(`${f}: ${JSON.stringify(hits)}${fix ? " → redactado" : ""}`);
		if (fix) writeFileSync(f, text);
	}
}
console.log(`${marks.size} marcas de auth.json; ${found} archivo(s) con coincidencias`);
process.exit(found && !fix ? 1 : 0);
