import { describe, expect, it } from "vitest";
import { cssFindings, declarations, judge, parseExceptions, tokenFindings } from "./designLint.js";

const TABLE = `
## 18. Deuda conocida

### Excepciones del chequeo \`lint:design\`

Texto.

| Archivo | Regla | Tipo | Máximo | Motivo |
|---|---|---|---|---|
| \`frontend/src/styles/tokens.css\` | COL-1 | permanente | — | define los valores |
| \`frontend/src/styles/acp-chat.css\` | COL-1 | deuda | 2 | \`#fff\` del avatar |

## 19. Otra cosa
| a | b |
`;

describe("parseExceptions (#137: the table is read from DESIGN.md)", () => {
	it("reads every row after the heading, and stops at the table's end", () => {
		expect(parseExceptions(TABLE)).toEqual([
			{
				file: "frontend/src/styles/tokens.css",
				rule: "COL-1",
				kind: "permanente",
				max: null,
				reason: "define los valores",
			},
			{
				file: "frontend/src/styles/acp-chat.css",
				rule: "COL-1",
				kind: "deuda",
				max: 2,
				reason: "`#fff` del avatar",
			},
		]);
	});

	it("refuses what it would misread", () => {
		expect(() => parseExceptions("# DESIGN")).toThrow(/no «### Excepciones/);
		const bad = (row: string) =>
			TABLE.replace(
				"| `frontend/src/styles/acp-chat.css` | COL-1 | deuda | 2 | `#fff` del avatar |",
				row,
			);
		expect(() => parseExceptions(bad("| `x.css` | COL-9 | deuda | 2 | m |"))).toThrow(
			/unknown rule/,
		);
		expect(() => parseExceptions(bad("| `x.css` | COL-1 | quizás | 2 | m |"))).toThrow(/type/);
		expect(() => parseExceptions(bad("| `x.css` | COL-1 | deuda | — | m |"))).toThrow(
			/needs a maximum/,
		);
		expect(() => parseExceptions(bad("| `x.css` | COL-1 | deuda | 2,5 | m |"))).toThrow(
			/whole number/,
		);
		expect(() => parseExceptions(bad("| `x.css` | COL-1 | deuda |"))).toThrow(/5 cells/);
	});
});

describe("cssFindings", () => {
	const rules = (css: string) => cssFindings("x.css", css).map((f) => `${f.line}:${f.rule}`);

	it("colour literals: hex, a function without a token, a named colour; not a token's fallback or alpha", () => {
		expect(
			rules(`.a {
  color: #fff;
  background: rgba(0, 0, 0, 0.5);
  border-color: white;
  box-shadow: 0 0 0 2px rgba(var(--c-ok-rgb), 0.3);
  color: var(--c-err-text, #ff7b72);
  color: hsl(var(--acp-hue, 210) var(--agent-name-s) var(--agent-name-l));
}`),
		).toEqual(["2:COL-1", "3:COL-1", "4:COL-1"]);
	});

	it("a font-size off the scale (px, rem, em, %, keywords, other vars), also in the font shorthand; tokens, keywords and 0 pass", () => {
		expect(
			rules(`.a { font-size: 12px; }
.b { font: 15px/22px var(--font-ui); }
.c { font-size: var(--fs-s); font: 600 var(--fs-m)/1.3 var(--font-ui); }
.d { font-size: 0.9rem; }
.e { font-size: 0.85em; }
.f { font-size: smaller; }
.g { font-size: var(--x); }
.h { font-size: var(--fs-xs, 0.8125rem); font-size: var(--fs-base) !important; }
.i { font-size: inherit; font-size: 0; }
.j { font: 600 0.9rem/1.3 var(--font-ui); }`),
		).toEqual(["1:TYP-2", "2:TYP-2", "4:TYP-2", "5:TYP-2", "6:TYP-2", "7:TYP-2", "10:TYP-2"]);
	});

	it("says when a size lands under the 13 px floor (#175)", () => {
		const under = (css: string) =>
			cssFindings("x.css", css).map((f) => f.message.includes("por debajo de 13 px"));
		expect(
			under(`.a { font-size: 0.75rem; }
.b { font-size: 0.9rem; }
.c { font-size: 12px; }
.d { font-size: 15px; }
.e { font-size: 0.8em; }
.f { font-size: 1.2em; }
.g { font-size: smaller; }`),
		).toEqual([true, false, true, false, true, false, true]);
	});

	it("a literal family; a token, its fallback and inherit pass", () => {
		expect(
			rules(`.a { font-family: Menlo, monospace; }
.b { font-family: var(--font-mono, monospace); }
.c { font: inherit; }
.d { font: 12px Arial; }`),
		).toEqual(["1:TYP-1", "4:TYP-2", "4:TYP-1"]);
	});

	it("comments do not count; ids in selectors are not colours; lines hold across nesting", () => {
		expect(
			rules(`/* color: #fff; */
#add, #face { color: var(--c-text); }
@media (max-width: 768px) {
  .x {
    color: #abc;
  }
}`),
		).toEqual(["5:COL-1"]);
		expect(declarations(".a{transition:opacity 1s,\n  transform 1s}").map((d) => d.prop)).toEqual([
			"transition",
		]);
	});
});

describe("judge", () => {
	const f = (file: string, rule: string, line = 1) => ({ file, line, rule, message: "m" });
	const rows = parseExceptions(TABLE);

	it("no row: every literal is an error; a permanent row without maximum allows them all", () => {
		const r = judge(
			[f("frontend/src/styles/x.css", "COL-1"), f("frontend/src/styles/tokens.css", "COL-1")],
			rows,
		);
		expect(r.errors.map((e) => e.file)).toEqual(["frontend/src/styles/x.css"]);
	});

	it("a deuda row: up to its maximum; past it, errors that say both numbers; under it, a warning", () => {
		const css = "frontend/src/styles/acp-chat.css";
		expect(judge([f(css, "COL-1"), f(css, "COL-1")], rows).errors).toEqual([]);
		const over = judge([f(css, "COL-1"), f(css, "COL-1", 2), f(css, "COL-1", 3)], rows);
		expect(over.errors).toHaveLength(3);
		expect(over.errors[0]!.message).toContain("3 en el archivo; la tabla de §18 permite 2");
		expect(judge([f(css, "COL-1")], rows).warnings).toEqual([
			"frontend/src/styles/acp-chat.css COL-1: quedan 1 y la tabla permite 2; la fila se puede bajar.",
		]);
	});
});

describe("tokenFindings", () => {
	const tokens = ":root {\n  --c-text: #e6edf3;\n  --fs-s: 0.875rem;\n  --c-extra: red;\n}";
	it("a token named and not defined is an error, with its line; one defined and never named, a warning", () => {
		const r = tokenFindings(
			"Usá `--c-text` y `--fs-s`.\nY `--c-gone`; el patrón `--fs-*`.",
			tokens,
		);
		expect(r.errors.map((e) => `${e.line}:${e.message.split(",")[0]}`)).toEqual([
			"2:nombra --c-gone",
		]);
		expect(r.warnings).toEqual(["tokens.css define --c-extra y DESIGN.md no lo nombra."]);
	});
});
