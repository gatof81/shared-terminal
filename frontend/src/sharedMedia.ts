/**
 * sharedMedia.ts — shared files drawn in the thread (#894 R-C).
 *
 * markdown.ts leaves a marker where an agent's answer names `shared:<id>`;
 * a person's message names them one per line (sharedRefs.personParts).
 * Here each becomes:
 *   - an image: a frame of FIXED height (240 px; 200 on a phone) from the
 *     first frame on — loading, loaded, failed or gone take the same height,
 *     so the reading anchor and «↓ N nuevos» never move when an image
 *     arrives (only its width changes); several in a row: a strip of tiles;
 *   - anything else: a card with «Abrir» (when it shows the file) and
 *     «Descargar»; a link whose text names no type reads its record first.
 * An image is read only when it comes near the screen (IntersectionObserver,
 * 300 px ahead), through sharedStore's queue of 3 and its cache by id.
 */

import type { AcpSharedFile } from "./api.js";
import { type FileIconName, fileIcon } from "./fileIcons.js";
import {
	formatBytes,
	isVideoRef,
	kindOf,
	middleCut,
	type OpenWith,
	openWith,
	type PersonPart,
	type SharedRef,
	typeLabel,
} from "./sharedRefs.js";
import {
	cachedImage,
	cachedMeta,
	type SharedImage,
	sharedImage,
	sharedMeta,
} from "./sharedStore.js";
import { videoFrame } from "./sharedVideo.js";
import { canOpen, downloadShared, isGone, openImageViewer, openShared } from "./sharedViewer.js";
import { el } from "./ui.js";

// ── Lazy load ────────────────────────────────────────────────────────────

const onNear = new WeakMap<Element, () => void>();
/** One observer per scroll container: its 300 px margin is measured there. */
const observers = new Map<Element | null, IntersectionObserver>();
/** Built but not yet in the page: observed once they are (or dropped). */
let unplaced: Element[] = [];
let placing = 0;
/** Frames since the last target was built (reset by each). */
let frames = 0;

/**
 * The thread is a scroll box inside the page: an observer rooted at the
 * viewport would clip at the box's edge and never load ahead. So the root
 * is the scroll box the target ends up in — known only once it is placed.
 */
function scrollRootOf(target: Element): Element | null {
	return target.closest(".acp-chat-thread, .sl-body, .st-body");
}

function observe(target: Element): void {
	const root = scrollRootOf(target);
	let io = observers.get(root);
	if (!io) {
		const made = new IntersectionObserver(
			(entries) => {
				for (const e of entries) {
					if (!e.isIntersecting) continue;
					made.unobserve(e.target);
					const f = onNear.get(e.target);
					onNear.delete(e.target);
					f?.();
				}
			},
			{ root, rootMargin: "300px" },
		);
		observers.set(root, made);
		io = made;
	}
	io.observe(target);
}

function placeSoon(): void {
	frames = 0;
	if (placing) return;
	const tick = () => {
		unplaced = unplaced.filter((t) => {
			if (!t.isConnected) return true;
			observe(t);
			return false;
		});
		// A build that never reaches the page (a re-render replaced it) is
		// dropped after ~10 s without a new one.
		if (unplaced.length && ++frames < 600) placing = requestAnimationFrame(tick);
		else {
			unplaced = [];
			placing = 0;
		}
	};
	placing = requestAnimationFrame(tick);
}

/** `fn` once, when `target` comes within 300 px of its scroll box's view (at once without IntersectionObserver). */
function whenNear(target: Element, fn: () => void): void {
	if (typeof IntersectionObserver === "undefined") {
		queueMicrotask(fn);
		return;
	}
	onNear.set(target, fn);
	if (target.isConnected) observe(target);
	else {
		unplaced.push(target);
		placeSoon();
	}
}

// ── An image's load, shared by the frame and the tile ────────────────────

type ImgState = "idle" | "loading" | "ok" | "error" | "gone" | "unsupported";

/**
 * Loads `ref` into `img` when near; `onState` draws each state. A cached
 * image is drawn at once (a re-render never flashes «Cargando…»).
 */
function loadInto(
	box: HTMLElement,
	img: HTMLImageElement,
	ref: SharedRef,
	onState: (s: ImgState, got?: SharedImage) => void,
): () => void {
	const draw = (got: SharedImage) => {
		img.alt = ref.name;
		img.src = got.url;
		onState("ok", got);
	};
	img.addEventListener("error", () => onState("unsupported"));
	const load = () => {
		onState("loading");
		sharedImage(ref.id).then(draw, (err) => onState(isGone(err) ? "gone" : "error"));
	};
	const have = cachedImage(ref.id);
	if (have) draw(have);
	else {
		onState("idle");
		whenNear(box, load);
	}
	return load;
}

