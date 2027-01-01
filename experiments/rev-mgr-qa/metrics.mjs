// Per scenario (S label): Manager turns, tool calls, input / cache read / cache write / output, cache share, latency.
import { readFileSync } from "node:fs";
const t = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.msgs);
const by = {};
for (const r of t) {
	const k = `${r.S} [${r.protocol ?? "hoy"}]`;
	const s = (by[k] ??= { phrases: 0, mgrTurns: 0, teamTurns: 0, tools: 0, in: 0, cr: 0, cw: 0, out: 0, teamTok: 0, lat: [], encargos: 0, toPerson: 0 });
	if (!/^MANUAL/.test(r.label)) s.phrases++;
	for (const m of r.msgs) {
		const tk = m.tokens;
		if (m.to === "manager") {
			s.mgrTurns++; s.toPerson++; s.tools += (m.tools ?? []).length;
			s.in += tk.input; s.cr += tk.cacheRead; s.cw += tk.cacheWrite; s.out += tk.output;
			if (m.started && m.finished) s.lat.push((Date.parse(m.finished) - Date.parse(m.started)) / 1000);
		} else { s.teamTurns++; s.teamTok += tk.total; if (m.from === "manager") s.encargos++; }
	}
}
for (const [k, s] of Object.entries(by)) {
	const tot = s.in + s.cr + s.cw + s.out;
	const lat = s.lat.sort((a, b) => a - b);
	console.log(`${k}: frases ${s.phrases}, turnos Ada ${s.mgrTurns}, herramientas ${s.tools}, encargos ${s.encargos}, entrada ${s.in}, caché leída ${s.cr}, caché escrita ${s.cw}, salida ${s.out}, total Ada ${tot}, % caché ${tot ? Math.round((100 * s.cr) / (s.in + s.cr + s.cw)) : 0}, latencia p50 ${lat[Math.floor(lat.length / 2)] ?? "-"} s, equipos ${s.teamTok}, total ${tot + s.teamTok}`);
}
