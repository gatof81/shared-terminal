/**
 * filesActions.ts — Files' tree actions (#895 R-D, fase 1): new file and
 * folder, rename, delete and copying a path, from the header's «+», each
 * row's ⋯ and the keyboard (F2, Supr, Shift+F10 / the Menu key). The
 * writes run inside the session's container (backend workspaceWrite.ts):
 * a stopped session shows filesEdit's «Poner en marcha» strip and the
 * action continues once it runs.
 *
 * Every outcome is the server's: nothing changes in the tree until the
 * answer came back, and the affected folder is read again after it.
 */

import {
	createWorkspaceEntry,
	deleteWorkspaceEntry,
	planWorkspaceArchive,
	renameWorkspaceEntry,
	type WorkspaceEntry,
	WorkspaceFsError,
	workspaceArchiveUrl,
} from "./api.js";
import { linkLabel } from "./appLinks.js";
import { copyText } from "./clipboard.js";
import { type MenuItem, openActionMenu } from "./components/actionMenu.js";
import { alertDialog, confirmDialog, promptDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { workingIn } from "./filesAgents.js";
import * as edit from "./filesEdit.js";
import { fileMark } from "./filesGit.js";
import { type MoveItem, movedText, openMovePicker } from "./filesMove.js";
import { pick } from "./filesUpload.js";
import { formatBytes } from "./format.js";
import { showGitChange } from "./gitView.js";
import { projectRouteHash, readProjectRoute, routeHash } from "./router.js";
import { baseName, joinPath, parentPath } from "./workspacePaths.js";

/** The container's workspace; a work's worktree is under it (toolsContext.ts). */
const CONTAINER_WORKSPACE = "/home/developer/workspace";

const PROTECTED = "Ruta protegida: no se modifica desde la interfaz";

export interface ActionsHost {
	sessionId(): string | null;
	work(): string | null;
	/** The selected entry (null = nothing, or the root). */
	selected(): { path: string; entry: WorkspaceEntry | null } | null;
	reloadDir(path: string): Promise<void>;
	/** Expand the tree to `path` and select it (opening a file); `replace`: the address is replaced, not pushed. */
	reveal(path: string, replace?: boolean): Promise<void>;
	/** Download one file (the preview's «Descargar»). */
	download(path: string): void;
	/** «Seleccionar»: the tree's selection mode (filesSelect.ts). */
	startSelecting(): void;
	/** The selection is gone (deleted): show its parent folder. */
	deselect(path: string): void;
	/** A folder of the tree is shown expanded. */
	expand(path: string): void;
}

let host: ActionsHost;

export function initFilesActions(h: ActionsHost): void {
	host = h;
}

/** The folder «Nuevo» creates in: the selected folder, the open file's, or the root. */
export function currentDir(): string {
	const sel = host.selected();
	if (!sel || sel.path === "") return "";
	if (sel.entry?.type === "dir" && !sel.entry.restricted) return sel.path;
	return parentPath(sel.path);
}

const dirLabel = (dir: string) => (dir === "" ? "la raíz" : `${dir}/`);

/** «● @x está trabajando en … ahora.» when an agent runs in this context, else null. */
function workingLine(): { agent: string; line: string } | null {
	const w = workingIn(host.sessionId(), host.work());
	if (!w) return null;
	const where = host.work() === null ? "el workspace principal" : "este trabajo";
	return { agent: w.agent, line: `● @${w.agent} está trabajando en ${where} ahora.` };
}

/** A name typed in a dialog: one path component, nothing the backend would refuse anyway. */
export function nameProblem(name: string): string | null {
	if (name === "") return "Escribí un nombre";
	if (name.includes("/")) return "Un nombre, sin /";
	if (name === "." || name === ".." || name.includes("\0")) return "Nombre no válido";
	return null;
}

/** What a refused write says, in the person's words (never the raw code). */
function refusal(e: unknown, name: string, dir: string): string {
	if (!(e instanceof WorkspaceFsError)) return "No se pudo. Volvé a intentar.";
	switch (e.code) {
		case "exists":
			return `Ya existe ${name} en ${dirLabel(dir)}`;
		case "restricted":
		case "outside-workspace":
			return "Ese nombre o esa carpeta están protegidos: no se escriben desde la interfaz.";
		case "not-found":
			return "Ya no existe (¿lo movió o borró un agente?). Actualizá el árbol.";
		case "protected":
			return "Contiene .git o .st: se borra desde el Terminal.";
		case "symlink":
			return "Hay un enlace simbólico en el camino: no se sigue.";
		case "work-not-active":
			return "Este trabajo ya no está activo.";
		case "session-not-running":
			return "La sesión se detuvo. Ponela en marcha y volvé a intentar.";
		case "outcome-unknown":
			return "No se sabe si se hizo: ya se volvió a leer la carpeta.";
		default:
			return e.status === 0
				? "No hubo respuesta del servidor. Volvé a intentar."
				: "No se pudo. Volvé a intentar.";
	}
}

// ── New file / folder ───────────────────────────────────────────────────────

export function openNewMenu(opener: HTMLElement): void {
	const dir = currentDir();
	openActionMenu({
		title: `Nuevo en ${dirLabel(dir)}`,
		caption: `Nuevo en ${dirLabel(dir)}`,
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: [
			{ id: "file", label: "Nuevo archivo" },
			{ id: "dir", label: "Nueva carpeta" },
			{ id: "upload", label: "Subir archivos aquí…" },
		],
		onPick: (id) => {
			if (id === "upload") pick(dir);
			else create(dir, id === "dir" ? "dir" : "file");
		},
	});
}

export function create(dir: string, type: "file" | "dir"): void {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null) return;
	if (!edit.whenRunning(() => create(dir, type))) return;
	let created: string | null = null;
	void promptDialog({
		title: `${type === "file" ? "Nuevo archivo" : "Nueva carpeta"} en ${dirLabel(dir)}`,
		label: "Nombre",
		confirmLabel: "Crear",
		cancelLabel: "Cancelar",
		validate: nameProblem,
		onConfirm: async (name) => {
			const path = joinPath(dir, name);
			try {
				created = (await createWorkspaceEntry(sid, path, type, work)).path;
				return null;
			} catch (e) {
				if (e instanceof WorkspaceFsError && e.code === "outcome-unknown") void host.reloadDir(dir);
				return refusal(e, name, dir);
			}
		},
	}).then(async () => {
		if (created === null || sid !== host.sessionId() || work !== host.work()) return;
		const path = created;
		showToast(type === "file" ? "Archivo creado" : "Carpeta creada");
		await host.reloadDir(dir);
		if (sid !== host.sessionId()) return;
		if (type === "dir") {
			host.expand(path);
			await host.reveal(path);
		} else {
			// A new file opens straight in the editor (empty).
			await host.reveal(path);
			if (host.selected()?.path === path) void edit.beginEdit(path);
		}
	});
}

