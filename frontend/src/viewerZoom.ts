/**
 * viewerZoom.ts — the image viewer's zoom and pan as pure math (no DOM), so
 * the gestures in sharedViewer.ts only measure and apply.
 *
 * The image box fills the stage and draws its content fitted (`object-fit:
 * contain`); the zoom is a CSS `translate(x, y) scale(s)` on that box with
 * the origin at its centre. So every point here is relative to the stage's
 * centre, and a content point p is drawn at `s·p + (x, y)`.
 */

export interface Box {
	w: number;
	h: number;
}

/** Scale (1 = fitted) and the translation in CSS px. */
export interface Zoom {
	s: number;
	x: number;
	y: number;
}

export interface Point {
	x: number;
	y: number;
}

export const FIT: Zoom = { s: 1, x: 0, y: 0 };

/** The least a zoom must go past 1 to count as zoomed (gestures, the button). */
const ZOOMED = 1.01;
/** The cap when the real size is smaller than this many times the fitted one. */
const MAX_SCALE = 4;

export function isZoomed(z: Zoom): boolean {
	return z.s > ZOOMED;
}

/** The size the content is drawn at with `object-fit: contain` (scaled up or down). */
export function fitted(natural: Box, stage: Box): Box {
	if (natural.w <= 0 || natural.h <= 0 || stage.w <= 0 || stage.h <= 0) return { w: 0, h: 0 };
	const k = Math.min(stage.w / natural.w, stage.h / natural.h);
	return { w: natural.w * k, h: natural.h * k };
}

/** The scale at which one image pixel is one CSS pixel. */
export function realScale(natural: Box, stage: Box): number {
	const f = fitted(natural, stage);
	return f.w > 0 ? natural.w / f.w : 1;
}

/** Up to 4×, or the real size when that is larger. */
export function maxScale(natural: Box, stage: Box): number {
	return Math.max(MAX_SCALE, realScale(natural, stage));
}

/** What double tap, the button and Enter go to: the real size, at least 2×. */
export function toggleScale(natural: Box, stage: Box): number {
	return Math.min(maxScale(natural, stage), Math.max(2, realScale(natural, stage)));
}

/**
 * Keeps the scale in [1, max] and the content covering the stage: on an
 * axis where it is larger than the stage no gap opens at either edge; on one
 * where it is smaller it stays centred.
 */
export function clampZoom(z: Zoom, content: Box, stage: Box, max: number): Zoom {
	const s = Math.min(max, Math.max(1, z.s));
	if (s <= 1) return FIT;
	const lim = (size: number, room: number, v: number) => {
		const slack = Math.max(0, (size * s - room) / 2);
		return Math.min(slack, Math.max(-slack, v));
	};
	return { s, x: lim(content.w, stage.w, z.x), y: lim(content.h, stage.h, z.y) };
}

/** Scale to `s` keeping the content point under `focus` where it is. */
export function zoomAt(
	z: Zoom,
	s: number,
	focus: Point,
	content: Box,
	stage: Box,
	max: number,
): Zoom {
	return pinch(z, focus, focus, s / z.s, content, stage, max);
}

/**
 * Two fingers: from `start` (the zoom when they landed, `from` their
 * midpoint then) to the midpoint `to` with the distance between them
 * multiplied by `ratio`. The content point under the first midpoint follows
 * the fingers, so a pinch zooms where it is made and moving them pans.
 */
export function pinch(
	start: Zoom,
	from: Point,
	to: Point,
	ratio: number,
	content: Box,
	stage: Box,
	max: number,
): Zoom {
	const s = Math.min(max, Math.max(1, start.s * ratio));
	const k = s / start.s;
	return clampZoom(
		{ s, x: to.x - k * (from.x - start.x), y: to.y - k * (from.y - start.y) },
		content,
		stage,
		max,
	);
}

export function pan(z: Zoom, dx: number, dy: number, content: Box, stage: Box, max: number): Zoom {
	return clampZoom({ s: z.s, x: z.x + dx, y: z.y + dy }, content, stage, max);
}
