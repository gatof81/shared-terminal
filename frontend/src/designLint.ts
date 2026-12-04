// designLint.ts — the design system's CI check (#137, `npm run lint:design`).
//
// Pure: strings in, findings out (scripts/lint-design.ts reads the files).
// Two checks, each finding with its rule's ID and WHY:
//   1. In frontend/src/styles/*.css: a colour literal (COL-1), a font-size
//      that is not a --fs-* token (TYP-2; one under 13 px says so) or a
//      literal font family (TYP-1) — except what DESIGN.md
//      §18's «Excepciones del chequeo lint:design» table allows, read from
//      DESIGN.md itself (never copied here). A `deuda` row allows up to its
//      maximum; a file under it gets a warning that the row can come down.
//   2. Every token DESIGN.md names (--c-*, --fs-*, --lh-*, --s-*, --radius-*,
//      --dur-*, --ease-*) is defined in tokens.css; one defined and never
//      named is a warning.

export type DesignRule = "COL-1" | "TYP-1" | "TYP-2";

export interface ExceptionRow {
	file: string;
	rule: DesignRule;
	kind: "permanente" | "deuda";
	/** null: no maximum («—»). */
	max: number | null;
	reason: string;
}

export interface Finding {
	file: string;
	line: number;
	rule: string;
	message: string;
}

const RULES: readonly DesignRule[] = ["COL-1", "TYP-1", "TYP-2"];

/** Why each rule exists, said with every finding. */
export const WHY: Record<DesignRule, string> = {
	"COL-1": "un color literal no sigue a los tokens (§4): usá un --c-*",
	"TYP-1": "una familia literal se aparta de --font-ui / --font-mono (§3): usá el token",
	"TYP-2": "un font-size fuera de la escala (§3): usá un --fs-*",
};

const HEADING = "### Excepciones del chequeo `lint:design`";

/**
 * The exceptions table of DESIGN.md: the first Markdown table after its
 * heading. Throws on a row that does not follow the fixed format — a table
 * the check misreads would let anything through.
 */
export function parseExceptions(md: string): ExceptionRow[] {
	const at = md.indexOf(HEADING);
	if (at < 0) throw new Error(`DESIGN.md has no «${HEADING}» section`);
	const lines = md.slice(at).split("\n");
	const rows: ExceptionRow[] = [];
	let seen = 0;
	for (const raw of lines.slice(1)) {
		const line = raw.trim();
		if (line.startsWith("#")) break;
		if (!line.startsWith("|")) {
			if (seen > 0) break;
			continue;
		}
		seen++;
		// Header and separator rows.
		if (seen <= 2) continue;
		const cells = line
			.slice(1, line.endsWith("|") ? -1 : undefined)
			.split("|")
			.map((c) => c.trim());
		if (cells.length !== 5) throw new Error(`exceptions table: 5 cells expected in «${line}»`);
		const [file, rule, kind, max, reason] = cells as [string, string, string, string, string];
		if (!RULES.includes(rule as DesignRule))
			throw new Error(`exceptions table: unknown rule «${rule}» in «${line}»`);
		if (kind !== "permanente" && kind !== "deuda")
			throw new Error(`exceptions table: type must be permanente or deuda in «${line}»`);
		const n = max === "—" || max === "-" ? null : Number(max);
		if (n !== null && (!Number.isInteger(n) || n < 0))
			throw new Error(`exceptions table: maximum must be a whole number or — in «${line}»`);
		if (kind === "deuda" && n === null)
			throw new Error(`exceptions table: a deuda row needs a maximum in «${line}»`);
		rows.push({ file: file.replace(/^`|`$/g, ""), rule: rule as DesignRule, kind, max: n, reason });
	}
	return rows;
}

/** CSS with its comments blanked (newlines kept, so line numbers hold). */
export function stripComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
}

