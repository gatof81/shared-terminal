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
import { downloadName, kindOf, openWith, type SharedKind, type SharedRef } from "./sharedRefs.js";
import {
	cachedImage,
	keepImage,
	type SharedImage,
	sharedBlob,
	sharedImage,
} from "./sharedStore.js";
import { el } from "./ui.js";
import {
	clampZoom,
	FIT,
	fitted,
	isZoomed,
	maxScale,
	type Point,
	pan,
	pinch,
	toggleScale,
	type Zoom,
	zoomAt,
} from "./viewerZoom.js";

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
 * «Abrir». An image goes to the viewer (among `siblings`' images, when it
 * is one of them), a text type to the text viewer, a
 * PDF to a new tab with the browser's own viewer — where the browser has
 * none (`navigator.pdfViewerEnabled === false`: Chrome on Android), the
 * same as «Descargar». A ZIP has no «Abrir».
 */
export function openShared(
	ref: SharedRef,
	opener: HTMLElement | null,
	siblings: readonly SharedRef[] = [],
): void {
	const kind = kindOf(ref.name);
	if (isImage(ref)) {
		// The images of the list it was opened from (as loaded), so ‹ › walk them.
		const all = siblings.filter(isImage);
		const at = all.findIndex((r) => r.id === ref.id);
		if (at >= 0) openImageViewer(all, at, opener);
		else openImageViewer([ref], 0, opener);
	} else if (kind === "pdf") openPdf(ref);
	else if (isText(kind)) openTextViewer(ref, opener);
	else if (kind === "other") void openByContent(ref, opener);
	else void downloadShared(ref);
}

const isText = (kind: SharedKind) => kind === "md" || kind === "json" || kind === "text";

/**
 * A reference whose text names no type (an alt, a sentence: #463) and whose
 * record could not be read (the card reads it first and names the file by
 * it): the content is read once and its type decides — an image to the
 * image viewer, a text type to the text viewer, anything else saved as
 * «Descargar» would. A PDF is saved too: its tab can only be opened inside
 * the click, and the read is an await later.
 */
async function openByContent(ref: SharedRef, opener: HTMLElement | null): Promise<void> {
	let blob: Blob;
	try {
		blob = await sharedBlob(ref.id);
	} catch (err) {
		showToast(readError(ref.name || "El archivo", err), true);
		return;
	}
	const kind = kindOf(ref.name, blob.type);
	if (kind === "image") {
		keepImage(ref.id, blob);
		openImageViewer([ref], 0, opener);
	} else if (isText(kind)) openTextViewer(ref, opener, { kind, blob });
	else saveBlob(blob, downloadName(ref, blob.type));
}

function isImage(ref: SharedRef): boolean {
	return ref.image || kindOf(ref.name) === "image";
}

/**
 * Whether «Abrir» shows the file (a viewer, the PDF's tab). Never for a ZIP
 * (it would only download) nor a video (it plays in its frame). A name that
 * says no type: yes — «Abrir» reads the content and decides (openByContent).
 */
