/**
 * sharedViewer.ts — the full-screen image viewer and the text viewer of
 * shared files (#894 R-C), plus «Abrir» / «Descargar» for any of them.
 *
 * Both viewers are `createDialog`s built at runtime: a stack, focus trapped
 * and returned to the thumbnail / button that opened them, Escape, `inert`
 * underneath — and nothing of the layout under them changes, so a terminal
 * behind never gets a resize.
 */

import { ApiCodeError } from "./api.js";
import { createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { highlightCode } from "./highlight.js";
import { renderMarkdown } from "./markdown.js";
import { saveBlob } from "./saveBlob.js";
import { downloadName, kindOf, type SharedRef } from "./sharedRefs.js";
import { cachedImage, type SharedImage, sharedBlob, sharedImage } from "./sharedStore.js";
import { el } from "./ui.js";

/** 404 = deleted, foreign or its content missing: the file is gone, not failing. */
export function isGone(err: unknown): boolean {
	return err instanceof ApiCodeError
		? err.status === 404
		: (err as { status?: number })?.status === 404;
}

/** What a failed read says (fixed words, never the server's). */
export function readError(name: string, err: unknown): string {
	return isGone(err) ? `${name} ya no está disponible` : `No se pudo cargar ${name}`;
}

/** «Descargar»: the content under its name (an image's alt is not a file name: downloadName). */
export async function downloadShared(ref: SharedRef): Promise<void> {
	try {
		const blob = await sharedBlob(ref.id);
		saveBlob(blob, downloadName(ref, blob.type));
	} catch (err) {
		showToast(readError(ref.name || "El archivo", err), true);
	}
}

/**
 * «Abrir». An image goes to the viewer, a text type to the text viewer, a
 * PDF to a new tab with the browser's own viewer — where the browser has
 * none (`navigator.pdfViewerEnabled === false`: Chrome on Android), the
 * same as «Descargar». A ZIP has no «Abrir».
 */
export function openShared(ref: SharedRef, opener: HTMLElement | null): void {
	const kind = kindOf(ref.name);
	if (ref.image || kind === "image") openImageViewer([ref], 0, opener);
	else if (kind === "pdf") openPdf(ref);
	else if (kind === "md" || kind === "json" || kind === "text") openTextViewer(ref, opener);
	else void downloadShared(ref);
}

export function canOpen(ref: SharedRef): boolean {
	const kind = kindOf(ref.name);
	// A video plays in its frame (sharedVideo.ts), never in a viewer.
	return ref.image || (kind !== "zip" && kind !== "video");
}

function openPdf(ref: SharedRef): void {
	const nav = navigator as Navigator & { pdfViewerEnabled?: boolean };
	if (nav.pdfViewerEnabled === false) {
		void downloadShared(ref);
		return;
	}
	// The tab is opened NOW, inside the click: one opened after the read
	// (an await later) is a popup most browsers block.
	const tab = window.open("", "_blank");
	if (tab) tab.opener = null;
	sharedBlob(ref.id).then(
		(blob) => {
			// The type is set here, not taken from the answer: a PDF is shown by
			// the browser's PDF viewer and nothing else.
			const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
			if (tab) tab.location.href = url;
			else window.open(url, "_blank", "noopener");
			setTimeout(() => URL.revokeObjectURL(url), 60_000);
		},
		(err) => {
			tab?.close();
			showToast(readError(ref.name, err), true);
		},
	);
}

// ── Modal shell ──────────────────────────────────────────────────────────

let seq = 0;

function shell(cls: string, label: string) {
	const root = el("div", `modal ${cls}`);
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-label", label);
	root.append(backdrop, card);
	return { root, card };
}

function iconBtn(text: string, label: string, cls: string, onClick: () => void): HTMLButtonElement {
	const b = el("button", cls, text);
	b.type = "button";
	b.title = label;
	b.setAttribute("aria-label", label);
	b.addEventListener("click", onClick);
	return b;
}

function closeBtn(): HTMLButtonElement {
	const b = el("button", "modal-close", "×");
	b.type = "button";
	b.setAttribute("aria-label", "Cerrar");
	b.setAttribute("data-close-modal", "");
	return b;
}

// ── Image viewer ─────────────────────────────────────────────────────────

/**
 * The images of ONE message, from `start`: ‹ › and ← → move among them,
 * swipe on a phone (down closes, a tap shows/hides the bar). «Tamaño real»
 * is the zoom (1:1, scrolling both ways); no pinch of its own in v1.
 */
export function openImageViewer(
	refs: readonly SharedRef[],
	start: number,
	opener: HTMLElement | null,
): void {
	// A phone's keyboard (the composer) closes: the viewer takes the screen.
	if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
	const { root, card } = shell("shared-viewer", "Visor de imágenes");
	const bar = el("div", "sv-bar");
	const caption = el("span", "sv-caption");
	caption.id = `sv-cap-${++seq}`;
	card.setAttribute("aria-labelledby", caption.id);
	card.removeAttribute("aria-label");
	const count = el("span", "sv-count");
	const stage = el("div", "sv-stage");
	const img = el("img", "sv-img");
	img.decoding = "async";
	const state = el("p", "sv-state");
	state.setAttribute("role", "status");
	stage.append(img, state);
	let i = Math.max(0, Math.min(start, refs.length - 1));
	let current: SharedImage | null = null;
	let real = false;
	let token = 0;

	const fitBtn = iconBtn("1:1", "Tamaño real", "sv-btn", () => {
		real = !real;
		stage.classList.toggle("is-real", real);
		fitBtn.textContent = real ? "Ajustar" : "1:1";
		fitBtn.title = real ? "Ajustar" : "Tamaño real";
		fitBtn.setAttribute("aria-label", fitBtn.title);
	});
	const dlBtn = iconBtn("⤓", "Descargar", "sv-btn", () => {
		const ref = refs[i];
		if (!ref) return;
		if (current) saveBlob(current.blob, downloadName(ref, current.blob.type));
		else void downloadShared(ref);
	});
	const prev = iconBtn("‹", "Imagen anterior", "sv-nav sv-prev", () => go(i - 1));
	const next = iconBtn("›", "Imagen siguiente", "sv-nav sv-next", () => go(i + 1));
	bar.append(caption, count, dlBtn, fitBtn, closeBtn());
	card.append(bar, stage, prev, next);

	function show(): void {
		const ref = refs[i] as SharedRef;
		const t = ++token;
		caption.textContent = ref.name || `Imagen ${i + 1}`;
		count.textContent = refs.length > 1 ? `${i + 1} de ${refs.length}` : "";
		prev.hidden = next.hidden = refs.length < 2;
		prev.disabled = i === 0;
		next.disabled = i === refs.length - 1;
		real = false;
		stage.classList.remove("is-real");
		fitBtn.textContent = "1:1";
		current = cachedImage(ref.id);
		const draw = (got: SharedImage) => {
			if (t !== token) return;
			current = got;
			img.alt = ref.name;
			img.src = got.url;
			img.hidden = false;
			state.textContent = "";
			state.hidden = true;
		};
		img.hidden = true;
		img.removeAttribute("src");
		state.hidden = false;
		if (current) draw(current);
		else {
			state.textContent = "Cargando…";
			sharedImage(ref.id).then(draw, (err) => {
				if (t === token) state.textContent = readError(ref.name || "la imagen", err);
			});
		}
	}
	img.addEventListener("error", () => {
		img.hidden = true;
		state.hidden = false;
		state.textContent = `Tu navegador no puede mostrar ${refs[i]?.name ?? "esta imagen"}`;
	});
	function go(n: number): void {
		if (n < 0 || n >= refs.length || n === i) return;
		i = n;
		show();
	}
	card.addEventListener("keydown", (e) => {
		if (e.key === "ArrowLeft") go(i - 1);
		else if (e.key === "ArrowRight") go(i + 1);
		else return;
		e.preventDefault();
	});
	// Touch: a horizontal swipe changes the image, one down closes, a tap
	// toggles the bar. Not while 1:1: there the finger scrolls the image.
	let from: { x: number; y: number; id: number } | null = null;
	stage.addEventListener("pointerdown", (e) => {
		if (e.pointerType !== "mouse") from = { x: e.clientX, y: e.clientY, id: e.pointerId };
	});
	stage.addEventListener("pointerup", (e) => {
		if (!from || from.id !== e.pointerId) return;
		const dx = e.clientX - from.x;
		const dy = e.clientY - from.y;
		from = null;
		if (real) return;
		if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? i + 1 : i - 1);
		else if (dy > 80 && dy > Math.abs(dx)) dialog.close();
		else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) card.classList.toggle("bar-hidden");
	});
	stage.addEventListener("pointercancel", () => {
		from = null;
	});

	document.body.append(root);
	const dialog = createDialog(root, {
		initialFocus: () => card.querySelector<HTMLElement>(".modal-close"),
		onClose: () => {
			token++;
			root.remove();
		},
	});
	show();
	dialog.open(opener);
}