/** A small thumbnail (the Biblioteca's 32 px): read when near, `onState(true)` once drawn. */
export function lazyThumb(
	box: HTMLElement,
	img: HTMLImageElement,
	ref: SharedRef,
	onState: (shown: boolean) => void,
): void {
	loadInto(box, img, ref, (s) => onState(s === "ok"));
}

const FRAME_H = { wide: 240, phone: 200 };
const MIN_W = 120;

function phone(): boolean {
	return typeof matchMedia === "function" && matchMedia("(max-width: 768px)").matches;
}

/** One image: its frame (fixed height) and its caption (the alt, or the name). */
function imageFrame(ref: SharedRef, all: readonly SharedRef[], index: number): HTMLElement {
	const fig = el("figure", "md-figure");
	const frame = el("div", "md-media");
	const open = el("button", "md-media-open");
	open.type = "button";
	const label = ref.name || `compartido ${ref.id}`;
	open.setAttribute("aria-label", `Ver imagen: ${label}`);
	const img = el("img", "md-media-img");
	img.decoding = "async";
	img.hidden = true;
	const ph = el("span", "md-media-ph");
	const icon = el("span", "md-media-icon");
	icon.append(fileIcon("image"));
	const phText = el("span", "md-media-text");
	ph.append(icon, phText);
	open.append(img, ph);
	const msg = el("div", "md-media-msg");
	msg.hidden = true;
	frame.append(open, msg);
	fig.append(frame);
	fig.append(el("figcaption", "md-media-cap", label));
	open.addEventListener("click", () => openImageViewer(all, index, open));
	const retry = loadInto(frame, img, ref, (s, got) => {
		frame.dataset.state = s;
		open.hidden = s === "error" || s === "gone" || s === "unsupported";
		msg.hidden = !open.hidden;
		img.hidden = s !== "ok";
		ph.hidden = s === "ok";
		ph.removeAttribute("role");
		if (s === "idle") phText.textContent = label;
		else if (s === "loading") {
			phText.textContent = "Cargando…";
			ph.setAttribute("role", "status");
		} else if (s === "ok" && got) {
			const fitWidth = () => {
				const h = phone() ? FRAME_H.phone : FRAME_H.wide;
				if (img.naturalWidth > 0 && img.naturalHeight > 0)
					frame.style.width = `${Math.max(MIN_W, Math.round((h * img.naturalWidth) / img.naturalHeight))}px`;
			};
			if (img.complete) fitWidth();
			else img.addEventListener("load", fitWidth, { once: true });
		} else if (s === "error") {
			msg.replaceChildren(
				el("span", undefined, `No se pudo cargar ${label}`),
				linkBtn("Reintentar", () => retry()),
			);
		} else if (s === "gone")
			msg.replaceChildren(el("span", undefined, `${label} ya no está disponible`));
		else if (s === "unsupported")
			msg.replaceChildren(
				el("span", undefined, `Tu navegador no puede mostrar ${label}`),
				linkBtn("Descargar", () => void downloadShared(ref)),
			);
	});
	return fig;
}

/** Several images together: tiles; the 4th says «+N» when there are more (and opens there). */
function imageStrip(
	refs: readonly SharedRef[],
	all: readonly SharedRef[],
	offset: number,
): HTMLElement {
	const strip = el("div", "md-strip");
	const shown = refs.length > 4 ? 4 : refs.length;
	for (let i = 0; i < shown; i++) {
		const ref = refs[i] as SharedRef;
		const tile = el("button", "md-tile");
		tile.type = "button";
		const label = ref.name || `compartido ${ref.id}`;
		const more = i === 3 && refs.length > 4 ? refs.length - 3 : 0;
		const name = `Ver imagen ${offset + i + 1} de ${all.length}: ${label}${more ? ` (y ${more - 1} más)` : ""}`;
		tile.setAttribute("aria-label", name);
		tile.title = label;
		const img = el("img", "md-tile-img");
		img.decoding = "async";
		img.hidden = true;
		const ph = el("span", "md-tile-ph");
		ph.setAttribute("aria-hidden", "true");
		ph.append(fileIcon("image"));
		tile.append(img, ph);
		if (more) {
			const plus = el("span", "md-tile-more", `+${more}`);
			plus.setAttribute("aria-hidden", "true");
			tile.append(plus);
		}
		let state: ImgState = "idle";
		const retry = loadInto(tile, img, ref, (s) => {
			state = s;
			tile.dataset.state = s;
			img.hidden = s !== "ok";
			ph.hidden = s === "ok";
			ph.replaceChildren(fileIcon(s === "error" || s === "gone" ? "warn" : "image"));
			tile.title =
				s === "error"
					? `No se pudo cargar ${label} · Reintentar`
					: s === "gone"
						? `${label} ya no está disponible`
						: label;
			tile.setAttribute(
				"aria-label",
				s === "error" ? `No se pudo cargar ${label}. Reintentar` : s === "gone" ? tile.title : name,
			);
		});
		tile.addEventListener("click", () => {
			if (state === "error") retry();
			else if (state !== "gone") openImageViewer(all, offset + i, tile);
		});
		strip.append(tile);
	}
	return strip;
}