// ── Rename ──────────────────────────────────────────────────────────────────

export function rename(path: string, entry: WorkspaceEntry): void {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null || entry.restricted) return;
	if (edit.hasUnsavedUnder(path)) {
		showToast("Guardá o descartá los cambios antes de renombrar.", true);
		return;
	}
	if (!edit.whenRunning(() => rename(path, entry))) return;
	const dir = parentPath(path);
	let renamed: string | null = null;
	// No second dialog when an agent works here: this one says it.
	const busy = workingLine();
	void promptDialog({
		title: `Renombrar ${entry.name}`,
		...(busy ? { message: busy.line } : {}),
		label: "Nombre",
		initialValue: entry.name,
		selectBase: entry.type !== "dir",
		confirmLabel: busy ? "Renombrar igual" : "Renombrar",
		cancelLabel: "Cancelar",
		validate: (name) => nameProblem(name) ?? (name === entry.name ? "Es el mismo nombre" : null),
		onConfirm: async (name) => {
			const to = joinPath(dir, name);
			try {
				await renameWorkspaceEntry(sid, path, to, work);
				renamed = to;
				return null;
			} catch (e) {
				if (e instanceof WorkspaceFsError && e.code === "outcome-unknown") void host.reloadDir(dir);
				return refusal(e, name, dir);
			}
		},
	}).then(async () => {
		if (renamed === null || sid !== host.sessionId() || work !== host.work()) return;
		const to = renamed;
		showToast(`Renombrado a ${baseName(to)}`);
		// A clean draft of the old path has nothing to keep (unsaved ones refused above).
		edit.leave(path);
		const sel = host.selected()?.path ?? null;
		await host.reloadDir(dir);
		if (sel !== null && (sel === path || sel.startsWith(`${path}/`))) {
			// The person did not navigate: the address follows the file (replaceState).
			await host.reveal(to + sel.slice(path.length), true);
		}
	});
}

