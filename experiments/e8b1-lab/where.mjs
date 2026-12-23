#!/usr/bin/env node
// Where each CANARIO-* and the Manager's protocol land in logged requests (proxy.mjs):
// system block index, or message index/role. Usage: where.mjs <req.json>...
import { readFileSync } from "node:fs";

const MARKS = /CANARIO-[A-Z-]+|Sos .+? \(@[\w-]+\), el asistente|\[st-protocolo\]|BLOQUE-PERSONAL/g;
const flat = (c) => (typeof c === "string" ? c : (c ?? []).map((b) => b.text ?? (b.content ? flat(b.content) : "")).join("\n"));
for (const f of process.argv.slice(2)) {
	const { body } = JSON.parse(readFileSync(f, "utf8"));
	const sys = typeof body.system === "string" ? [{ text: body.system }] : (body.system ?? []);
	const found = [];
	sys.forEach((b, i) => {
		for (const m of new Set(b.text.match(MARKS) ?? [])) found.push(`system[${i}] (${b.text.length} chars${b.cache_control ? ", cache" : ""}): ${m}`);
	});
	(body.messages ?? []).forEach((msg, i) => {
		const t = flat(msg.content);
		for (const m of new Set(t.match(MARKS) ?? [])) found.push(`messages[${i}] ${msg.role}: ${m}`);
	});
	const tools = (body.tools ?? []).map((t) => t.name);
	console.log(`${f}: model ${body.model}, ${sys.length} system blocks, ${body.messages?.length} messages, tools [${tools.join(",")}]`);
	for (const x of found) console.log(`  ${x}`);
}