/** Every `prop: value` declaration with the line it starts on (comments stripped). */
export function declarations(css: string): Array<{ prop: string; value: string; line: number }> {
	const src = stripComments(css);
	const out: Array<{ prop: string; value: string; line: number }> = [];
	let start = 0;
	let depthParen = 0;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (ch === "(") depthParen++;
		else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
		if (depthParen > 0) continue;
		if (ch === "{")
			start = i + 1; // a selector or an at-rule prelude: not a declaration
		else if (ch === ";" || ch === "}") {
			const seg = src.slice(start, i);
			const colon = seg.indexOf(":");
			const lead = seg.length - seg.trimStart().length;
			if (colon > 0) {
				const prop = seg.slice(0, colon).trim();
				if (/^-{0,2}[a-zA-Z][\w-]*$/.test(prop)) {
					const line = src.slice(0, start + lead).split("\n").length;
					out.push({ prop: prop.toLowerCase(), value: seg.slice(colon + 1).trim(), line });
				}
			}
			start = i + 1;
		}
	}
	return out;
}

/** `value` without its var(…) references (their fallbacks included). */
function withoutVars(value: string): string {
	let out = "";
	let i = 0;
	while (i < value.length) {
		if (value.startsWith("var(", i)) {
			let depth = 0;
			for (; i < value.length; i++) {
				if (value[i] === "(") depth++;
				else if (value[i] === ")" && --depth === 0) {
					i++;
					break;
				}
			}
			out += " ";
		} else out += value[i++];
	}
	return out;
}

const NAMED =
	/\b(white|black|red|green|blue|yellow|orange|gray|grey|silver|purple|pink|navy|teal|maroon|olive|lime|aqua|fuchsia)\b/i;
const COLOUR_PROPS =
	/(^|-)(color|background|border|outline|fill|stroke|shadow|caret|accent|decoration|rule)(-|$)/;
const FAMILY_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);

/** The colour literals of one declaration's value: hex, a function with no var(), a named colour. */
function colourLiterals(prop: string, value: string): number {
	if (prop === "content" || prop.startsWith("font") || prop === "transition") return 0;
	// A var()'s fallback is not counted: the token decides the colour.
	let n = (withoutVars(value).match(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi) ?? [])
		.length;
	for (const m of value.matchAll(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/gi)) {
		// Its own parentheses: a function with a token inside (rgba(var(--c-ok-rgb), .3),
		// hsl(var(--acp-hue) …)) follows the tokens.
		let depth = 0;
		let j = m.index! + m[0].length - 1;
		const from = j;
		for (; j < value.length; j++) {
			if (value[j] === "(") depth++;
			else if (value[j] === ")" && --depth === 0) break;
		}
		if (!value.slice(from, j).includes("var(")) n++;
	}
	if ((COLOUR_PROPS.test(prop) || prop.startsWith("--")) && NAMED.test(withoutVars(value))) n++;
	return n;
}

const SIZE_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
/** 13 px: --fs-xs at «Tamaño del texto» Normal, the floor (TYP-2). */
const FLOOR_PX = 13;

/**
 * A font-size off the scale (TYP-2): anything but a --fs-* token, a global
 * keyword or 0 (text hidden on purpose) — px, rem, em, %, a keyword like
 * `smaller`, a calc(), another custom property. In a `font` shorthand, a
 * literal size. Returns null when it follows the scale, else whether the
 * literal lands under 13 px (rem/em/% read against 16 px; a relative size
 * that can only be judged in context counts as under).
 */
function offScaleFontSize(prop: string, value: string): { under: boolean } | null {
	const v = value.replace(/\s*!important\s*$/i, "").trim();
	if (prop === "font") {
		const m = withoutVars(v).match(/(?:^|\s)(\d*\.?\d+)(px|rem|em|%)(?:\/|\s|$)/);
		return m ? { under: underFloor(Number(m[1]), m[2]!) } : null;
	}
	if (prop !== "font-size") return null;
	if (/^var\(--fs-[a-z]+(?:\s*,[^()]*)?\)$/.test(v)) return null;
	if (SIZE_KEYWORDS.has(v.toLowerCase()) || /^0(?:\.0*)?$/.test(v)) return null;
	const m = v.match(/^(\d*\.?\d+)(px|rem|em|%)$/);
	return { under: m ? underFloor(Number(m[1]), m[2]!) : true };
}

function underFloor(n: number, unit: string): boolean {
	const px = unit === "px" ? n : unit === "%" ? (n / 100) * 16 : n * 16;
	// em and % depend on the parent: under the floor whenever they shrink.
	if (unit === "em" || unit === "%") return n < (unit === "%" ? 100 : 1);
	return px < FLOOR_PX;
}

