// agentMemoryView.ts — the agent's native memory in «Ajustes del agente ›
// Instrucciones» (Etapa 6, #527, ux-detalle §7): a block under the tab's note
// (how many files, when it was read, how many lines speak of permissions) and
// a read-only view that replaces the tab's content, with «‹ Instrucciones»
// (NAV-6), as «Instalar skill…» does inside Skills.
//
// Read only: the memory is the agent's (4.5). It is read from the host's bind
// mount (backend acp/agentMemory.ts), so a stopped session reads too — no
// «sesión detenida» strip here (a correction to ux-detalle §7.2, adenda 1).
// Which lines speak of authorisations is the backend's `flaggedLines`, a
// presentation heuristic: the fixed lines say it can miss both ways.

import { fillHead, readFailText } from "./agentDiskUi.js";
import { blocksOf } from "./agentMemoryModel.js";
import { type AgentMemory, type AgentMemoryFile, acpAgentMemory } from "./api.js";
import { fileIcon } from "./fileIcons.js";
import { clockTime } from "./format.js";
import { renderMarkdown } from "./markdown.js";
import { button, el, retryButton, stateBox } from "./ui.js";

interface MemState {
	read: "idle" | "loading" | "ready" | "error";
	data: AgentMemory | null;
	err: { status: number; message: string } | null;
	gen: number;
	open: boolean;
}

const states = new Map<string, MemState>();

function stateOf(name: string): MemState {
	let s = states.get(name);
	if (!s) {
		s = { read: "idle", data: null, err: null, gen: 0, open: false };
		states.set(name, s);
	}
	return s;
}

/** Whether the memory view is open in the tab (it replaces the instructions). */
export const memoryOpen = (name: string) => stateOf(name).open;

export function setMemoryOpen(name: string, open: boolean): void {
	stateOf(name).open = open;
}

/** Reads the memory now (each opening of the tab, ↻); `repaint` when it lands. */
export async function loadMemory(name: string, repaint: () => void): Promise<void> {
	const s = stateOf(name);
	const g = ++s.gen;
	s.read = "loading";
	repaint();
	try {
		const data = await acpAgentMemory(name);
		if (g !== s.gen) return;
		s.data = data;
		s.read = "ready";
		s.err = null;
	} catch (err) {
		if (g !== s.gen) return;
		const e = err as { status?: number; message?: string };
		s.err = { status: typeof e.status === "number" ? e.status : 0, message: e.message ?? "" };
		// A failed re-read keeps what was read (STA-8).
		s.read = s.data ? "ready" : "error";
	}
	repaint();
}

const flaggedCount = (d: AgentMemory) => d.files.reduce((n, f) => n + f.flaggedLines.length, 0);
const filesText = (n: number) => (n === 1 ? "1 archivo" : `${n} archivos`);
const linesText = (n: number) =>
	n === 1
		? "1 línea habla de autorizaciones o permisos"
		: `${n} líneas hablan de autorizaciones o permisos`;

/**
 * The block under the tab's note (§7.1): «Memoria de @arq · 5 archivos ·
 * leída 10:30  Ver ›» and, with flagged lines, the amber line — it waits for
 * the person: moving those permissions to the instructions is hers (4.5).
 */
export function memorySummary(name: string, onOpen: () => void, retry: () => void): HTMLElement {
	const s = stateOf(name);
	const box = el("div", "am-summary");
	const line = el("p", "am-summary-line");
	box.append(line);
	if (s.read === "loading" && !s.data) {
		line.append(`Memoria de @${name} · leyendo…`);
		return box;
	}
	if (s.read === "error" || !s.data) {
		line.append(`No se pudo leer la memoria de @${name}. `);
		line.append(button("Reintentar", "acp-link am-retry", retry));
		return box;
	}
	const d = s.data;
	if (d.files.length === 0) {
		line.append(`@${name} no guardó nada en su memoria.`);
		return box;
	}
	line.append(
		`Memoria de @${name} · ${filesText(d.files.length)} · leída ${clockTime(new Date(d.readAt))} `,
	);
	const open = button("Ver ›", "acp-link am-open", onOpen);
	open.setAttribute("aria-label", `Ver la memoria de @${name}`);
	line.append(open);
	const n = flaggedCount(d);
	if (n > 0) {
		const warn = el("p", "am-summary-warn");
		warn.append(fileIcon("warn"), ` ${linesText(n)}`);
		box.append(warn);
	}
	return box;
}