function linkBtn(text: string, onClick: () => void): HTMLButtonElement {
	const b = el("button", "acp-link md-media-act", text);
	b.type = "button";
	b.addEventListener("click", onClick);
	return b;
}

/**
 * A file that is not an image: type, name (never cut), «Abrir» only when it
 * shows the file (a viewer, the PDF's tab: never for a ZIP) and «Descargar».
 *
 * A link's text is free (`[captura del login](shared:7)`): when it names no
 * type, the card reads the file's record when it comes near (once per id,
 * sharedStore) and is redrawn by it — the real name and type, the size, the
 * text the agent wrote as a description, and «Abrir» by the real type (an
 * image to the viewer, never a download). Until then there is no «Abrir».
 * Such a card never changes its height when the record arrives (the reading
 * anchor): its name takes two lines' room from the first paint (CSS
 * `.by-record`) and is cut in the middle past NAME_ROOM characters — the
 * link's text before, the real name after, either can be the longer one —
 * the whole name in its title and in the buttons' labels; the record's line
 * is one line; «ya no está» keeps the buttons' height.
 */
export function fileCard(ref: SharedRef): HTMLElement {
	const card = el("div", "shared-card");
	const type = el("span", "shared-card-type");
	type.setAttribute("aria-hidden", "true");
	const nameEl = el("span", "shared-card-name");
	const sub = el("span", "shared-card-sub");
	const info = el("span", "shared-card-info");
	info.append(nameEl, sub);
	const acts = el("div", "shared-card-acts");
	card.append(type, info, acts);
	const byRecord = openWith(ref.name) === null;
	if (byRecord) card.classList.add("by-record");

	const draw = (shown: SharedRef, open: boolean, desc = "", size: number | null = null) => {
		const name = shown.name || `compartido ${shown.id}`;
		type.replaceChildren(
			fileIcon(iconOf(shown.name)),
			el("span", undefined, typeLabel(shown.name)),
		);
		nameEl.textContent = byRecord ? middleCut(name, NAME_ROOM) : name;
		nameEl.title = nameEl.textContent === name ? "" : name;
		const line = [size === null ? "" : formatBytes(size), desc].filter(Boolean).join(" · ");
		sub.textContent = line;
		sub.title = line;
		sub.hidden = line === "";
		acts.replaceChildren();
		if (open) {
			const b = el("button", "btn sm shared-card-open", "Abrir");
			b.type = "button";
			b.setAttribute("aria-label", `Abrir ${name}`);
			b.addEventListener("click", () => openShared(shown, b));
			acts.append(b);
		}
		const dl = el("button", "btn sm", "Descargar");
		dl.type = "button";
		dl.setAttribute("aria-label", `Descargar ${name}`);
		dl.addEventListener("click", () => void downloadShared(shown));
		acts.append(dl);
	};
	const drawMeta = (m: AcpSharedFile) => {
		const real: SharedRef = { id: ref.id, name: m.name, image: m.mime.startsWith("image/") };
		const desc = ref.name.trim() === m.name ? "" : ref.name.trim();
		draw(real, opensByType(openWith(m.name, m.mime)), desc, m.size);
	};

	if (!byRecord) {
		draw(ref, canOpen(ref));
		return card;
	}
	const have = cachedMeta(ref.id);
	if (have) {
		drawMeta(have);
		return card;
	}
	// Not known yet: the text as written, and only «Descargar».
	draw(ref, false);
	whenNear(card, () => {
		sharedMeta(ref.id).then(drawMeta, (err) => {
			if (isGone(err)) {
				card.dataset.state = "gone";
				acts.replaceChildren(
					el("span", "shared-card-gone", `${ref.name || "El archivo"} ya no está disponible`),
				);
			} else draw(ref, true); // «Abrir» reads the content and decides (openByContent).
		});
	});
	return card;
}

/**
 * What two lines of a card's name hold at 320 px (the narrowest phone, a
 * list's indent included), with room for the breaks a name's words force.
 */
const NAME_ROOM = 28;