// ── Delete ──────────────────────────────────────────────────────────────────

export function remove(path: string, entry: WorkspaceEntry): void {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null || entry.restricted) return;
	if (!edit.whenRunning(() => remove(path, entry))) return;
	const isDir = entry.type === "dir";
	const message = isDir
		? `Se borran la carpeta ${path}/ y todo lo que contiene. No se puede deshacer desde la app; lo que está en git se recupera con git desde el Terminal.`
		: `Se borra del workspace de la sesión. No se puede deshacer desde la app; si el archivo está en git, se recupera con git desde el Terminal.`;
	const busy = workingLine();
	void confirmDialog({
		title: `Eliminar ${path}${isDir ? "/" : ""}`,
		message: busy ? `${busy.line}\n\n${message}` : message,
		confirmLabel: busy ? "Eliminar igual" : "Eliminar",
		cancelLabel: "Cancelar",
		danger: true,
		// Irreversible on a whole tree: typing its name (DEC-2).
		...(isDir
			? { requireText: { expected: entry.name, label: `Escribí ${entry.name} para confirmar` } }
			: {}),
	}).then(async (ok) => {
		if (!ok || sid !== host.sessionId() || work !== host.work()) return;
		const dir = parentPath(path);
		try {
			await deleteWorkspaceEntry(sid, path, isDir, work);
		} catch (e) {
			if (e instanceof WorkspaceFsError && e.code === "session-not-running") {
				edit.whenRunning(() => remove(path, entry));
				return;
			}
			showToast(refusal(e, entry.name, dir), true);
			if (e instanceof WorkspaceFsError && (e.code === "not-found" || e.code === "outcome-unknown"))
				void host.reloadDir(dir);
			return;
		}
		showToast(`Se eliminó ${path}${isDir ? "/" : ""}`);
		edit.leave(path);
		const sel = host.selected()?.path ?? null;
		if (sel !== null && (sel === path || sel.startsWith(`${path}/`))) host.deselect(dir);
		await host.reloadDir(dir);
	});
}

// ── Copy a path ─────────────────────────────────────────────────────────────

/** The container's absolute path of `rel` in the current root. */
export function containerPath(rel: string): string {
	const work = host.work();
	const root = work === null ? CONTAINER_WORKSPACE : `${CONTAINER_WORKSPACE}/.st/ctx/${work}`;
	return rel === "" ? root : `${root}/${rel}`;
}

async function copyPath(text: string, origin: HTMLElement | null): Promise<void> {
	const ok = await copyText(text, origin);
	if (ok) showToast(`Ruta copiada: ${text}`);
	else showToast(`No se pudo copiar. Ruta: ${text}`, true);
}

// ── Move ────────────────────────────────────────────────────────────────────

/** «Mover a…»: the folder picker over this context; then both folders are read again. */
export async function move(items: MoveItem[], opener: HTMLElement | null): Promise<void> {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null || items.length === 0) return;
	if (!edit.whenRunning(() => void move(items, opener))) return;
	const o = await openMovePicker(items, { sessionId: sid, work }, opener);
	if (!o || sid !== host.sessionId() || work !== host.work()) return;
	const sel = host.selected()?.path ?? null;
	for (const m of o.moved) edit.leave(m.from);
	const dirs = new Set([o.dest, ...items.map((i) => parentPath(i.path))]);
	await Promise.all([...dirs].map((d) => host.reloadDir(d)));
	if (o.unknown || o.moved.length === 0) return;
	showToast(movedText(o));
	host.expand(o.dest);
	// The open file (or a file inside a moved folder) follows: the person
	// did not navigate, so the address is replaced, not pushed.
	const followed = o.moved.find(
		(m) => sel !== null && (sel === m.from || sel.startsWith(`${m.from}/`)),
	);
	if (followed && sel !== null)
		await host.reveal(followed.to + sel.slice(followed.from.length), true);
	else await host.reveal(o.moved[0]!.to, true);
}

// ── Download a folder (tar.gz) ──────────────────────────────────────────────

