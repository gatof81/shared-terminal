/**
 * filesMove.ts — «Mover a…» (#895 R-D, fase 2, @designer's design §1): a
 * folder picker over the same context (never across contexts — the backend
 * refuses it too), then the move inside the container (`fs/rename` for one
 * item, `fs/batch` for several). The picker lists only folders, lazily,
 * opened down to where the first item lives; the folders a move can't go to
 * are shown disabled with their reason in words.
 */

import { listWorkspaceDir, renameWorkspaceEntry, type WorkspaceEntry } from "./api.js";
import { createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { workingIn } from "./filesAgents.js";
import { ApiError } from "./http.js";
import { el } from "./ui.js";
import { ancestorsOf, baseName, joinPath, parentPath } from "./workspacePaths.js";

export interface MoveItem {
	path: string;
	entry: WorkspaceEntry;
}

export interface MoveContext {
	sessionId: string;
	work: string | null;
}

/** What a move did, for the caller to re-read and select. */
export interface MoveOutcome {
	/** Destination folder ("" = the root). */
	dest: string;
	/** Old path → new path, for every item that moved. */
	moved: Array<{ from: string; to: string }>;
	/** The answer proved nothing: the caller re-reads source and destination. */
	unknown: boolean;
}

/** A folder can't receive `items` — the reason in words, or null. */
export function destProblem(dest: string, items: MoveItem[]): string | null {
	if (
		items.some((i) => i.entry.type === "dir" && (dest === i.path || dest.startsWith(`${i.path}/`)))
	)
		return "No se puede mover una carpeta dentro de sí misma";
	if (items.length > 0 && items.every((i) => parentPath(i.path) === dest)) return "Ya está acá";
	return null;
}

const dirLabel = (dir: string) => (dir === "" ? "la raíz" : `${dir}/`);

interface Node {
	path: string;
	name: string;
	restricted: boolean;
	children: Node[] | null;
	loading: boolean;
	failed: boolean;
	open: boolean;
}

/**
 * Show the picker; resolves with what moved once it is done (null when
 * the person cancelled). Errors that leave the dialog useful (an existing
 * name, no answer) are said inside it, which stays open.
 */
export function openMovePicker(
	items: MoveItem[],
	ctx: MoveContext,
	opener: Element | null,
	/** Several items: the picker only chooses; the caller runs the batch and says its result. */
	chooseOnly = false,
): Promise<MoveOutcome | null> {
	return new Promise((resolve) => {
		let outcome: MoveOutcome | null = null;
		const rootName = ctx.work ?? "workspace";
		const root: Node = {
			path: "",
			name: `${rootName} (raíz)`,
			restricted: false,
			children: null,
			loading: false,
			failed: false,
			open: true,
		};
		let chosen: string | null = null;
		let focusPath = "";
		let busy = false;

		const modal = el("div", "modal files-move");
		modal.setAttribute("aria-hidden", "true");
		const backdrop = el("div", "modal-backdrop");
		backdrop.setAttribute("data-close-modal", "");
		const card = el("div", "modal-card dialog-card files-move-card");
		card.setAttribute("role", "dialog");
		card.setAttribute("aria-modal", "true");
		card.setAttribute("aria-labelledby", "files-move-title");
		const header = el("div", "modal-header");
		const h2 = el(
			"h2",
			undefined,
			items.length === 1 ? `Mover ${baseName(items[0]!.path)}` : `Mover ${items.length} elementos`,
		);
		h2.id = "files-move-title";
		const x = el("button", "modal-close", "×");
		x.type = "button";
		x.setAttribute("aria-label", "Cerrar");
		x.setAttribute("data-close-modal", "");
		header.append(h2, x);
		const where = el(
			"p",
			"modal-hint files-move-where",
			ctx.work === null ? "en el workspace principal" : `en Trabajo ${ctx.work}`,
		);
		const w = workingIn(ctx.sessionId, ctx.work);
		const busyLine = w
			? el(
					"p",
					"files-move-agent",
					`● @${w.agent} está trabajando en ${ctx.work === null ? "el workspace principal" : "este trabajo"} ahora.`,
				)
			: null;
		const tree = el("div", "files-move-tree");
		tree.setAttribute("role", "tree");
		tree.setAttribute("aria-label", "Carpetas de destino");
		const error = el("p", "modal-field-error files-move-error");
		error.setAttribute("role", "alert");
		error.hidden = true;
		const dest = el("p", "files-move-dest");
		const actions = el("div", "modal-actions");
		const cancel = el("button", "dialog-cancel", "Cancelar");
		cancel.type = "button";
		cancel.setAttribute("data-close-modal", "");
		const go = el("button", "modal-primary-action", w ? "Mover igual" : "Mover aquí");
		go.type = "button";
		actions.append(cancel, go);
		card.append(header, where);
		if (busyLine) card.append(busyLine);
		card.append(tree, error, dest, actions);
		modal.append(backdrop, card);
		document.body.appendChild(modal);

		const find = (path: string, n: Node = root): Node | null => {
			if (n.path === path) return n;
			for (const c of n.children ?? []) {
				if (path === c.path || path.startsWith(`${c.path}/`)) return find(path, c);
			}
			return null;
		};

		const load = async (n: Node): Promise<void> => {
			if (n.children !== null || n.loading) return;
			n.loading = true;
			n.failed = false;
			render();
			try {
				const listing = await listWorkspaceDir(ctx.sessionId, n.path, ctx.work);
				n.children = listing.entries
					.filter((e) => e.type === "dir")
					.map((e) => ({
						path: joinPath(n.path, e.name),
						name: e.name,
						restricted: e.restricted,
						children: null,
						loading: false,
						failed: false,
						open: false,
					}));
			} catch {
				n.failed = true;
			}
			n.loading = false;
			render();
		};

		const reasonOf = (n: Node): string | null =>
			n.restricted ? "Ruta protegida" : destProblem(n.path, items);

		const visible = (): Node[] => {
			const out: Node[] = [];
			const walk = (n: Node) => {
				out.push(n);
				if (n.open) for (const c of n.children ?? []) walk(c);
			};
			walk(root);
			return out;
		};

		function render(): void {
			const hadFocus = tree.contains(document.activeElement);
			const rows: HTMLElement[] = [];
			const walk = (n: Node, depth: number) => {
				const reason = reasonOf(n);
				const row = el("div", "files-move-row");
				row.setAttribute("role", "treeitem");
				row.setAttribute("aria-level", String(depth + 1));
				row.dataset.path = n.path;
				row.tabIndex = n.path === focusPath ? 0 : -1;
				row.style.paddingLeft = `${0.5 + depth * 0.9}rem`;
				if (!n.restricted) row.setAttribute("aria-expanded", String(n.open));
				row.setAttribute("aria-selected", String(chosen === n.path));
				if (reason) row.setAttribute("aria-disabled", "true");
				if (chosen === n.path) row.classList.add("chosen");
				const chev = el("span", "files-move-chev", n.restricted ? "🔒" : n.open ? "▾" : "▸");
				chev.setAttribute("aria-hidden", "true");
				// The name is always whole on its line; why it can't be chosen
				// (or that it is) goes under it, never beside it (#168).
				const text = el("span", "files-move-text");
				text.append(el("span", "files-move-name", n.name));
				if (reason) text.append(el("span", "files-move-reason", reason));
				else if (chosen === n.path) text.append(el("span", "files-move-reason", "✓ elegida"));
				row.append(chev, text);
				row.addEventListener("click", (e) => {
					focusPath = n.path;
					if ((e.target as HTMLElement).closest(".files-move-chev")) toggle(n);
					else pick(n);
				});
				rows.push(row);
				if (n.open) {
					if (n.loading && !n.children) rows.push(note("Cargando…", depth + 1));
					if (n.failed) rows.push(note("No se pudo leer esta carpeta.", depth + 1));
					for (const c of n.children ?? []) walk(c, depth + 1);
				}
			};
			walk(root, 0);
			tree.replaceChildren(...rows);
			dest.textContent = chosen === null ? "Elegí una carpeta" : `Destino: ${dirLabel(chosen)}`;
			go.disabled = busy || chosen === null;
			go.setAttribute("aria-busy", String(busy));
			if (hadFocus) tree.querySelector<HTMLElement>(`[tabindex="0"]`)?.focus();
		}

		function note(text: string, depth: number): HTMLElement {
			const p = el("div", "files-move-note", text);
			p.style.paddingLeft = `${0.5 + depth * 0.9}rem`;
			return p;
		}

		function toggle(n: Node): void {
			if (n.restricted) return;
			n.open = !n.open;
			if (n.open) void load(n);
			render();
		}

		function pick(n: Node): void {
			if (reasonOf(n) !== null) return;
			chosen = n.path;
			error.hidden = true;
			render();
		}

		tree.addEventListener("keydown", (e) => {
			const list = visible();
			const i = list.findIndex((n) => n.path === focusPath);
			const n = list[i];
			if (!n) return;
			const to = (m: Node | undefined) => {
				if (!m) return;
				focusPath = m.path;
				render();
				tree.querySelector<HTMLElement>(`[tabindex="0"]`)?.focus();
			};
			switch (e.key) {
				case "ArrowDown":
					to(list[i + 1]);
					break;
				case "ArrowUp":
					to(list[i - 1]);
					break;
				case "ArrowRight":
					if (!n.open && !n.restricted) toggle(n);
					else to(list[i + 1]);
					break;
				case "ArrowLeft":
					if (n.open && n.path !== "") toggle(n);
					else if (n.path !== "") to(find(parentPath(n.path)) ?? undefined);
					break;
				case "Enter":
				case " ":
					pick(n);
					break;
				default:
					return;
			}
			e.preventDefault();
			e.stopPropagation();
		});

		go.addEventListener("click", () => void run());

		async function run(): Promise<void> {
			if (chosen === null || busy) return;
			const target = chosen;
			if (chooseOnly) {
				outcome = { dest: target, moved: [], unknown: false };
				dialog.close();
				return;
			}
			busy = true;
			error.hidden = true;
			render();
			const moved: MoveOutcome["moved"] = [];
			try {
				for (const it of items) {
					const to = joinPath(target, baseName(it.path));
					await renameWorkspaceEntry(ctx.sessionId, it.path, to, ctx.work);
					moved.push({ from: it.path, to });
				}
				outcome = { dest: target, moved, unknown: false };
				busy = false;
				dialog.close();
			} catch (err) {
				busy = false;
				const e = err instanceof ApiError ? err : new ApiError(0, null, String(err));
				if (e.code === "outcome-unknown") {
					// It may have moved: close, and the caller reads both places again.
					outcome = { dest: target, moved, unknown: true };
					showToast("No se sabe si se movió: ya se volvió a leer la carpeta.", true);
					dialog.close();
					return;
				}
				const name = baseName(items[moved.length]?.path ?? "");
				error.textContent =
					e.code === "exists"
						? `Ya existe ${name} en ${dirLabel(target)}. Renombralo antes o elegí otra carpeta.`
						: e.code === "invalid"
							? "No se puede mover una carpeta dentro de sí misma."
							: e.code === "restricted" || e.code === "outside-workspace"
								? "Ruta protegida: no se modifica desde la interfaz."
								: e.code === "not-found"
									? `${name} ya no existe (¿lo movió o borró un agente?).`
									: "No se pudo mover. Volvé a intentar.";
				error.hidden = false;
				if (moved.length > 0) outcome = { dest: target, moved, unknown: false };
				render();
			}
		}

		const dialog = createDialog(modal, {
			initialFocus: () => tree.querySelector<HTMLElement>(`[tabindex="0"]`) ?? tree,
			canDismiss: () => !busy,
			onClose: () => {
				modal.remove();
				resolve(outcome);
			},
		});

		// Open down to where the first item lives (its parent's ancestors).
		void (async () => {
			const start = parentPath(items[0]?.path ?? "");
			focusPath = "";
			await load(root);
			const chain = start === "" ? [] : [...ancestorsOf(start).filter((d) => d !== ""), start];
			for (const dir of chain) {
				const n = find(dir);
				if (!n || n.restricted) break;
				n.open = true;
				await load(n);
			}
			focusPath = find(start)?.path ?? "";
			render();
			if (tree.contains(document.activeElement) || document.activeElement === document.body)
				tree.querySelector<HTMLElement>(`[tabindex="0"]`)?.focus();
		})();
		render();
		dialog.open(opener);
	});
}

/** The words of a finished move (toast). */
export function movedText(o: MoveOutcome): string {
	return o.moved.length === 1
		? `Movido a ${dirLabel(o.dest)}`
		: `Se movieron ${o.moved.length} elementos a ${dirLabel(o.dest)}`;
}
