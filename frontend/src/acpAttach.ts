/**
 * acpAttach.ts — the person's attachments in a topic's composer (#894 R-C).
 *
 * Added with 📎, by dropping files on the topic or by pasting an image; each
 * is uploaded AT ONCE (2 at a time, `POST /api/acp/shared?conversationId=`
 * with `X-ST-Upload: 1`), not on send, so sending only waits for what is
 * still on its way. A chip per file: thumbnail or type, name cut in the
 * middle, size / progress / ✓ / the error in words, and ×. Removing an
 * uploaded one deletes it from the server without asking (it was never
 * sent); removing one on its way aborts it.
 *
 * The send (acpThread) takes the uploaded files with the text: their
 * references go at the end of the body (sharedRefs.withRefs) and their ids
 * as `attachments`. Chips live with the chat's draft while the page is open
 * (one list per topic); nothing survives a reload in v1.
 */

import { type AcpSharedFile, ApiCodeError, acpDeleteShared, acpUploadShared } from "./api.js";
import { showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { projectRouteHash } from "./router.js";
import {
	ACCEPT_ATTR,
	ACCEPTED_EXT,
	extOf,
	formatBytes,
	isVideoRef,
	maxBytesFor,
	middleCut,
	typeLabel,
} from "./sharedRefs.js";
import { el } from "./ui.js";

/** Per message (the backend's MAX_ATTACHMENTS); per file: sharedRefs.maxBytesFor. */
export const MAX_FILES = 10;
const PARALLEL = 2;

/** A refused type says which one and what is accepted (the owner only saw «no funcionó», #147). */
export const typeError = (name: string): string => {
	const ext = extOf(name);
	return `No se puede adjuntar ${ext ? `.${ext}` : "este tipo"}. Se aceptan imágenes, video (mp4, webm, mov), PDF, Markdown, texto, JSON, CSV y ZIP.`;
};
const tooBig = (size: number, name: string) =>
	isVideoRef({ name, image: false })
		? `Pesa ${formatBytes(size)}; el máximo para video es ${formatBytes(maxBytesFor(name))}.`
		: `Pesa ${formatBytes(size)}; el máximo es ${formatBytes(maxBytesFor(name))}.`;

type Action = "retry" | "library";

export interface Attachment {
	key: number;
	file: File;
	state: "queued" | "uploading" | "done" | "error";
	/** 0–100 while uploading. */
	progress: number;
	record: AcpSharedFile | null;
	error: string;
	actions: Action[];
	/** An image's preview (object URL of the local file), revoked when the chip goes. */
	thumb: string | null;
	abort: (() => void) | null;
}

let keySeq = 0;
// One queue for the tab: 2 uploads at once, whatever topic they are for.
let running = 0;
const waiting: Array<() => void> = [];

function nextUpload(): void {
	while (running < PARALLEL && waiting.length) waiting.shift()?.();
}

/** «pegado-2026-12-02-1432.png»: a pasted image has no name. */
export function pastedName(type: string, now = new Date()): string {
	const p = (n: number) => String(n).padStart(2, "0");
	const ext =
		type === "image/jpeg" ? "jpg" : (type.split("/")[1] ?? "png").replace("svg+xml", "svg");
	return `pegado-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.${ext}`;
}

/** What an upload refused says, and what can be done (fixed words, never the server's). */
export function uploadError(
	err: unknown,
	size: number,
	name = "",
): { text: string; actions: Action[] } {
	const e = err as { status?: number; code?: string | null; body?: Record<string, unknown> };
	const status = err instanceof ApiCodeError ? err.status : (e.status ?? 0);
	const code = e.code ?? null;
	if (status === 415 || code === "unsupported-type") return { text: typeError(name), actions: [] };
	if (code === "quota-exceeded") {
		const gib = 1024 ** 3;
		const used = Number(e.body?.usedBytes ?? 0) / gib;
		const quota = Number(e.body?.quotaBytes ?? 0) / gib;
		const num = (n: number, d: number) =>
			n
				.toFixed(d)
				.replace(/\.?0+$/, "")
				.replace(".", ",");
		return {
			text: `El proyecto se quedó sin espacio (usa ${num(used, 2)} de ${num(quota, 2)} GB).`,
			actions: ["library"],
		};
	}
	if (status === 413) return { text: tooBig(size, name), actions: [] };
	if (status === 422 || code === "contains-secret")
		return {
			text: "Contiene el valor de un secreto del proyecto. Sacalo del archivo y volvé a adjuntarlo.",
			actions: [],
		};
	if (status === 429)
		return { text: "Demasiadas subidas seguidas; probá en un minuto.", actions: ["retry"] };
	return { text: "No se pudo subir.", actions: ["retry"] };
}

export class AttachTray {
	/** Above the field: the chips, and a live note for screen readers. */
	readonly strip = el("div", "acp-attach-strip");
	/** 📎, the first cell of the message box. */
	readonly clipBtn = el("button", "acp-clip-btn acp-cbtn");
	private readonly picker = el("input", "visually-hidden");
	private readonly live = el("div", "visually-hidden");
	private readonly drop = el("div", "acp-drop");
	private readonly lists = new Map<string, Attachment[]>();
	private key: string | null = null;
	private conversationId: string | null = null;
	private projectId: string | null = null;
	private dragDepth = 0;

	/** `changed`: the send button and the hint follow what the tray holds. */
	constructor(private readonly changed: () => void) {
		this.clipBtn.type = "button";
		this.clipBtn.setAttribute("aria-label", "Adjuntar archivos");
		this.clipBtn.title = "Adjuntar archivos";
		const face = el("span", "acp-cbtn-face");
		face.append(fileIcon("clip"));
		this.clipBtn.append(face);
		this.picker.type = "file";
		this.picker.multiple = true;
		// No `capture`: on a phone it forces the camera and hides the gallery.
		this.picker.accept = ACCEPT_ATTR;
		this.picker.tabIndex = -1;
		this.picker.setAttribute("aria-hidden", "true");
		this.clipBtn.addEventListener("click", () => this.picker.click());
		this.picker.addEventListener("change", () => {
			this.add([...(this.picker.files ?? [])]);
			this.picker.value = "";
		});
		this.live.setAttribute("role", "status");
		this.live.setAttribute("aria-live", "polite");
		this.strip.hidden = true;
		this.drop.hidden = true;
		this.drop.setAttribute("aria-hidden", "true");
		this.drop.append(
			el("span", "acp-drop-text", "Soltá para adjuntar · hasta 10 archivos (25 MB; video, 95 MB)"),
		);
	}

	/** The pieces that live outside the strip (the picker, the live note). */
	get hiddenParts(): HTMLElement[] {
		return [this.picker, this.live];
	}

	/**
	 * Drop target: `area` (the topic: thread and composer) gets the dashed
	 * layer while files are dragged over it. Only visual: from the keyboard
	 * the way is 📎.
	 */
	attachDropArea(area: HTMLElement): void {
		area.append(this.drop);
		const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
		area.addEventListener("dragenter", (e) => {
			if (!hasFiles(e) || this.key === null) return;
			e.preventDefault();
			this.dragDepth++;
			this.drop.hidden = false;
		});
		area.addEventListener("dragover", (e) => {
			if (!hasFiles(e) || this.key === null) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
		});
		area.addEventListener("dragleave", () => {
			if (this.dragDepth > 0 && --this.dragDepth === 0) this.drop.hidden = true;
		});
		area.addEventListener("drop", (e) => {
			if (!hasFiles(e) || this.key === null) return;
			e.preventDefault();
			this.hideDrop();
			this.add([...(e.dataTransfer?.files ?? [])]);
		});
		document.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && !this.drop.hidden) this.hideDrop();
		});
		document.addEventListener("dragend", () => this.hideDrop());
	}

	private hideDrop(): void {
		this.dragDepth = 0;
		this.drop.hidden = true;
	}

	/**
	 * A paste in the field: an image with no text is attached; with text the
	 * text is pasted and the image left out (what a copy from a page brings).
	 */
	onPaste(e: ClipboardEvent): void {
		const data = e.clipboardData;
		if (!data || this.key === null || [...data.types].includes("text/plain")) return;
		const images = [...data.items]
			.filter((i) => i.kind === "file" && i.type.startsWith("image/"))
			.map((i) => i.getAsFile())
			.filter((f): f is File => f !== null);
		if (images.length === 0) return;
		e.preventDefault();
		this.add(images.map((f) => new File([f], pastedName(f.type), { type: f.type })));
	}

	/** The chat on screen: its own chips (a topic's uploads go to its project). */
	show(key: string | null, conversationId: string | null, projectId: string | null): void {
		this.key = key;
		this.conversationId = conversationId;
		this.projectId = projectId;
		this.hideDrop();
		this.render();
	}

	/** Whether the composer may write at all (an archived or locked chat: no 📎). */
	setEnabled(on: boolean): void {
		this.clipBtn.disabled = !on;
	}

	private list(): Attachment[] {
		if (this.key === null) return [];
		let l = this.lists.get(this.key);
		if (!l) {
			l = [];
			this.lists.set(this.key, l);
		}
		return l;
	}

	/** Files chosen, dropped or pasted: checked, then uploaded at once. */
	add(files: File[]): void {
		if (this.key === null || files.length === 0) return;
		const list = this.list();
		const room = Math.max(0, MAX_FILES - list.length);
		if (files.length > room)
			showToast(
				`Hasta ${MAX_FILES} adjuntos por mensaje: se agregaron ${room} de ${files.length}.`,
			);
		for (const file of files.slice(0, room)) {
			const a: Attachment = {
				key: ++keySeq,
				file,
				state: "queued",
				progress: 0,
				record: null,
				error: "",
				actions: [],
				thumb: file.type.startsWith("image/") ? safeObjectUrl(file) : null,
				abort: null,
			};
			list.push(a);
			if (!ACCEPTED_EXT.has(extOf(file.name))) this.fail(a, typeError(file.name), []);
			else if (file.size > maxBytesFor(file.name)) this.fail(a, tooBig(file.size, file.name), []);
			else this.upload(a, this.key, this.conversationId);
		}
		this.render();
		this.changed();
	}

	private fail(a: Attachment, text: string, actions: Action[]): void {
		a.state = "error";
		a.error = text;
		a.actions = actions;
		a.abort = null;
	}

	private upload(a: Attachment, key: string, conversationId: string | null): void {
		a.state = "queued";
		a.progress = 0;
		a.error = "";
		a.actions = [];
		let cancelled = false;
		a.abort = () => {
			cancelled = true;
			const i = waiting.indexOf(start);
			if (i !== -1) waiting.splice(i, 1);
		};
		const start = () => {
			if (cancelled) return;
			running++;
			a.state = "uploading";
			this.paint(key, a);
			const up = acpUploadShared(a.file, conversationId, (p) => {
				a.progress = p;
				this.paint(key, a);
			});
			a.abort = () => {
				cancelled = true;
				up.abort();
			};
			up.done
				.then(
					(record) => {
						if (cancelled) {
							// Removed while its answer was on the way: it was stored, so it goes.
							void acpDeleteShared(record).catch(() => undefined);
							return;
						}
						a.state = "done";
						a.record = record;
						a.abort = null;
						this.live.textContent = `${a.file.name} listo`;
					},
					(err) => {
						if (cancelled) return;
						const why = uploadError(err, a.file.size, a.file.name);
						this.fail(a, why.text, why.actions);
					},
				)
				.finally(() => {
					running--;
					nextUpload();
					if (!cancelled) {
						this.paint(key, a, true);
						this.changed();
					}
				});
		};
		waiting.push(start);
		nextUpload();
	}

	remove(a: Attachment, key = this.key): void {
		if (key === null) return;
		const list = this.lists.get(key) ?? [];
		const i = list.indexOf(a);
		if (i === -1) return;
		list.splice(i, 1);
		a.abort?.();
		// Never sent: nobody else can be using it.
		if (a.state === "done" && a.record) void acpDeleteShared(a.record).catch(() => undefined);
		if (a.thumb) URL.revokeObjectURL(a.thumb);
		this.render();
		this.changed();
	}

	/** What the send waits for, in words; null when it can go. */
	blocking(): string | null {
		const list = this.list();
		const busy = list.filter((a) => a.state === "queued" || a.state === "uploading").length;
		if (busy) return `Subiendo ${busy} ${busy === 1 ? "adjunto" : "adjuntos"}…`;
		if (list.some((a) => a.state === "error")) return "Quitá o reintentá los adjuntos con error.";
		return null;
	}

	/** Uploaded files ready to go with the message. */
	has(): boolean {
		return this.list().some((a) => a.state === "done");
	}

	/** The send takes them: out of the composer with the text. */
	take(): Attachment[] {
		if (this.key === null) return [];
		const list = this.list().filter((a) => a.state === "done");
		this.lists.set(this.key, []);
		this.render();
		return list;
	}

	/** A send that did not go: they come back to ITS chat, `gone` marked unavailable. */
	giveBack(key: string, list: Attachment[], gone: ReadonlySet<number> = new Set()): void {
		const now = this.lists.get(key) ?? [];
		for (const a of list)
			if (a.record && gone.has(a.record.id)) this.fail(a, "Ya no está disponible", []);
		this.lists.set(key, [...list, ...now]);
		if (key === this.key) this.render();
		this.changed();
	}

	/** After a send: their previews are no longer needed. */
	release(list: Attachment[]): void {
		for (const a of list) if (a.thumb) URL.revokeObjectURL(a.thumb);
	}

	/** Logout: nothing of the account stays (an upload on its way is cut). */
	reset(): void {
		for (const list of this.lists.values())
			for (const a of list) {
				a.abort?.();
				if (a.thumb) URL.revokeObjectURL(a.thumb);
			}
		this.lists.clear();
		this.render();
	}

	// ── Drawing ──

	private chips = new Map<number, HTMLElement>();

	private render(): void {
		const list = this.list();
		const keep = new Set(list.map((a) => a.key));
		for (const k of [...this.chips.keys()]) if (!keep.has(k)) this.chips.delete(k);
		const nodes = list.map((a) => this.chips.get(a.key) ?? this.build(a));
		this.strip.replaceChildren(...nodes);
		this.strip.hidden = nodes.length === 0;
	}

	/** One chip again (its state changed); `full` rebuilds it. */
	private paint(key: string, a: Attachment, full = false): void {
		if (key !== this.key) return;
		const old = this.chips.get(a.key);
		if (!old) return;
		if (!full && a.state === "uploading") {
			const bar = old.querySelector<HTMLElement>(".acp-att-bar");
			const pct = old.querySelector<HTMLElement>(".acp-att-pct");
			if (bar && pct) {
				bar.setAttribute("aria-valuenow", String(a.progress));
				(bar.firstElementChild as HTMLElement).style.width = `${a.progress}%`;
				pct.textContent = `${a.progress} %`;
				return;
			}
		}
		const focused = old.contains(document.activeElement);
		const fresh = this.build(a);
		old.replaceWith(fresh);
		if (focused) fresh.querySelector<HTMLElement>(".acp-att-x")?.focus();
	}

	private build(a: Attachment): HTMLElement {
		const chip = el("div", `acp-att is-${a.state}`);
		chip.dataset.key = String(a.key);
		const name = a.file.name;
		if (a.state === "error") {
			const warn = el("span", "acp-att-icon");
			warn.setAttribute("aria-hidden", "true");
			warn.append(fileIcon("warn"));
			chip.append(warn);
		} else if (a.thumb) {
			const img = el("img", "acp-att-thumb");
			img.alt = "";
			img.src = a.thumb;
			chip.append(img);
		} else {
			const t = el("span", "acp-att-type", typeLabel(name));
			t.setAttribute("aria-hidden", "true");
			chip.append(t);
		}
		const main = el("span", "acp-att-main");
		const label = el("span", "acp-att-name", middleCut(name));
		label.title = name;
		main.append(label);
		if (a.state === "error") {
			main.append(el("span", "acp-att-err", a.error));
			for (const act of a.actions) {
				const b = el(
					"button",
					"acp-link acp-att-act",
					act === "retry" ? "Reintentar" : "Biblioteca ›",
				);
				b.type = "button";
				b.addEventListener("click", () => {
					if (act === "retry" && this.key !== null) {
						this.upload(a, this.key, this.conversationId);
						this.paint(this.key, a, true);
						this.changed();
					} else if (this.projectId)
						window.location.hash = projectRouteHash({ projectId: this.projectId, page: "shared" });
				});
				main.append(b);
			}
		} else if (a.state === "uploading" || a.state === "queued") {
			const bar = el("span", "acp-att-bar");
			bar.setAttribute("role", "progressbar");
			bar.setAttribute("aria-label", `Subiendo ${name}`);
			bar.setAttribute("aria-valuemin", "0");
			bar.setAttribute("aria-valuemax", "100");
			bar.setAttribute("aria-valuenow", String(a.progress));
			const fill = el("span", "acp-att-fill");
			fill.style.width = `${a.progress}%`;
			bar.append(fill);
			main.append(bar, el("span", "acp-att-pct", `${a.progress} %`));
		} else {
			main.append(el("span", "acp-att-size", formatBytes(a.file.size)));
			const ok = el("span", "acp-att-ok", "✓");
			ok.setAttribute("aria-label", "subido");
			main.append(ok);
		}
		chip.append(main);
		const x = el("button", "acp-att-x", "×");
		x.type = "button";
		x.setAttribute("aria-label", `Quitar ${name}`);
		x.addEventListener("click", () => {
			const next = chip.nextElementSibling ?? chip.previousElementSibling;
			this.remove(a);
			(next?.querySelector<HTMLElement>(".acp-att-x") ?? this.clipBtn).focus();
		});
		chip.append(x);
		this.chips.set(a.key, chip);
		return chip;
	}
}

function safeObjectUrl(f: File): string | null {
	try {
		return URL.createObjectURL(f);
	} catch {
		return null;
	}
}
