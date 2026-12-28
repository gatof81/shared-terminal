/**
 * filesUpload.ts — uploading files into the open folder (#895 R-D, fase 1):
 * from «Subir archivos aquí…» (the header's «+» and a folder's ⋯) or by
 * dropping files on the tree or the preview. Each file goes into the
 * container through the backend's write script (`fs/upload`), never over
 * an existing name; one request per file, one at a time, so each row has
 * its own progress and outcome.
 *
 * Names that already exist are asked once per batch: replace them (the
 * default), keep both («logo (1).png») or leave them out. Replacing is a
 * second upload (#147): the first one is refused as `exists` with the
 * sha256 of the file there, and the same bytes go again with that hash as
 * their base — written only if the file still is that content, else the
 * row says it changed. Nothing is ever overwritten blind.
 */

import { uploadToWorkspace } from "./api.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { workingIn } from "./filesAgents.js";
import * as edit from "./filesEdit.js";
import { formatBytes } from "./format.js";
import { ApiError } from "./http.js";
import { button, el } from "./ui.js";

/** The backend's caps for one upload request (routes/files.ts, multer). */
export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
/** Rows of a finished batch with no error close by themselves after this. */
const AUTO_CLOSE_MS = 6000;

export interface UploadHost {
	sessionId(): string | null;
	work(): string | null;
	/** The names in `dir` as last listed (null: not listed). */
	names(dir: string): Set<string> | null;
	reloadDir(dir: string): Promise<void>;
	/** Mark freshly uploaded entries in the tree for a moment. */
	highlight(paths: string[]): void;
}

type RowState =
	| { kind: "waiting" }
	| { kind: "uploading"; percent: number }
	| { kind: "done"; path: string }
	| { kind: "error"; text: string; retry: boolean };

/** What to do with names already in the folder (asked once per batch). */
type ClashMode = "replace" | "both" | "skip";

interface Row {
	file: File;
	name: string;
	/** «Reemplazar» chosen for a name that existed when the batch began. */
	replace: boolean;
	state: RowState;
}

interface Batch {
	sessionId: string;
	work: string | null;
	dir: string;
	rows: Row[];
	running: boolean;
	open: boolean;
}

let host: UploadHost;
let batch: Batch | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
const panel = document.getElementById("files-uploads");

export function initFilesUpload(h: UploadHost): void {
	host = h;
}

const dirLabel = (dir: string) => (dir === "" ? "la raíz" : `${dir}/`);

/** «logo.png» → «logo (1).png», the first one not in `taken`. */
export function keepBothName(name: string, taken: Set<string>): string {
	const dot = name.lastIndexOf(".");
	const base = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	for (let i = 1; ; i++) {
		const next = `${base} (${i})${ext}`;
		if (!taken.has(next)) return next;
	}
}

// ── Choosing files ──────────────────────────────────────────────────────────

/** «Subir archivos aquí…»: the system's picker (on a phone it offers Camera, Photos, Files). */
export function pick(dir: string): void {
	if (!edit.whenRunning(() => pick(dir))) return;
	const input = el("input");
	input.type = "file";
	input.multiple = true;
	input.hidden = true;
	input.addEventListener("change", () => {
		const files = [...(input.files ?? [])];
		input.remove();
		if (files.length > 0) void upload(dir, files);
	});
	// Some browsers never fire `change` for a cancelled picker: the input
	// is detached on the next focus instead of piling up.
	window.addEventListener("focus", () => setTimeout(() => input.remove(), 1000), { once: true });
	document.body.appendChild(input);
	input.click();
}