export function canOpen(ref: SharedRef): boolean {
	if (ref.image) return true;
	const w = openWith(ref.name);
	return w === null || w === "image" || w === "text" || w === "pdf";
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

function iconBtn(
	text: string,
	label: string,
	cls: string,
	onClick: (e: MouseEvent) => void,
): HTMLButtonElement {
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
 * Images from `start`: those of one message, or of the list it was opened
 * from (`openShared`'s siblings). ‹ › and ← → move among them, swipe on a
 * phone (down closes, a tap shows/hides the bar). Zoom (viewerZoom.ts): two
 * fingers, double tap / double click, Ctrl/⌘ + wheel or a trackpad's pinch,
 * + − 0, and «Ampliar» / «Ajustar»; zoomed, one finger or the mouse moves
 * the image and no swipe changes or closes it. Another image starts fitted.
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
	img.draggable = false;
	const state = el("p", "sv-state");
	state.setAttribute("role", "status");
	stage.append(img, state);
	let i = Math.max(0, Math.min(start, refs.length - 1));
	let current: SharedImage | null = null;
	let token = 0;
	let zoom: Zoom = FIT;

	const zoomBtn = iconBtn("Ampliar", "Ampliar", "sv-btn sv-zoom", () => toggleZoom(null));
	const dlBtn = iconBtn("⤓", "Descargar", "sv-btn", () => {
		const ref = refs[i];
		if (!ref) return;
		if (current) saveBlob(current.blob, downloadName(ref, current.blob.type));
		else void downloadShared(ref);
	});
	// A click that ends a pinch or a pan (a finger that began on ‹ or ›) is not
	// a step; a keyboard's (detail 0) always is.
	const step = (d: number) => (e: MouseEvent) => {
		if (e.detail > 0 && moved) return;
		go(i + d);
	};
	const prev = iconBtn("‹", "Imagen anterior", "sv-nav sv-prev", step(-1));
	const next = iconBtn("›", "Imagen siguiente", "sv-nav sv-next", step(1));
	bar.append(caption, count, dlBtn, zoomBtn, closeBtn());
	card.append(bar, stage, prev, next);

	// ── Zoom ──
	function geometry() {
		const stageBox = { w: stage.clientWidth, h: stage.clientHeight };
		const natural = { w: img.naturalWidth, h: img.naturalHeight };
		return {
			stage: stageBox,
			natural,
			content: fitted(natural, stageBox),
			max: maxScale(natural, stageBox),
		};
	}
	/** A client point as the zoom's: relative to the stage's centre. */
	function local(x: number, y: number): Point {
		const r = stage.getBoundingClientRect();
		return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 };
	}
	function canZoom(): boolean {
		return !img.hidden && img.complete && img.naturalWidth > 0;
	}
	function apply(z: Zoom): void {
		zoom = z;
		const on = isZoomed(z);
		img.style.transform = on ? `translate(${z.x}px, ${z.y}px) scale(${z.s})` : "";
		stage.classList.toggle("is-zoomed", on);
		const label = on ? "Ajustar" : "Ampliar";
		zoomBtn.textContent = label;
		zoomBtn.title = label;
		zoomBtn.setAttribute("aria-label", label);
		zoomBtn.disabled = !canZoom();
	}
	function zoomTo(s: number, at: Point | null): void {
		if (!canZoom()) return;
		const g = geometry();
		apply(zoomAt(zoom, s, at ?? { x: 0, y: 0 }, g.content, g.stage, g.max));
	}
	function toggleZoom(at: Point | null): void {
		if (isZoomed(zoom)) apply(FIT);
		else if (canZoom()) {
			const g = geometry();
			zoomTo(toggleScale(g.natural, g.stage), at);
		}
	}
	img.addEventListener("load", () => apply(FIT));
	// A rotated phone or a resized window: the same zoom, kept inside the new stage.
	const onResize = () => {
		if (!isZoomed(zoom) || !canZoom()) return;
		const g = geometry();
		apply(clampZoom(zoom, g.content, g.stage, g.max));
	};
	window.addEventListener("resize", onResize);

	function show(): void {
		const ref = refs[i] as SharedRef;
		const t = ++token;
		caption.textContent = ref.name || `Imagen ${i + 1}`;
		count.textContent = refs.length > 1 ? `${i + 1} de ${refs.length}` : "";
		prev.hidden = next.hidden = refs.length < 2;
		// Disabling the focused ‹ or › drops the focus to the body, out of the
		// dialog's keys: it goes to the other one first.
		const focused = document.activeElement;
		if (i === 0 && focused === prev) next.focus();
		if (i === refs.length - 1 && focused === next) prev.focus();
		prev.disabled = i === 0;
		next.disabled = i === refs.length - 1;
		current = cachedImage(ref.id);
		const draw = (got: SharedImage) => {
			if (t !== token) return;
			current = got;
			img.alt = ref.name;
			img.src = got.url;
			img.hidden = false;
			state.textContent = "";
			state.hidden = true;
			apply(FIT);
		};
		img.hidden = true;
		img.removeAttribute("src");
		state.hidden = false;
		apply(FIT);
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
		apply(FIT);
	});
	function go(n: number): void {
		if (n < 0 || n >= refs.length || n === i) return;
		i = n;
		show();
	}
	card.addEventListener("keydown", (e) => {
		// Ctrl/⌘ with + − 0 is the browser's own zoom: left to it.
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		if (e.key === "ArrowLeft") go(i - 1);
		else if (e.key === "ArrowRight") go(i + 1);
		else if (e.key === "+" || e.key === "=") zoomTo(zoom.s * KEY_STEP, null);
		else if (e.key === "-" || e.key === "−") zoomTo(zoom.s / KEY_STEP, null);
		else if (e.key === "0") apply(FIT);
		else return;
		e.preventDefault();
	});
	// Ctrl/⌘ + wheel, and a trackpad's pinch (which arrives as one): zoom at
	// the pointer. A plain wheel moves a zoomed image. Never the page's zoom.
	stage.addEventListener(
		"wheel",
		(e) => {
			if (e.ctrlKey || e.metaKey) {
				e.preventDefault();
				zoomTo(zoom.s * Math.exp(-e.deltaY * 0.01), local(e.clientX, e.clientY));
			} else if (isZoomed(zoom)) {
				e.preventDefault();
				const g = geometry();
				apply(pan(zoom, -e.deltaX, -e.deltaY, g.content, g.stage, g.max));
			}
		},
		{ passive: false },
	);
	// Safari's own pinch events: the page is never zoomed under the viewer.
	root.addEventListener("gesturestart", (e) => e.preventDefault());

	// ── Pointers ──
	// Fitted, one touch finger: a horizontal swipe changes the image, one
	// down closes, a tap toggles the bar (late, so a double tap can zoom
	// instead). Two fingers pinch; zoomed, one finger or the mouse pans.
	const pts = new Map<number, Point>();
	let down: { x: number; y: number; id: number; touch: boolean; nav: boolean } | null = null;
	/** The gesture was a pinch or a pan: its end is not a swipe nor a tap. */
	let moved = false;
	let pinchFrom: { z: Zoom; mid: Point; dist: number } | null = null;
	let lastTap: { x: number; y: number; t: number } | null = null;
	let tapTimer: ReturnType<typeof setTimeout> | null = null;
	let lastTouchUp = 0;
	const mid = (): Point => {
		const [a, b] = [...pts.values()] as [Point, Point];
		return local((a.x + b.x) / 2, (a.y + b.y) / 2);
	};
	const dist = (): number => {
		const [a, b] = [...pts.values()] as [Point, Point];
		return Math.hypot(a.x - b.x, a.y - b.y) || 1;
	};
	const startPinch = () => {
		pinchFrom = canZoom() ? { z: zoom, mid: mid(), dist: dist() } : null;
	};
	const press = (e: PointerEvent, nav: boolean) => {
		const touch = e.pointerType !== "mouse";
		if (nav && !touch) {
			// A mouse on ‹ › is a click, never part of a gesture.
			if (pts.size === 0) moved = false;
			return;
		}
		if (!touch && (e.button !== 0 || !isZoomed(zoom))) return;
		pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
		// A finger on ‹ › is not captured: alone, its tap is the button's click.
		if (!nav) {
			try {
				// The moves stay the stage's when a finger slides over the bar or ‹ ›.
				stage.setPointerCapture(e.pointerId);
			} catch {
				// Not an active pointer (a synthetic event): its moves still reach the stage.
			}
		}
		if (pts.size === 1) {
			down = { x: e.clientX, y: e.clientY, id: e.pointerId, touch, nav };
			moved = false;
		} else if (pts.size === 2) {
			moved = true;
			startPinch();
		}
	};
	stage.addEventListener("pointerdown", (e) => press(e, false));
	// A pinch may start with one finger on ‹ or ›: that finger is one of the
	// two (the buttons sit over the stage, not in it), and its lift is no step.
	for (const b of [prev, next]) b.addEventListener("pointerdown", (e) => press(e, true));
	// The card hears the stage's captured fingers and the uncaptured ones on ‹ ›.
	card.addEventListener("pointermove", (e) => {
		const p = pts.get(e.pointerId);
		if (!p) return;
		const dx = e.clientX - p.x;
		const dy = e.clientY - p.y;
		pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pts.size === 2 && pinchFrom) {
			const g = geometry();
			apply(
				pinch(
					pinchFrom.z,
					pinchFrom.mid,
					mid(),
					dist() / pinchFrom.dist,
					g.content,
					g.stage,
					g.max,
				),
			);
		} else if (pts.size === 1 && isZoomed(zoom)) {
			if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) moved = true;
			const g = geometry();
			apply(pan(zoom, dx, dy, g.content, g.stage, g.max));
		}
	});
	const lift = (e: PointerEvent): boolean => {
		if (!pts.delete(e.pointerId)) return false;
		// One of two fingers up: the other goes on panning, from where it is.
		if (pts.size === 1) pinchFrom = null;
		return true;
	};
	card.addEventListener("pointerup", (e) => {
		if (!lift(e)) return;
		const from = down;
		if (pts.size > 0 || !from) return;
		down = null;
		if (!from.touch || moved || from.nav) return;
		lastTouchUp = e.timeStamp;
		const dx = e.clientX - from.x;
		const dy = e.clientY - from.y;
		if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return tap(e);
		if (isZoomed(zoom)) return;
		if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? i + 1 : i - 1);
		else if (dy > 80 && dy > Math.abs(dx)) dialog.close();
	});
	card.addEventListener("pointercancel", (e) => {
		lift(e);
		if (pts.size === 0) down = null;
	});
	stage.addEventListener("dblclick", (e) => {
		// A browser may also make a dblclick of a double tap: the touch path had it.
		if (lastTouchUp && e.timeStamp - lastTouchUp < 600) return;
		toggleZoom(local(e.clientX, e.clientY));
	});
	function tap(e: PointerEvent): void {
		const near =
			lastTap &&
			e.timeStamp - lastTap.t < DOUBLE_TAP_MS &&
			Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30;
		if (near) {
			lastTap = null;
			if (tapTimer) clearTimeout(tapTimer);
			tapTimer = null;
			toggleZoom(local(e.clientX, e.clientY));
			return;
		}
		lastTap = { x: e.clientX, y: e.clientY, t: e.timeStamp };
		tapTimer = setTimeout(() => {
			tapTimer = null;
			card.classList.toggle("bar-hidden");
		}, DOUBLE_TAP_MS);
	}

	document.body.append(root);
	const dialog = createDialog(root, {
		history: true,
		initialFocus: () => card.querySelector<HTMLElement>(".modal-close"),
		onClose: () => {
			token++;
			if (tapTimer) clearTimeout(tapTimer);
			window.removeEventListener("resize", onResize);
			root.remove();
		},
	});
	show();
	dialog.open(opener);
}