/**
 * Ask the backend what the archive would carry first (`check=1`): the
 * download streams, and a cut stream only tells the browser «failed», so
 * the cap is known before. Then the browser downloads it itself.
 */
export function downloadFolder(path: string): Promise<void> {
	const work = host.work();
	const label = path === "" ? (work === null ? "el workspace" : `el trabajo ${work}`) : `${path}/`;
	return downloadPaths([path], path === "" ? "Descargar todo" : `Descargar ${label}`, label);
}

/** Download `paths` as one archive (a folder, or a selection): the plan, then the browser. */
export async function downloadPaths(paths: string[], title: string, label: string): Promise<void> {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null) return;
	showToast("Contando lo que se descarga…");
	let plan: Awaited<ReturnType<typeof planWorkspaceArchive>>;
	try {
		plan = await planWorkspaceArchive(sid, paths, work);
	} catch (e) {
		showToast(
			e instanceof WorkspaceFsError && e.status === 404
				? `${label} ya no existe. Actualizá el árbol.`
				: "No se pudo preparar la descarga. Volvé a intentar.",
			true,
		);
		return;
	}
	if (sid !== host.sessionId() || work !== host.work()) return;
	if (plan.tooLarge || plan.truncated) {
		await alertDialog({
			title,
			message: plan.tooLarge
				? `${label} pesa más de ${formatBytes(plan.limit)}, el tope para descargar desde acá. Descargá una subcarpeta o usá el Terminal.`
				: `${label} tiene demasiados archivos (o tardó demasiado en recorrerse) para descargarla desde acá. Descargá una subcarpeta o usá el Terminal.`,
			okLabel: "Cerrar",
		});
		return;
	}
	const count = `${plan.files.toLocaleString("es-AR")} ${plan.files === 1 ? "archivo" : "archivos"}`;
	const left =
		plan.excluded > 0
			? `\n\nSe ${plan.excluded === 1 ? "deja afuera 1 ruta protegida" : `dejan afuera ${plan.excluded} rutas protegidas`}.`
			: "";
	const ok = await confirmDialog({
		title,
		message: `${count} · ${formatBytes(plan.bytes)} (aprox.), como ${plan.name}${left}`,
		confirmLabel: "Descargar",
		cancelLabel: "Cancelar",
	});
	if (!ok || sid !== host.sessionId() || work !== host.work()) return;
	// A link the browser downloads itself, with its own progress (never
	// hundreds of MB in the tab) — in ANOTHER tab: when the answer is not the
	// archive (429 of the one-download slot, the 413 of a race, a 404/401/500)
	// it shows there, never in place of the app, and no `beforeunload` asks
	// about drafts. A hidden iframe can't: the CSP doesn't frame the API.
	const a = document.createElement("a");
	a.href = workspaceArchiveUrl(sid, paths, work);
	a.target = "_blank";
	a.rel = "noopener";
	a.hidden = true;
	document.body.appendChild(a);
	a.click();
	a.remove();
	showToast(`Descarga iniciada: ${plan.name}`);
}

/** The ⋯ of Files' header: the whole root. */
/** `refresh`: ↻ when the bar has no room for it (#387). */
export function openHeaderMenu(opener: HTMLElement, refresh: (() => void) | null): void {
	openActionMenu({
		title: "Files",
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: [
			...(refresh ? [{ id: "refresh", label: "Actualizar" }] : []),
			{ id: "select", label: "Seleccionar" },
			{ id: "download-all", label: "Descargar todo", sepBefore: true },
			{ id: "copy-root", label: "Copiar ruta de la raíz" },
		],
		onPick: (id) => {
			if (id === "refresh") refresh?.();
			else if (id === "select") host.startSelecting();
			else if (id === "download-all") void downloadFolder("");
			else void copyPath(containerPath(""), opener);
		},
	});
}

// ── Mention in the chat ─────────────────────────────────────────────────────

/**
 * What «Mencionar en el chat» does here: in Herramientas opened from a topic,
 * back to it with the link in its draft; anywhere else there is no chat to
 * go back to, so the link is only copied («Copiar enlace para el chat»).
 */