/** The read-only view (§7.2), replacing the tab's content. */
export function memoryView(name: string, back: () => void, reload: () => void): HTMLElement {
	const s = stateOf(name);
	const root = el("div", "am-view");
	const backBtn = button("‹ Instrucciones", "btn sm am-back", back);
	const head = el("div", "agent-disk-head");
	const d = s.data;
	const meta: Array<string | Node> = [
		el("code", undefined, shortDir(d?.dir ?? "~/.claude/projects")),
	];
	if (d) meta.push(filesText(d.files.length));
	if (s.read === "loading") meta.push("Leyendo…");
	else if (d) meta.push(`leída ${clockTime(new Date(d.readAt))}`);
	fillHead(head, `Memoria de @${name}`, meta, {
		at: null,
		reload,
		busy: s.read === "loading",
	});
	const fixed = el("div", "am-fixed");
	fixed.append(
		el(
			"p",
			undefined,
			`La escribe @${name} para recordar entre conversaciones. Acá solo se lee y no autoriza nada: lo que @${name} tiene permitido va en sus instrucciones.`,
		),
		el(
			"p",
			undefined,
			"Se resaltan las líneas con palabras como autorizar, permiso, aprobar o GO; revisá también el resto.",
		),
	);
	root.append(backBtn, head, fixed);
	if (s.read === "error" || (!d && s.read !== "loading")) {
		root.append(
			stateBox(
				"error",
				{
					title: "No se pudo leer la memoria",
					text: readFailText({
						code: null,
						status: s.err?.status ?? 0,
						body: {},
						message: s.err?.message ?? "",
					}),
					detail: s.err?.message,
				},
				retryButton(reload),
			),
		);
		return root;
	}
	if (!d) {
		root.append(stateBox("loading", "Leyendo…"));
		return root;
	}
	if (d.files.length === 0) {
		root.append(stateBox("empty", `@${name} todavía no guardó nada en su memoria.`));
		return root;
	}
	const list = el("div", "am-files");
	for (const f of d.files) list.append(fileRow(f));
	root.append(list);
	if (d.truncated) root.append(el("p", "am-note", "Hay más archivos de los que se muestran acá."));
	return root;
}

/** `~/.claude/projects/<long>/memory/` → `~/.claude/projects/…/memory/`. */
function shortDir(dir: string): string {
	const m = /^(~\/\.claude\/projects\/)[^/]+(\/memory\/?)$/.exec(dir);
	return m ? `${m[1]}…${m[2]}` : dir;
}

function fileRow(f: AgentMemoryFile): HTMLElement {
	const det = el("details", "am-file");
	const sum = el("summary", "am-file-sum");
	const name = el("span", "am-file-name");
	name.append(el("code", undefined, f.file === "MEMORY.md" ? "MEMORY.md (índice)" : f.file));
	if (f.flaggedLines.length)
		name.append(
			el(
				"span",
				"am-file-flag",
				` · ${f.flaggedLines.length === 1 ? "1 línea" : `${f.flaggedLines.length} líneas`} sobre autorizaciones`,
			),
		);
	sum.append(name);
	const desc = [f.frontmatter.description, f.frontmatter.type].filter(Boolean).join(" · ");
	if (desc) sum.append(el("span", "am-file-desc", desc));
	det.append(sum);
	// `details` keeps aria-expanded in sync for a screen reader by itself;
	// the body is built on the first opening only.
	let built = false;
	det.addEventListener("toggle", () => {
		if (!det.open || built) return;
		built = true;
		det.append(fileBody(f));
	});
	return det;
}

function fileBody(f: AgentMemoryFile): HTMLElement {
	const body = el("div", "am-file-body markdown");
	if (f.unreadable === "too-large" || (f.text === null && f.unreadable !== "not-text")) {
		body.append(el("p", "am-note", "Es muy grande para mostrarla acá."));
		return body;
	}
	if (f.unreadable === "not-text" || f.text === null) {
		body.append(el("p", "am-note", "No es texto."));
		return body;
	}
	const flagged = new Set(f.flaggedLines);
	for (const b of blocksOf(f.text)) {
		const part = renderMarkdown(b.text);
		part.classList.add("am-block");
		if (b.lines.some((i) => flagged.has(i))) {
			part.classList.add("is-flagged");
			// Said, not only coloured (COL-3).
			part.prepend(el("span", "visually-hidden", "Habla de autorizaciones o permisos: "));
		}
		body.append(part);
	}
	return body;
}