/** A second tap within this, near the first, is a double tap. */
const DOUBLE_TAP_MS = 300;
/** What + and − multiply or divide the scale by. */
const KEY_STEP = 1.5;

// ── Text viewer ──────────────────────────────────────────────────────────

/** What the text viewer reads at most; beyond it, «Descargar». */
export const TEXT_VIEW_MAX = 2 * 1024 * 1024;
/** Markdown past this shows its source, as the Files view does. */
const MD_RENDER_MAX = 256 * 1024;

/**
 * MD rendered, JSON highlighted, TXT / LOG / CSV in mono — up to 2 MiB.
 * `known`: the kind and content already read (a name that says no type).
 */
export function openTextViewer(
	ref: SharedRef,
	opener: HTMLElement | null,
	known?: { kind: SharedKind; blob: Blob },
): void {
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
		history: true,
		initialFocus: () => card.querySelector<HTMLElement>(".modal-close"),
		onClose: () => {
			live = false;
			root.remove();
		},
	});
	dialog.open(opener);
	(known ? Promise.resolve(known.blob) : sharedBlob(ref.id)).then(
		async (blob) => {
			if (!live) return;
			if (blob.size > TEXT_VIEW_MAX) {
				state.textContent = "Es muy grande para verlo acá.";
				return;
			}
			const text = await blob.text();
			if (!live) return;
			body.replaceChildren(textBody(known?.kind ?? kindOf(ref.name), text));
		},
		(err) => {
			if (live) state.textContent = readError(ref.name, err);
		},
	);
}

function textBody(kind: SharedKind, text: string): HTMLElement {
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
