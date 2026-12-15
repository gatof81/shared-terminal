/**
 * sharedStore.ts — shared files' content for the thread (#894 R-C).
 *
 * Every read is `GET /api/acp/shared/:id` (a blob; the backend limits each
 * caller to 300 a minute), so:
 *   - at most 3 downloads at once (a queue, oldest first): a topic with 30
 *     screenshots does not ask for them all in the same instant;
 *   - an image's blob URL is kept by id, so a re-render (syncChildren
 *     rebuilding a row, a page reloaded) shows it again without a read.
 *     The cache is dropped when the person leaves the project or logs out
 *     (`releaseShared`), revoking every URL.
 * Other files (a PDF, a log) are read when the person opens or downloads
 * them, and not kept: they can be 25 MB. A file's record (`/meta`: its
 * real name, type and size) is kept by id too: a card whose text names no
 * type, and a video's frame, read it once.
 */

import { type AcpSharedFile, acpSharedMeta, fetchSharedBlob } from "./api.js";

export interface SharedImage {
	blob: Blob;
	url: string;
}

const MAX_RUNNING = 3;
let running = 0;
const waiting: Array<() => void> = [];

/** Runs `job` when one of the 3 download places is free. */
function queued<T>(job: () => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const start = () => {
			running++;
			job()
				.then(resolve, reject)
				.finally(() => {
					running--;
					waiting.shift()?.();
				});
		};
		if (running < MAX_RUNNING) start();
		else waiting.push(start);
	});
}

const images = new Map<number, SharedImage>();
const loading = new Map<number, Promise<SharedImage>>();
/** Bumped by releaseShared: a read that started before it is not cached. */
let gen = 0;

/** The image already in memory, if any (a re-render draws it at once). */
export function cachedImage(id: number): SharedImage | null {
	return images.get(id) ?? null;
}

/** An image's content as a blob URL, read once per id (a failure is not kept: a retry reads again). */
export function sharedImage(id: number): Promise<SharedImage> {
	const have = images.get(id);
	if (have) return Promise.resolve(have);
	const pending = loading.get(id);
	if (pending) return pending;
	const g = gen;
	const p = queued(() => fetchSharedBlob(id)).then(
		(blob) => {
			loading.delete(id);
			const img = { blob, url: URL.createObjectURL(blob) };
			// Released meanwhile: the caller still gets it, the cache does not.
			if (g === gen) images.set(id, img);
			return img;
		},
		(err) => {
			if (g === gen) loading.delete(id);
			throw err;
		},
	);
	loading.set(id, p);
	return p;
}

/**
 * Content read for another reason that turned out to be an image («Abrir»
 * of a name with no type): kept, so the viewer shows it without a second read.
 */
export function keepImage(id: number, blob: Blob): void {
	if (images.has(id)) return;
	images.set(id, { blob, url: URL.createObjectURL(blob) });
}

const metas = new Map<number, AcpSharedFile>();
const metaLoading = new Map<number, Promise<AcpSharedFile>>();

/** A file's record already read (its real name, type and size), if any. */
export function cachedMeta(id: number): AcpSharedFile | null {
	return metas.get(id) ?? null;
}

/** A file's record, read once per id through the same queue (a failure is not kept). */
export function sharedMeta(id: number): Promise<AcpSharedFile> {
	const have = metas.get(id);
	if (have) return Promise.resolve(have);
	const pending = metaLoading.get(id);
	if (pending) return pending;
	const g = gen;
	const p = queued(() => acpSharedMeta(id)).then(
		(m) => {
			if (g === gen) {
				metaLoading.delete(id);
				metas.set(id, m);
			}
			return m;
		},
		(err) => {
			if (g === gen) metaLoading.delete(id);
			throw err;
		},
	);
	metaLoading.set(id, p);
	return p;
}

/** Any file's content (an image's from memory when it is there). */
export function sharedBlob(id: number): Promise<Blob> {
	const have = images.get(id);
	if (have) return Promise.resolve(have.blob);
	return queued(() => fetchSharedBlob(id));
}

const releaseHooks: Array<() => void> = [];
/** Also dropped by releaseShared (the tab's one loaded video). */
export function onSharedRelease(fn: () => void): void {
	releaseHooks.push(fn);
}

/** Out of the project, or out of the account: nothing of it stays in memory. */
export function releaseShared(): void {
	gen++;
	for (const fn of releaseHooks) fn();
	for (const img of images.values()) URL.revokeObjectURL(img.url);
	images.clear();
	loading.clear();
	metas.clear();
	metaLoading.clear();
}

/** A deleted file: its image is forgotten so the thread shows it gone. */
export function forgetShared(id: number): void {
	const img = images.get(id);
	if (img) URL.revokeObjectURL(img.url);
	images.delete(id);
	metas.delete(id);
}
