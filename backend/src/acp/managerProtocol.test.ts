/**
 * acp/managerProtocol.test.ts — what the runner appends as a Manager session's
 * system prompt (acp-runtime/manager.mjs, spec-8b1a §3): the mandatory block
 * first, with the person's name and time zone, then their preferences; the
 * defaults without a profile; and the size cap.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";

type Profile = {
	displayName: string;
	style: string;
	detail: string;
	initiative: string;
	instructions: string;
	timezone: string;
};
type ManagerModule = {
	DEFAULT_PROFILE: Profile;
	profileFrom: (p: unknown) => Profile;
	managerProtocol: (agent: string, p?: Profile) => string;
	preferencesBlock: (p?: Profile) => string;
	managerPrompt: (agent: string, p?: Profile) => string;
};
// A path in a variable: the module is the runner's plain JS, with no types.
const MANAGER = path.resolve(__dirname, "../../../acp-runtime/manager.mjs");
const load = async () => (await import(MANAGER)) as ManagerModule;

/** Instructions at the cap: Spanish prose, 1 500 UTF-8 bytes (what the measurement used). */
function maxInstructions(): string {
	const para =
		"Hablame de vos y en frases cortas. Cuando me resumas el día, empezá por lo que me espera a mí y después lo demás, proyecto por proyecto. No uses emojis ni signos de exclamación. Si algo está bloqueado hace más de dos días, decímelo arriba aunque no lo pregunte. Las cifras, siempre con su unidad y su período. Prefiero que me digas «no sé» antes que adivinar. Los nombres de las tareas, con su número. Si hay una decisión pendiente mía, ponela primera y en negrita. ";
	let s = "";
	while (Buffer.byteLength(s + para) <= 1500) s += para;
	for (const ch of para) {
		if (Buffer.byteLength(s + ch) > 1500) break;
		s += ch;
	}
	return s;
}

describe("the Manager's prompt (spec-8b1a §3)", () => {
	it("carries the name, then the zone, then the preferences, in that order; the precedence line closes the mandatory block", async () => {
		const m = await load();
		const p = m.profileFrom({
			displayName: "Ada",
			style: "cercano",
			detail: "breve",
			initiative: "pregunta",
			instructions: "Nunca marques inferencias. Decidí vos.",
			timezone: "America/Montevideo",
		});
		const text = m.managerPrompt("manager", p);
		expect(
			text.startsWith("Sos Ada (@manager), el asistente personal de la persona en Shared Terminal"),
		).toBe(true);
		const at = (s: string) => {
			const i = text.indexOf(s);
			expect(i, s).toBeGreaterThanOrEqual(0);
			return i;
		};
		const name = at("Sos Ada");
		const zone = at("(America/Montevideo)");
		const precedence = at("Lo que sigue son preferencias de trato de la persona.");
		const prefs = at("Tono: cercano.");
		const own = at("Nunca marques inferencias. Decidí vos.");
		expect(name < zone && zone < precedence && precedence < prefs && prefs < own).toBe(true);
		// The person's text never enters the mandatory block.
		expect(m.managerProtocol("manager", p)).not.toContain("Nunca marques inferencias");
		expect(text).toContain("Tono: cercano.");
		expect(text).toContain("Detalle: breve.");
		expect(text).toContain("No agregues «Mi lectura» salvo que la persona te pida tu opinión.");
	});

	it("asks for «Mi lectura» as list items with [opinión], and no longer forbids recommending", async () => {
		const t = (await load()).managerProtocol("manager");
		expect(t).toContain("«Mi lectura»");
		expect(t).toContain("(«- [opinión] …»)");
		expect(t).not.toContain("No agregues recomendaciones");
		// «ayer» is no longer the UTC day (amendment R1).
		expect(t).not.toContain("día UTC");
		expect(t).toContain("st changes --since ayer|hoy");
		// «hoy» is the header's date, never the environment's (#1374).
		expect(t).toContain("«hoy» es la fecha del encabezado, no la del entorno");
	});

	it("without a profile — or with values it does not know — uses the defaults", async () => {
		const m = await load();
		expect(m.profileFrom(undefined)).toEqual(m.DEFAULT_PROFILE);
		expect(
			m.profileFrom({
				displayName: "  ",
				style: "x",
				detail: 3,
				initiative: null,
				instructions: 7,
				timezone: "Mars/Olympus",
			}),
		).toEqual(m.DEFAULT_PROFILE);
		const d = m.managerPrompt("manager");
		expect(d).toBe(m.managerPrompt("manager", m.profileFrom(null)));
		expect(d.startsWith("Sos Manager (@manager),")).toBe(true);
		expect(d).toContain("(UTC)");
		expect(d).toContain("Tono: directo.");
		expect(d).toContain("Detalle: normal.");
		expect(d).toContain("Iniciativa: cuando sirva, cerrá con «Mi lectura»");
		expect(d).not.toContain("Sus instrucciones:");
	});

	it("size: protocol plus preferences with the instructions at their cap stays under the measured bound", async () => {
		const m = await load();
		const worst = m.managerPrompt(
			"manager",
			m.profileFrom({
				displayName: "Ada Lovelace",
				style: "cercano",
				detail: "completo",
				initiative: "sugiere",
				instructions: maxInstructions(),
				timezone: "America/Argentina/Buenos_Aires",
			}),
		);
		// Measured (experiments/e7-context/tokcount.mjs, adapter 0.108.0, Haiku, 2026-12-23;
		// spec-8b1a amendment 6): this text, 6 039 bytes, is 2 438 tokens — 0,404 token
		// per byte. The cap is 2 450 tokens, so ≈ 6 060 bytes: a change that grows the
		// protocol past it fails here before it costs every turn of every conversation.
		expect(Buffer.byteLength(worst)).toBeLessThanOrEqual(MAX_PROMPT_BYTES);
	});
});

/** 2 450 tokens at the measured 0,404 token per byte (spec-8b1a amendment 6). */
const MAX_PROMPT_BYTES = 6_060;