/** Upload `files` into `dir`: ask about existing names once, then one by one. */
export async function upload(dir: string, files: File[], folders = 0): Promise<void> {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null || files.length + folders === 0) return;
	if (!edit.whenRunning(() => void upload(dir, files, folders))) return;
	if (batch?.running) {
		showToast("Esperá a que termine la subida en curso.");
		return;
	}
	if (host.names(dir) === null) await host.reloadDir(dir);
	if (sid !== host.sessionId() || work !== host.work()) return;
	const existing = host.names(dir) ?? new Set<string>();
	const clashes = files.filter((f) => existing.has(f.name));
	let mode: ClashMode = "replace";
	if (clashes.length > 0) {
		const shown = clashes.slice(0, 5).map((f) => f.name);
		const more = clashes.length > 5 ? ` y ${clashes.length - 5} más` : "";
		const choice = {
			legend: "¿Qué hacemos con esos?",
			options: [
				{ value: "replace", label: "Reemplazar" },
				{ value: "both", label: `Conservar los dos (${keepBothName(clashes[0]!.name, existing)})` },
				{ value: "skip", label: "Omitirlos" },
			],
			value: "replace",
		};
		const w = workingIn(sid, work);
		const where = work === null ? "el workspace principal" : "este trabajo";
		const ok = await confirmDialog({
			title:
				clashes.length === 1
					? `${clashes[0]!.name} ya existe en ${dirLabel(dir)}`
					: `${clashes.length} archivos ya existen en ${dirLabel(dir)}`,
			message: `${shown.join(" · ")}${more}${w ? `\n\n● @${w.agent} está trabajando en ${where} ahora.` : ""}`,
			choice,
			confirmLabel: w ? "Reemplazar igual" : "Continuar",
			cancelLabel: "Cancelar",
		});
		if (!ok || sid !== host.sessionId() || work !== host.work()) return;
		mode = choice.value as ClashMode;
	}
	const taken = new Set(existing);
	const rows: Row[] = [];
	for (const f of files) {
		let name = f.name;
		const clash = existing.has(name);
		if (clash) {
			if (mode === "skip") continue;
			if (mode === "both") name = keepBothName(name, taken);
		}
		taken.add(name);
		rows.push({
			file: f,
			name,
			replace: clash && mode === "replace",
			state:
				f.size > UPLOAD_MAX_BYTES
					? {
							kind: "error",
							text: `Pesa ${formatBytes(f.size)}; el máximo para subir es ${formatBytes(UPLOAD_MAX_BYTES)}.`,
							retry: false,
						}
					: { kind: "waiting" },
		});
	}
	for (let i = 0; i < folders; i++) {
		rows.push({
			file: new File([], ""),
			name: "(carpeta)",
			replace: false,
			state: { kind: "error", text: "Arrastrá archivos, no carpetas.", retry: false },
		});
	}
	if (rows.length === 0) return;
	batch = { sessionId: sid, work, dir, rows, running: false, open: true };
	await run(batch);
}

async function run(b: Batch): Promise<void> {
	if (closeTimer !== null) clearTimeout(closeTimer);
	b.running = true;
	render();
	const landed: string[] = [];
	for (const row of b.rows) {
		if (row.state.kind !== "waiting") continue;
		if (batch !== b) return;
		row.state = { kind: "uploading", percent: 0 };
		render();
		try {
			const progress = (p: number) => {
				if (row.state.kind === "uploading") {
					row.state.percent = p;
					render();
				}
			};
			let r = await uploadToWorkspace(b.sessionId, b.dir, row.file, row.name, b.work, progress);
			const taken = r.skipped[0];
			if (row.replace && taken?.reason === "exists" && taken.sha256 !== undefined) {
				// The file there now is the base: replaced only if it still is that.
				row.state = { kind: "uploading", percent: 0 };
				render();
				r = await uploadToWorkspace(
					b.sessionId,
					b.dir,
					row.file,
					row.name,
					b.work,
					progress,
					taken.sha256,
				);
			}
			const path = r.done[0];
			if (path !== undefined) {
				row.state = { kind: "done", path };
				landed.push(path);
			} else {
				const reason = r.skipped[0]?.reason ?? "";
				row.state = {
					kind: "error",
					text: reasonText(reason, row.replace),
					// A file that changed or went meanwhile: the retry starts over.
					retry: row.replace && (reason === "stale" || reason === "not-found"),
				};
			}
		} catch (err) {
			const e = err instanceof ApiError ? err : new ApiError(0, null, String(err));
			if (e.code === "session-not-running") {
				// The session stopped mid-batch: the rest waits for «Poner en marcha».
				row.state = { kind: "waiting" };
				b.running = false;
				render();
				edit.whenRunning(() => {
					if (batch === b) void run(b);
				});
				return;
			}
			row.state = {
				kind: "error",
				text:
					e.status === 413
						? `Pesa más que el máximo para subir (${formatBytes(UPLOAD_MAX_BYTES)}).`
						: e.status === 403 || e.code === "restricted"
							? reasonText("restricted")
							: "No se pudo subir.",
				retry: e.status === 0 || e.status >= 500 || e.status === 429,
			};
		}
		render();
	}
	b.running = false;
	render();
	if (host.sessionId() === b.sessionId && host.work() === b.work) {
		await host.reloadDir(b.dir);
		host.highlight(landed);
	}
	if (b.rows.every((r) => r.state.kind === "done") && batch === b) {
		b.open = false;
		render();
		closeTimer = setTimeout(() => {
			if (batch === b && !b.running) {
				batch = null;
				render();
			}
		}, AUTO_CLOSE_MS);
	}
}

