/**
 * sharedVideo.ts — a shared video in the thread (#894 Adjuntos II).
 *
 * The frame has a FIXED shape from its first paint (16:9, `min(100%, 30rem)`
 * wide): every state — the button, the download's progress, the player, an
 * error — is drawn inside it, so the reading anchor and «↓ N nuevos» never
 * move. Nothing is downloaded until the person asks («Cargar video»); the
 * size comes from the file's record (`/shared/:id/meta`), read only when the
 * frame comes near the screen.
 *
 * Memory: ONE video loaded per tab. Loading another releases the previous
 * one (its blob URL revoked, its frame back to «Cargar video») — two 95 MB
 * blobs can close a phone's tab. Images keep their own cache (sharedStore).
 */

import { type AcpSharedFile, acpSharedMeta, fetchSharedProgress } from "./api.js";
import { fileIcon } from "./fileIcons.js";
import { formatBytes, middleCut, type SharedRef, VIDEO_MAX_BYTES } from "./sharedRefs.js";
import { onSharedRelease } from "./sharedStore.js";
import { downloadShared, isGone } from "./sharedViewer.js";
import { el } from "./ui.js";

/** The one loaded (or loading) video of the tab: releasing it puts its frame back. */
let current: { release: () => void } | null = null;

function releaseCurrent(): void {
	const c = current;
	current = null;
	c?.release();
}

// Leaving the project or the account drops the video with the images.
onSharedRelease(releaseCurrent);

/** Records already read, by id (a re-render does not read again). */
const metas = new Map<number, AcpSharedFile>();

function reducedMotion(): boolean {
	return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type WhenNear = (target: Element, fn: () => void) => void;

export function videoFrame(ref: SharedRef, whenNear: WhenNear): HTMLElement {
	const fig = el("figure", "md-figure md-video");
	const frame = el("div", "md-video-frame");
	fig.append(frame);
	const name = ref.name || `compartido ${ref.id}`;
	let size: number | null = metas.get(ref.id)?.size ?? null;
	let abort: AbortController | null = null;
	let url: string | null = null;

	const setState = (state: string, ...children: Node[]) => {
		frame.dataset.state = state;
		frame.replaceChildren(...children);
	};
	const nameLine = () => {
		const n = el("span", "md-video-name", middleCut(name, 40));
		n.title = name;
		return n;
	};
	const msg = (text: string, ...acts: HTMLElement[]) => {
		const box = el("div", "md-video-msg");
		box.append(el("span", undefined, text), ...acts);
		return box;
	};
	const actBtn = (text: string, onClick: () => void) => {
		const b = el("button", "acp-link md-media-act", text);
		b.type = "button";
		b.addEventListener("click", onClick);
		return b;
	};
	const download = () => actBtn("Descargar", () => void downloadShared(ref));

	const idle = () => {
		const b = el("button", "btn md-video-load");
		b.type = "button";
		b.append(
			fileIcon("video"),
			el("span", undefined, size === null ? "Cargar video" : `Cargar video · ${formatBytes(size)}`),
		);
		b.setAttribute(
			"aria-label",
			size === null ? `Cargar video ${name}` : `Cargar video ${name}, ${formatBytes(size)}`,
		);
		b.addEventListener("click", () => void load());
		const box = el("div", "md-video-idle");
		box.append(b, nameLine());
		setState("idle", box);
	};

	const release = () => {
		abort?.abort();
		abort = null;
		if (url) URL.revokeObjectURL(url);
		url = null;
		if (frame.isConnected) idle();
	};
	const me = { release };

	const load = async () => {
		if (size !== null && size > VIDEO_MAX_BYTES) {
			setState(
				"too-large",
				msg(
					`Pesa ${formatBytes(size)}, más que los ${formatBytes(VIDEO_MAX_BYTES)} que se pueden cargar acá.`,
					download(),
				),
			);
			return;
		}
		if (current !== me) releaseCurrent();
		current = me;
		const ctl = new AbortController();
		abort = ctl;
		const text = el("span", "md-video-progress-text", "Cargando…");
		const bar = el("div", "md-video-bar");
		bar.setAttribute("role", "progressbar");
		bar.setAttribute("aria-label", `Cargando ${name}`);
		bar.setAttribute("aria-valuemin", "0");
		bar.setAttribute("aria-valuemax", "100");
		const fill = el("div", "md-video-bar-fill");
		bar.append(fill);
		const cancel = el("button", "btn sm", "Cancelar");
		cancel.type = "button";
		cancel.addEventListener("click", () => {
			if (current === me) current = null;
			release();
			frame.querySelector<HTMLElement>(".md-video-load")?.focus();
		});
		const box = el("div", "md-video-loading");
		box.append(text, bar, cancel);
		setState("loading", box);
		try {
			const blob = await fetchSharedProgress(ref.id, ctl.signal, (loaded, total) => {
				const t = total ?? size;
				if (t) {
					const pct = Math.min(100, Math.round((loaded / t) * 100));
					text.textContent = `Cargando ${formatBytes(loaded)} de ${formatBytes(t)}`;
					bar.setAttribute("aria-valuenow", String(pct));
					fill.style.transform = `scaleX(${pct / 100})`;
				} else text.textContent = `Cargando ${formatBytes(loaded)}`;
			});
			if (abort !== ctl) return;
			abort = null;
			url = URL.createObjectURL(blob);
			const video = el("video", "md-video-player");
			video.controls = true;
			// The blob is already here: reading its metadata costs nothing and
			// tells a picture the browser cannot decode before anyone presses play.
			video.preload = "metadata";
			video.playsInline = true;
			video.setAttribute("aria-label", name);
			const unsupported = () => {
				if (frame.dataset.state !== "ready") return;
				video.pause();
				setState("unsupported", msg("Este navegador no puede reproducir este video.", download()));
			};
			video.addEventListener("error", unsupported);
			// An iPhone's .mov is often HEVC: Chrome/Firefox may open the
			// container and play its sound over a black frame, with no error.
			// A video track the browser cannot decode leaves no picture size.
			video.addEventListener("loadedmetadata", () => {
				if (video.videoWidth === 0 && video.videoHeight === 0) unsupported();
			});
			video.src = url;
			setState("ready", video);
			video.focus();
			// The download broke the person's gesture: the browser may refuse to
			// play. Then the still controls are the answer — nothing to say.
			if (!reducedMotion()) video.play()?.catch(() => undefined);
		} catch (err) {
			if (abort !== ctl) return;
			abort = null;
			if (current === me) current = null;
			if (isGone(err)) setState("gone", msg(`${name} ya no está disponible`));
			else
				setState(
					"error",
					msg(
						`No se pudo cargar ${name}.`,
						actBtn("Reintentar", () => void load()),
					),
				);
		}
	};

	idle();
	if (size === null)
		whenNear(frame, () => {
			acpSharedMeta(ref.id).then(
				(m) => {
					metas.set(ref.id, m);
					size = m.size;
					if (frame.dataset.state === "idle") idle();
				},
				(err) => {
					if (isGone(err) && frame.dataset.state === "idle")
						setState("gone", msg(`${name} ya no está disponible`));
				},
			);
		});
	return fig;
}