/** A family written out instead of --font-ui / --font-mono. */
function literalFamily(prop: string, value: string): boolean {
	if (prop !== "font-family" && prop !== "font") return false;
	let v = withoutVars(value);
	if (prop === "font")
		v = v
			.replace(/\d*\.?\d+(?:px|rem|em|%)?(?:\/\d*\.?\d+(?:px|rem|em|%)?)?/g, " ")
			.replace(/\b(normal|bold|bolder|lighter|italic|oblique|small-caps)\b/g, " ");
	const words = v
		.split(/[\s,]+/)
		.map((w) => w.trim())
		.filter((w) => w !== "" && w !== "/" && !FAMILY_KEYWORDS.has(w.toLowerCase()));
	return words.length > 0;
}

/** Every COL-1 / TYP-1 / TYP-2 literal of a stylesheet, one finding per occurrence. */
export function cssFindings(file: string, css: string): Finding[] {
	const out: Finding[] = [];
	for (const d of declarations(css)) {
		const add = (rule: DesignRule) =>
			out.push({
				file,
				line: d.line,
				rule,
				message: `${WHY[rule]} — \`${d.prop}: ${d.value}\``,
			});
		for (let k = colourLiterals(d.prop, d.value); k > 0; k--) add("COL-1");
		const size = offScaleFontSize(d.prop, d.value);
		if (size)
			out.push({
				file,
				line: d.line,
				rule: "TYP-2",
				message: `${WHY["TYP-2"]}${size.under ? "; además queda por debajo de 13 px (--fs-xs), el piso" : ""} — \`${d.prop}: ${d.value}\``,
			});
		if (literalFamily(d.prop, d.value)) add("TYP-1");
	}
	return out;
}

/**
 * The findings the exceptions leave: errors (each literal past its row's
 * maximum, or with no row) and warnings (a deuda row above what is left).
 */
export function judge(
	findings: Finding[],
	exceptions: ExceptionRow[],
): { errors: Finding[]; warnings: string[] } {
	const errors: Finding[] = [];
	const warnings: string[] = [];
	const groups = new Map<string, Finding[]>();
	for (const f of findings) {
		const k = `${f.file}\u0000${f.rule}`;
		groups.set(k, [...(groups.get(k) ?? []), f]);
	}
	const rowOf = new Map(exceptions.map((r) => [`${r.file}\u0000${r.rule}`, r]));
	for (const [k, fs] of groups) {
		const row = rowOf.get(k);
		if (!row) {
			errors.push(...fs);
			continue;
		}
		if (row.max !== null && fs.length > row.max)
			errors.push(
				...fs.map((f) => ({
					...f,
					message: `${f.message} (${fs.length} en el archivo; la tabla de §18 permite ${row.max})`,
				})),
			);
	}
	for (const r of exceptions) {
		if (r.max === null) continue;
		const n = groups.get(`${r.file}\u0000${r.rule}`)?.length ?? 0;
		if (n < r.max)
			warnings.push(
				`${r.file} ${r.rule}: quedan ${n} y la tabla permite ${r.max}; la fila se puede bajar${n === 0 && r.kind === "deuda" ? " o borrar" : ""}.`,
			);
	}
	return { errors, warnings };
}

const TOKEN = /--(?:c|fs|lh|s|radius|dur|ease)-[a-z0-9]+(?:-[a-z0-9]+)*/g;

/** Tokens DESIGN.md names that tokens.css does not define (errors), and the reverse (warnings). */
export function tokenFindings(
	md: string,
	tokensCss: string,
): { errors: Finding[]; warnings: string[] } {
	const defined = new Set<string>();
	for (const m of stripComments(tokensCss).matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]!);
	const named = new Map<string, number>();
	md.split("\n").forEach((line, i) => {
		for (const m of line.matchAll(TOKEN)) if (!named.has(m[0])) named.set(m[0], i + 1);
	});
	const errors: Finding[] = [];
	for (const [t, line] of named)
		if (!defined.has(t))
			errors.push({
				file: "DESIGN.md",
				line,
				rule: "TOKENS",
				message: `nombra ${t}, que tokens.css no define: o el texto está mal o falta el token`,
			});
	const warnings: string[] = [];
	for (const t of defined)
		if (new RegExp(`^${TOKEN.source}$`).test(t) && !named.has(t))
			warnings.push(`tokens.css define ${t} y DESIGN.md no lo nombra.`);
	return { errors, warnings };
}