function reasonText(reason: string, replace = false): string {
	switch (reason) {
		case "stale":
			return "Cambió mientras subías; volvé a intentar.";
		case "restricted":
		case "outside-workspace":
			return "Ese nombre o esa carpeta están protegidos: no se escriben desde la interfaz.";
		case "exists":
			// No hash came with it: a folder, a link or a file past 25 MB.
			return replace
				? "No se puede reemplazar: es una carpeta, un enlace o pesa más de 25 MB."
				: "Ya existe un archivo con ese nombre; volvé a intentar.";
		case "invalid-name":
			return "Ese nombre no sirve para un archivo.";
		case "not-found":
			return replace ? "El archivo ya no está; volvé a intentar." : "La carpeta ya no existe.";
		default:
			return "No se pudo subir.";
	}
}

// ── The panel at Files' foot ────────────────────────────────────────────────

let note: string | null = null;

/** A one-line hint in the panel's place (dragging: «Soltá para subir a …»). */
export function showNote(text: string | null): void {
	note = text;
	render();
}

/** Session or work switch: the panel of another context goes. */
export function resetUploads(): void {
	if (batch && !batch.running) batch = null;
	note = null;
	render();
}

function render(): void {
	if (!panel) return;
	const b =
		batch !== null && batch.sessionId === host.sessionId() && batch.work === host.work()
			? batch
			: null;
	panel.hidden = b === null && note === null;
	if (panel.hidden) {
		panel.replaceChildren();
		return;
	}
	if (b === null) {
		panel.replaceChildren(el("p", "files-uploads-head", note ?? ""));
		return;
	}
	const done = b.rows.filter((r) => r.state.kind === "done").length;
	const errors = b.rows.filter((r) => r.state.kind === "error").length;
	const at = b.rows.findIndex((r) => r.state.kind === "uploading");
	const head = el("div", "files-uploads-head");
	const title = b.running
		? `Subiendo ${at + 1} de ${b.rows.length} a ${dirLabel(b.dir)}`
		: `${done} ${done === 1 ? "subido" : "subidos"} a ${dirLabel(b.dir)}${errors ? ` · ${errors} con error` : ""}`;
	const toggle = button(title, "files-uploads-toggle", () => {
		b.open = !b.open;
		render();
	});
	toggle.setAttribute("aria-expanded", String(b.open));
	head.appendChild(toggle);
	if (!b.running) {
		head.appendChild(
			button(
				"×",
				"btn sm btn-icon",
				() => {
					batch = null;
					render();
				},
				"Cerrar el panel de subidas",
			),
		);
	}
	const nodes: HTMLElement[] = [head];
	if (b.open) {
		const list = el("ul", "files-uploads-list");
		for (const row of b.rows) {
			const li = el("li", `files-upload-row is-${row.state.kind}`);
			li.appendChild(el("span", "files-upload-name", row.name));
			const st = row.state;
			const status = el(
				"span",
				"files-upload-state",
				st.kind === "waiting"
					? "en espera"
					: st.kind === "uploading"
						? `${st.percent} %`
						: st.kind === "done"
							? "subido"
							: st.text,
			);
			li.appendChild(status);
			if (st.kind === "error" && st.retry && !b.running) {
				li.appendChild(
					button("Reintentar", "files-link-btn", () => {
						row.state = { kind: "waiting" };
						void run(b);
					}),
				);
			}
			list.appendChild(li);
		}
		nodes.push(list);
	}
	panel.replaceChildren(...nodes);
	panel.setAttribute("aria-busy", String(b.running));
}