// ── Text viewer ──────────────────────────────────────────────────────────

/** What the text viewer reads at most; beyond it, «Descargar». */
export const TEXT_VIEW_MAX = 2 * 1024 * 1024;
/** Markdown past this shows its source, as the Files view does. */
const MD_RENDER_MAX = 256 * 1024;

/** MD rendered, JSON highlighted, TXT / LOG / CSV in mono — up to 2 MiB. */
export function openTextViewer(ref: SharedRef, opener: HTMLElement | null): void {
	const { root, card } = shell("shared-text", ref.name);
	card.classList.add("st-card");
	const head = el("div", "modal-header st-head");
	const title = el("h2", "st-title", ref.name);
	const dl = iconBtn(
		"Descargar",
		`Descargar ${ref.name}`,
		"btn sm",
		() => void downloadShared(ref),
	);
	head.append(title, dl, closeBtn());
	const body = el("div", "st-body");
	body.tabIndex = 0;
	const state = el("p", "st-state", "Cargando…");
	state.setAttribute("role", "status");
	body.append(state);
	card.append(head, body);
	let live = true;
	document.body.append(root);
	const dialog = createDialog(root, {
		initialFocus: () => card.querySelector<HTMLElement>(".modal-close"),
		onClose: () => {
			live = false;
			root.remove();
		},
	});
	dialog.open(opener);
	sharedBlob(ref.id).then(
		async (blob) => {
			if (!live) return;
			if (blob.size > TEXT_VIEW_MAX) {
				state.textContent = "Es muy grande para verlo acá.";
				return;
			}
			const text = await blob.text();
			if (!live) return;
			body.replaceChildren(textBody(ref.name, text));
		},
		(err) => {
			if (live) state.textContent = readError(ref.name, err);
		},
	);
}

function textBody(name: string, text: string): HTMLElement {
	const kind = kindOf(name);
	if (kind === "md" && text.length <= MD_RENDER_MAX) {
		const md = renderMarkdown(text);
		md.classList.add("chat-md", "st-md");
		return md;
	}
	const pre = el("pre", "st-pre");
	if (kind === "json") {
		let shown = text;
		try {
			shown = JSON.stringify(JSON.parse(text), null, 2);
		} catch {
			// Not valid JSON: shown as it is, still highlighted.
		}
		pre.append(highlightCode(shown, "json"));
	} else pre.textContent = text;
	return pre;
}