function mentionTarget(): { conversationId: string | null; href: (path: string) => string } | null {
	const r = readProjectRoute();
	if (r?.page === "tools" && r.tools) {
		const tools = r.tools;
		return {
			conversationId: r.conversationId ?? null,
			href: (path) =>
				projectRouteHash({
					projectId: r.projectId,
					page: "tools",
					tools: { ...tools, tool: "files", detail: path },
				}),
		};
	}
	const sid = host.sessionId();
	if (sid === null) return null;
	return {
		conversationId: null,
		href: (path) => routeHash({ sessionId: sid, view: "files", detail: path }),
	};
}

function mention(path: string, opener: HTMLElement): void {
	const t = mentionTarget();
	if (!t) return;
	const text = `[${linkLabel(path)}](${t.href(path)})`;
	if (t.conversationId === null) {
		void copyText(text, opener).then((ok) =>
			showToast(
				ok ? "Enlace copiado: pegalo en el chat" : `No se pudo copiar. Enlace: ${text}`,
				!ok,
			),
		);
		return;
	}
	window.dispatchEvent(
		new CustomEvent("st:mention", { detail: { conversationId: t.conversationId, text } }),
	);
	window.dispatchEvent(new CustomEvent("st:tools-back"));
}

// ── A row's ⋯ ───────────────────────────────────────────────────────────────

/**
 * `anchor` is the row's ⋯ (where the menu shows); `opener` gets the focus
 * back — the row itself when the keyboard opened it (the ⋯ is out of the
 * Tab order).
 */
export function openRowMenu(
	path: string,
	entry: WorkspaceEntry,
	anchor: HTMLElement,
	opener: HTMLElement = anchor,
): void {
	const isDir = entry.type === "dir";
	const locked = entry.restricted;
	const unsaved = edit.hasUnsavedUnder(path);
	const items: MenuItem[] = [];
	// A changed file: «Ver cambios ›» first (the Git view on it, design §3).
	const mark = entry.type === "file" ? fileMark(path) : null;
	if (mark) items.push({ id: "git", label: "Ver cambios ›", hint: mark.word });
	if (isDir && !locked) {
		items.push(
			{ id: "new-file", label: "Nuevo archivo aquí" },
			{ id: "new-dir", label: "Nueva carpeta aquí" },
			{ id: "upload", label: "Subir archivos aquí…" },
		);
	}
	if (entry.type === "file" && !locked) {
		const toTopic = mentionTarget()?.conversationId != null;
		items.push({
			id: "mention",
			label: toTopic ? "Mencionar en el chat" : "Copiar enlace para el chat",
		});
	}
	items.push(
		{ id: "copy", label: "Copiar ruta", sepBefore: items.length > 0 },
		{ id: "copy-abs", label: "Copiar ruta en el contenedor" },
	);
	if (entry.type === "file" || isDir) {
		items.push({
			id: "download",
			label: isDir ? "Descargar carpeta" : "Descargar",
			enabled: !locked,
			reason: locked ? PROTECTED : undefined,
		});
	}
	items.push(
		{
			id: "rename",
			label: "Renombrar…",
			sepBefore: true,
			enabled: !locked && !unsaved,
			reason: locked
				? PROTECTED
				: unsaved
					? "Guardá o descartá los cambios antes de renombrar"
					: undefined,
		},
		{
			id: "move",
			label: "Mover a…",
			enabled: !locked && !unsaved,
			reason: locked
				? PROTECTED
				: unsaved
					? "Guardá o descartá los cambios antes de moverlo"
					: undefined,
		},
		{
			id: "delete",
			label: "Eliminar…",
			kind: "danger",
			enabled: !locked,
			reason: locked ? PROTECTED : undefined,
		},
	);
	openActionMenu({
		title: entry.name,
		opener,
		anchor,
		anchorAlign: "end",
		items,
		onPick: (id) => {
			switch (id) {
				case "new-file":
					create(path, "file");
					break;
				case "new-dir":
					create(path, "dir");
					break;
				case "upload":
					pick(path);
					break;
				case "git":
					if (mark) showGitChange(mark.area, path);
					break;
				case "mention":
					mention(path, opener);
					break;
				case "copy":
					void copyPath(path, opener);
					break;
				case "copy-abs":
					void copyPath(containerPath(path), opener);
					break;
				case "download":
					if (isDir) void downloadFolder(path);
					else host.download(path);
					break;
				case "rename":
					rename(path, entry);
					break;
				case "move":
					void move([{ path, entry }], opener);
					break;
				case "delete":
					remove(path, entry);
					break;
			}
		},
	});
}
