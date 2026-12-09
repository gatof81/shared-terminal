// An agent's name is drawn in its own hue (`hsl(var(--acp-hue) S% L%)`,
// agentHue gives any of the 360). DESIGN.md A11Y-1: text ≥ 4.5:1, so every
// rule that colours a name that way must pass on EVERY hue, against the
// background it actually sits on (#135). The values are read from the CSS
// itself, so a change to a lightness or a token is checked here.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const styles = resolve(__dirname, "styles");
const css = (f: string) => readFileSync(resolve(styles, f), "utf8");

type Rgb = [number, number, number];

function hex(v: string): Rgb {
	const m = /^#([0-9a-f]{6})$/i.exec(v.trim());
	if (!m) throw new Error(`not a #rrggbb: ${v}`);
	const n = Number.parseInt(m[1]!, 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function token(name: string): string {
	const m = new RegExp(`${name}:\\s*([^;]+);`).exec(css("tokens.css"));
	if (!m) throw new Error(`tokens.css has no ${name}`);
	return m[1]!;
}

function hsl(h: number, s: number, l: number): Rgb {
	const k = (n: number) => (n + h / 30) % 12;
	const a = s * Math.min(l, 1 - l);
	const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
	return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function luminance([r, g, b]: Rgb): number {
	const c = (v: number) => {
		const x = v / 255;
		return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

function contrast(a: Rgb, b: Rgb): number {
	const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
	return (x + 0.05) / (y + 0.05);
}

/** `rgba(top, alpha)` laid over `under`. */
function over(top: Rgb, alpha: number, under: Rgb): Rgb {
	return top.map((t, i) => alpha * t + (1 - alpha) * under[i]!) as Rgb;
}

/**
 * The body of the one rule of `file` whose selector list holds exactly
 * `selector`. Matched on the parsed selector, not on a substring: `.tb-who {`
 * is also the tail of `.tb-twho .tb-who {`, so a substring search would read
 * whichever rule comes first. None, or more than one, is an error.
 */
function ruleBody(file: string, selector: string): string {
	const src = css(file).replace(/\/\*[\s\S]*?\*\//g, "");
	// Innermost `selectors { declarations }`: an @media's own `{` never matches,
	// the rules inside it do.
	const bodies = [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
		.filter((r) => r[1]!.split(",").some((s) => s.trim().replace(/\s+/g, " ") === selector))
		.map((r) => r[2]!);
	if (bodies.length === 0) throw new Error(`${file} has no rule ${selector}`);
	if (bodies.length > 1) throw new Error(`${file} has ${bodies.length} rules ${selector}`);
	return bodies[0]!;
}

/** The S and L of the name colour in the rule `selector` of `file` (tokens resolved). */
function nameColour(file: string, selector: string): { s: number; l: number } {
	const body = ruleBody(file, selector);
	const m =
		/color:\s*hsl\(var\(--acp-hue, \d+\) (var\([^)]+\)|[\d.]+%) (var\([^)]+\)|[\d.]+%)\)/.exec(
			body,
		);
	if (!m) throw new Error(`${selector} does not colour by --acp-hue`);
	const pct = (v: string) => {
		const t = /^var\((--[\w-]+)\)$/.exec(v);
		return Number.parseFloat(t ? token(t[1]!) : v) / 100;
	};
	return { s: pct(m[1]!), l: pct(m[2]!) };
}

function worst(name: { s: number; l: number }, bg: Rgb): { ratio: number; hue: number } {
	let w = { ratio: Number.POSITIVE_INFINITY, hue: -1 };
	for (let h = 0; h < 360; h++) {
		const ratio = contrast(hsl(h, name.s, name.l), bg);
		if (ratio < w.ratio) w = { ratio, hue: h };
	}
	return w;
}

describe("an agent's name reaches 4.5:1 on every hue (A11Y-1, #135)", () => {
	const surface = hex(token("--c-surface"));
	const bg = hex(token("--c-bg"));
	// The person's message (.acp-out): the accent at .14 over the thread's --c-bg.
	const accent = hex(token("--c-accent"));
	const outBubble = over(accent, 0.14, bg);

	const places: Array<[string, string, string, Rgb]> = [
		["a message's head", "acp-chat.css", ".acp-agent-id", surface],
		["a task card", "board.css", ".tb-who", surface],
		[
			"the terminal's bar",
			"terminal.css",
			"#terminal-toolbar.bar-agent #terminal-session-name",
			surface,
		],
		["a recipient row, in the person's message", "acp-topic.css", ".acp-rs-name", outBubble],
		// A consult's answer, nested (.acp-nested, sunk to --c-bg): its head's name.
		["a nested answer's head", "acp-chat.css", ".acp-agent-id", bg],
		// The board shows the name alone, without an avatar (#236): every place it sits.
		["an Árbol row", "board.css", ".tb-who", bg],
		["the open Árbol row (accent-bg)", "board.css", ".tb-who", over(accent, 0.12, bg)],
		["«Te esperan» (warn at 6 %)", "board.css", ".tb-who", over(hex(token("--c-warn")), 0.06, bg)],
	];
	for (const [where, file, selector, under] of places)
		it(where, () => {
			const w = worst(nameColour(file, selector), under);
			expect(w.ratio, `worst hue ${w.hue}`).toBeGreaterThanOrEqual(4.5);
		});

	it("the worst hue is the blue one, not the default 210", () => {
		expect(worst(nameColour("acp-chat.css", ".acp-agent-id"), surface).hue).toBe(240);
	});

	it("a rule is found by its exact selector, never by a suffix", () => {
		// `.tb-twho .tb-who` also ends in `.tb-who {`: it is a rule of its own.
		expect(ruleBody("board.css", ".tb-twho .tb-who")).not.toBe(ruleBody("board.css", ".tb-who"));
		expect(() => ruleBody("board.css", ".tb-who-missing")).toThrow(/has no rule/);
		expect(ruleBody("board.css", ".tb-who")).toMatch(/--acp-hue/);
	});

	it("the contrast arithmetic", () => {
		expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
		expect(hsl(0, 1, 0.5).map(Math.round)).toEqual([255, 0, 0]);
		expect(hsl(240, 1, 0.5).map(Math.round)).toEqual([0, 0, 255]);
	});
});
