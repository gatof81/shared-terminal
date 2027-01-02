// managerProvenance.ts — the Manager's answer with its provenance (Etapa 8B,
// ux-manager §3, P13): the Manager writes its claims as a list, each line
// starting with a label of the CLI (`[hecho]`, `[persona]`, `[declarado @x]`,
// `[viejo, desde F]`) or of its own judgement (`[inferencia]`,
// `[contradicción]`, `[incierto]`, and `[opinión]` — the lines of its «Mi
// lectura», 8B.1-a: always marked, never a source nor a fact). The label is recognised ONLY as a
// literal prefix of a list item's text — the text is never interpreted —
// and drawn one of two ways: what needs care gets a mark with its word at
// the start of the line; the rest shows nothing until the answer's one foot
// — «Le escribió a Plataforma web · 12:04 ▾», «Leyó 3 fuentes ▾» (8C.1,
// criterio 2383 §2) — is opened, which adds each line's provenance at its
// end and, under the answer, the requests it answered (the live line's list)
// and the sources. Closed by default and per message; not kept.
//
// The text is the agent's (untrusted): it is rendered by markdown.ts
// (textContent only) and only its first text node is trimmed here.

import { markdownBlock } from "./chatMarkdown.js";
import { type ActivityFoot, footWords } from "./managerActivity.js";
import { managerLabel } from "./personalSpace.js";
import { el } from "./ui.js";

export type ProvenanceKind =
	| "hecho"
	| "persona"
	| "declarado"
	| "inferencia"
	| "contradicción"
	| "incierto"
	| "opinión"
	| "viejo";

export interface ProvenanceLabel {
	kind: ProvenanceKind;
	/** `[declarado @x]`: who said it. */
	agent?: string;
	/** `[viejo, desde F]`: F as written. */
	since?: string;
	/** How long the prefix is, its trailing spaces included. */
	length: number;
}

const LABEL =
	/^\[(hecho|persona|inferencia|contradicción|incierto|opinión|declarado @([a-z][a-z0-9-]{1,31})|viejo, desde ([^\]\n]{1,32}))\][ \t]*/;

/** The label a line starts with, literally; null when it starts with none. */
export function parseLabel(text: string): ProvenanceLabel | null {
	const m = LABEL.exec(text);
	if (!m) return null;
	const head = m[1]!;
	if (m[2]) return { kind: "declarado", agent: m[2], length: m[0].length };
	if (m[3]) return { kind: "viejo", since: m[3].trim(), length: m[0].length };
	return { kind: head as ProvenanceKind, length: m[0].length };
}

/** «12-12» from `2026-12-12` (the app's short date); anything else as written. */
export function shortDate(f: string): string {
	const m = /^\d{4}-(\d{2})-(\d{2})/.exec(f);
	return m ? `${m[2]}-${m[1]}` : f;
}

/** A reference a line can be checked by: a link, a task or PR number. */
const REF = /(?:\bPR\s*)?#\d+/g;

/**
 * What a labelled line shows: the mark at its start (null: none — what was
 * checked, said by the person or declared reads clean) and its provenance at
 * its end once unfolded. A `[hecho]` with no reference in its line is not
 * checkable: it reads «sin confirmar» (ux-manager §3, «Límite honesto»).
 */
export function lineLook(
	label: ProvenanceLabel,
	hasRef: boolean,
): { mark: string | null; prov: string } {
	switch (label.kind) {
		case "hecho":
			return hasRef
				? { mark: null, prov: "comprobado en el tablero" }
				: { mark: "sin confirmar", prov: "sin una referencia que lo respalde" };
		case "persona":
			return { mark: null, prov: "lo dijiste vos" };
		case "declarado":
			return { mark: null, prov: `según @${label.agent}` };
		case "inferencia":
			return { mark: "inferencia", prov: `deducido por ${managerLabel()}` };
		case "contradicción":
			return { mark: "no coincide", prov: "las fuentes no coinciden" };
		case "incierto":
			return { mark: "sin confirmar", prov: "sin confirmar" };
		case "opinión":
			return { mark: "opinión", prov: `opinión de ${managerLabel()}, no un dato registrado` };
		case "viejo": {
			const d = shortDate(label.since ?? "");
			return { mark: `dato del ${d}`, prov: `último dato del ${d}` };
		}
	}
}

/** The first text node of `node` (descending through its first children), if any. */
function leadingText(node: Node): Text | null {
	let n: Node | null = node.firstChild;
	while (n && n.nodeType !== Node.TEXT_NODE) n = n.firstChild;
	return n as Text | null;
}

let seq = 0;

/**
 * The Manager's answer: its Markdown, its marks, and its foot when it has
 * labels or answered requests (`foot`, the thread's).
 */
export function provenanceBlock(text: string, foot: ActivityFoot | null = null): HTMLElement {
	const box = el("div", "mgr-answer");
	const md = markdownBlock(text);
	box.append(md);
	const sources = new Set<string>();
	let labelled = 0;
	for (const li of md.querySelectorAll<HTMLLIElement>("li")) {
		const t = leadingText(li);
		if (!t) continue;
		// Only at the very start of the item: a label further in is text.
		const before = li.textContent ?? "";
		if (!before.startsWith(t.data)) continue;
		const label = parseLabel(t.data);
		if (!label) continue;
		t.data = t.data.slice(label.length);
		const line = li.textContent ?? "";
		const refs = [...line.matchAll(REF)].map((m) => m[0].replace(/\s+/, " "));
		const links = [...li.querySelectorAll("a")].map((a) => a.textContent ?? "").filter(Boolean);
		// An opinion names what it is about, but nothing backs it: its
		// references are no sources of the answer (ux-8b1a-detalle §4.2).
		if (label.kind !== "opinión") for (const r of [...refs, ...links]) sources.add(r);
		if (label.kind === "declarado" && label.agent) sources.add(`@${label.agent}`);
		const look = lineLook(label, refs.length + links.length > 0);
		labelled++;
		li.classList.add("mgr-line");
		if (look.mark) {
			const mark = el("span", "mgr-mark", look.mark);
			li.prepend(mark, " ");
		}
		li.append(el("span", "mgr-prov", ` — ${look.prov}`));
	}
	const encargos = foot?.encargos ?? [];
	if (labelled === 0 && encargos.length === 0) return box;
	const id = `mgr-prov-${++seq}`;
	const row = el("div", "mgr-prov-foot");
	const w = footWords(encargos, sources.size, labelled > 0);
	const btn = el("button", "mgr-prov-btn");
	btn.type = "button";
	btn.setAttribute("aria-expanded", "false");
	btn.setAttribute("aria-controls", id);
	btn.append(w.lead);
	if (w.who) btn.append(el("strong", undefined, w.who));
	btn.append(`${w.rest} ▾`);
	row.append(btn);
	const block = el("div", "mgr-prov-block");
	block.id = id;
	block.hidden = true;
	if (foot && encargos.length) block.append(foot.list());
	if (labelled > 0) {
		const list = el("p", "mgr-prov-sources");
		list.append(el("span", "mgr-prov-head", "Fuentes: "));
		list.append([...sources].join(" · ") || "ninguna referencia");
		block.append(list);
	}
	btn.addEventListener("click", () => {
		const open = btn.getAttribute("aria-expanded") !== "true";
		btn.setAttribute("aria-expanded", String(open));
		block.hidden = !open;
		box.classList.toggle("is-prov-open", open);
	});
	box.append(row, block);
	return box;
}