/** «Abrir» by the real type: a viewer or the PDF's tab; a video plays in its frame, a ZIP only downloads. */
function opensByType(w: OpenWith | null): boolean {
	return w === "image" || w === "text" || w === "pdf";
}

/** The icon of a file by its name: image, video, archive (zip) or document. */
export function iconOf(name: string): FileIconName {
	const k = kindOf(name);
	return k === "image" ? "image" : k === "video" ? "video" : k === "zip" ? "archive" : "document";
}

/** A file that is not an image: a video's frame, or a card. */
function fileOrVideo(ref: SharedRef): HTMLElement {
	return isVideoRef(ref) ? videoFrame(ref, whenNear) : fileCard(ref);
}

/** A run of references: images together (frame or strip), each other file a card. */
function refsGroup(
	refs: readonly SharedRef[],
	all: readonly SharedRef[],
	offset: number,
): HTMLElement[] {
	const out: HTMLElement[] = [];
	const images = refs.filter((r) => r.image);
	if (images.length === 1) out.push(imageFrame(images[0] as SharedRef, all, offset));
	else if (images.length > 1) out.push(imageStrip(images, all, offset));
	for (const r of refs) if (!r.image) out.push(fileOrVideo(r));
	return out;
}

// ── Agent text (rendered Markdown) ───────────────────────────────────────

function refOfMarker(m: HTMLElement): SharedRef {
	return {
		id: Number(m.dataset.shared),
		name: m.dataset.name ?? "",
		image: m.dataset.kind === "image",
	};
}

/** A paragraph that holds only image markers (and spaces / line breaks). */
function imagesOnly(p: Element): HTMLElement[] | null {
	const out: HTMLElement[] = [];
	for (const n of p.childNodes) {
		if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() === "") continue;
		if (n instanceof HTMLElement && n.tagName === "BR") continue;
		if (n instanceof HTMLElement && n.classList.contains("md-shared") && n.dataset.kind === "image")
			out.push(n);
		else return null;
	}
	return out.length ? out : null;
}

/**
 * Completes markdown.ts's `.md-shared` markers in `root` (one message).
 * Images in a row — in one paragraph, or in consecutive paragraphs holding
 * only images — are one strip; the viewer goes through the message's images.
 */
export function hydrateShared(root: HTMLElement): void {
	const markers = [...root.querySelectorAll<HTMLElement>(".md-shared")];
	if (markers.length === 0) return;
	const all = markers.filter((m) => m.dataset.kind === "image").map(refOfMarker);
	let at = 0;
	const done = new Set<HTMLElement>();
	for (const m of markers) {
		if (done.has(m)) continue;
		if (m.dataset.kind !== "image") {
			m.replaceWith(fileOrVideo(refOfMarker(m)));
			continue;
		}
		const p = m.parentElement;
		const only = p?.tagName === "P" ? imagesOnly(p) : null;
		if (p && only) {
			// This paragraph and the image-only ones right after it.
			const group = [...only];
			const paras: Element[] = [p];
			let next = p.nextElementSibling;
			while (next?.tagName === "P") {
				const more = imagesOnly(next);
				if (!more) break;
				group.push(...more);
				paras.push(next);
				next = next.nextElementSibling;
			}
			for (const g of group) done.add(g);
			const refs = group.map(refOfMarker);
			const box = el("div", "md-media-group");
			if (refs.length === 1) box.append(imageFrame(refs[0] as SharedRef, all, at));
			else box.append(imageStrip(refs, all, at));
			at += refs.length;
			p.replaceWith(box);
			for (const x of paras.slice(1)) x.remove();
			continue;
		}
		// An image inside a sentence: its frame, on a line of its own.
		m.replaceWith(imageFrame(refOfMarker(m), all, at++));
	}
}

// ── A person's message ───────────────────────────────────────────────────

/**
 * The person's text is never Markdown: it stays as typed. Only a line that
 * is nothing but one reference is a file (sharedRefs.personParts).
 */
export function personBody(
	parts: readonly PersonPart[],
	// How a stretch of text is drawn: the thread passes its own (H24, typedBody).
	textEl: (text: string) => HTMLElement = (t) => el("pre", "acp-msg-text", t),
): HTMLElement {
	const box = el("div", "acp-msg-body acp-msg-parts");
	const all = parts.flatMap((p) => (p.kind === "refs" ? p.refs.filter((r) => r.image) : []));
	let at = 0;
	for (const part of parts) {
		if (part.kind === "text") box.append(textEl(part.text));
		else {
			const g = el("div", "md-media-group");
			g.append(...refsGroup(part.refs, all, at));
			at += part.refs.filter((r) => r.image).length;
			box.append(g);
		}
	}
	return box;
}
