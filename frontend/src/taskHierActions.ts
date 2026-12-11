// taskHierActions.ts — what the person does with the hierarchy (Etapa 5E,
// #1022 §5): create an element in context, move it, change its type, close
// it with a resolution, relate it, archive an epic. None of them sends a
// message, and every dialog says so. Like the rest of the board's writes,
// nothing is optimistic: what the server answered is what shows.

import {
	type AcpTask,
	acpArchiveTask,
	acpCreateTask,
	acpLinkTask,
	acpMoveTask,
	acpUnlinkTask,
	type TaskLink,
	type TaskResolution,
	type TaskType,
} from "./api.js";
import { showToast } from "./components/toast.js";
import { railAgents } from "./projectRail.js";
import { card, warnBox, write } from "./taskActions.js";
import { type Board, RANK, STATUS, TYPE, typeNoun } from "./taskModel.js";
import { linesOf, taskLink, typeMark } from "./taskParts.js";
import { awaitTask, boardNow, reloadTasks } from "./taskStore.js";
import { fold } from "./taskTree.js";
import { button, el } from "./ui.js";

const TYPES: readonly TaskType[] = ["epic", "story", "task", "bug"];
const NOBODY = "Esto no le avisa a nadie.";

let flashHook: (id: number) => void = () => {};
/** The board marks what the person just made or moved (taskBoard.ts). */
export function onHierFlash(fn: (id: number) => void): void {
	flashHook = fn;
}

const boardOf = (projectId: string): Board =>
	boardNow(projectId) ?? { tasks: new Map(), nextOpen: null, nextDone: null };

/** The children types a parent admits, the default first (S3: under a task, a bug). */
export function childTypes(parent: AcpTask | null): TaskType[] {
	if (!parent) return ["task", "story", "bug", "epic"];
	const ok = TYPES.filter((x) => RANK[x] < RANK[parent.type]);
	const def: TaskType = parent.type === "task" ? "bug" : "task";
	return [def, ...ok.filter((x) => x !== def)];
}

/** Why `type` does not fit `t` (§5.3), or null when it does. */
export function typeRefusal(t: AcpTask, type: TaskType, b: Board): string | null {
	if (t.originKey !== null && type !== t.type) return "no: es el objetivo de un pedido";
	const parent = t.parentId === null ? null : b.tasks.get(t.parentId);
	if (type === "epic" && t.parentId !== null) return "no: tiene un padre";
	if (parent && RANK[parent.type] <= RANK[type])
		return `no: su padre es ${typeNoun(parent.type)
			.replace(/^(la|el) /, "una ")
			.replace("una bug", "un bug")}`;
	const kids = [...b.tasks.values()].filter(
		(c) => c.parentId === t.id && RANK[c.type] >= RANK[type],
	);
	if (kids.length) return `no: tiene ${kids.length} ${kids.length === 1 ? "hijo" : "hijos"}`;
	return null;
}

/** Elements as a tree (root first, children under), for a picker. */
function treeOrder(b: Board, keep: (t: AcpTask) => boolean): Array<{ t: AcpTask; depth: number }> {
	const under = new Map<number | null, AcpTask[]>();
	for (const t of b.tasks.values()) {
		if (t.archivedAt !== null) continue;
		const key = t.parentId !== null && b.tasks.has(t.parentId) ? t.parentId : null;
		const list = under.get(key);
		if (list) list.push(t);
		else under.set(key, [t]);
	}
	const out: Array<{ t: AcpTask; depth: number }> = [];
	const walk = (k: number | null, depth: number) => {
		for (const t of (under.get(k) ?? []).sort((x, y) => x.id - y.id)) {
			if (keep(t)) out.push({ t, depth });
			walk(t.id, depth + 1);
		}
	};
	walk(null, 0);
	return out;
}

/**
 * A picker of one element, with a search on top (title or #id) and the
 * elements as a tree. `current`: marked and disabled («actual»).
 */
function picker(
	items: Array<{ t: AcpTask; depth: number }>,
	opts: {
		label: string;
		current?: number | null;
		extra?: { label: string; value: string };
		/** Why an element cannot be chosen, said next to it (never only in a title). */
		refusal?: (t: AcpTask) => string | null;
	},
	onPick: (value: string) => void,
): HTMLElement {
	const box = el("div", "tb-picker");
	const q = el("input", "input tb-picker-q");
	q.type = "search";
	q.placeholder = "Buscar por título o #id";
	q.setAttribute("aria-label", `Buscar: ${opts.label}`);
	const list = el("div", "tb-options tb-picker-list");
	list.setAttribute("role", "radiogroup");
	list.setAttribute("aria-label", opts.label);
	const name = `tb-pick-${Math.random().toString(36).slice(2)}`;
	const option = (
		value: string,
		label: Node[],
		depth: number,
		disabled: boolean,
		note?: string,
	) => {
		const l = el("label", "tb-option tb-pick-option");
		l.style.setProperty("--depth", String(depth));
		const i = el("input");
		i.type = "radio";
		i.name = name;
		i.value = value;
		i.disabled = disabled;
		i.addEventListener("change", () => onPick(value));
		l.append(i, ...label);
		if (note) l.append(el("span", "tb-option-note", note));
		return l;
	};
	const paint = () => {
		const text = fold(q.value.trim());
		const id = /^#?(\d+)$/.exec(q.value.trim());
		const shown = items.filter(
			({ t }) => !text || (id ? t.id === Number(id[1]) : fold(t.title).includes(text)),
		);
		list.replaceChildren(
			...(opts.extra && !text
				? [option(opts.extra.value, [document.createTextNode(opts.extra.label)], 0, false)]
				: []),
			...shown.map(({ t, depth }) => {
				const no = t.id === opts.current ? null : (opts.refusal?.(t) ?? null);
				return option(
					String(t.id),
					[typeMark(t.type), document.createTextNode(`${t.title} #${t.id}`)],
					text ? 0 : depth,
					t.id === opts.current || no !== null,
					t.id === opts.current ? "actual" : (no ?? undefined),
				);
			}),
		);
		if (!list.childElementCount) list.append(el("p", "tb-detail-note", "Nada coincide."));
	};
	q.addEventListener("input", paint);
	paint();
	box.append(q, list);
	return box;
}

function errorText(e: unknown): string {
	const x = e as { status?: number; code?: string; body?: Record<string, unknown> };
	if (x.code === "hierarchy") {
		const r = x.body?.reason;
		return r === "goal"
			? "No se puede: es el objetivo de un pedido de la persona; no cambia de tipo ni de padre."
			: r === "children"
				? "No se puede: alguno de sus hijos no cabe con ese tipo."
				: "No se puede: el padre tiene que ser de un tipo mayor (épica › historia › tarea › bug).";
	}
	if (x.code === "parent-done") return "No se puede: el padre está terminado. Reabrilo primero.";
	if (x.code === "dep-cycle" && x.body?.reason === "ancestor")
		return `No se puede: #${String(x.body?.dep ?? "")} la contiene, y no puede cerrarse con ella abierta.`;
	if (x.code === "dep-cycle")
		return `No se puede: #${String(x.body?.dep ?? "")} ya depende de esta, directa o indirectamente.`;
	if (x.code === "stale")
		return "Cambió antes de guardar: se vuelve a leer. Revisalo y repetí si hace falta.";
	if (x.code === "self-link" || x.code === "self-dependency")
		return "No se puede relacionar consigo misma.";
	if (x.status === 404) return "Ya no existe.";
	return x.status
		? `No se pudo guardar (${x.code ?? x.status}).`
		: "No se pudo conectar con el servidor.";
}

function errorLine(): HTMLElement {
	const p = el("p", "tb-dialog-error");
	p.setAttribute("role", "alert");
	p.hidden = true;
	return p;
}
const say = (p: HTMLElement, text: string) => {
	p.textContent = text;
	p.hidden = false;
};

// ── Create (§5.1) ───────────────────────────────────────────────────────────

/** «+ Nuevo» (no parent) or «Agregar hijo…» (under `parent`). */
export function openCreate(projectId: string, parent: AcpTask | null): void {
	const types = childTypes(parent);
	let type = types[0]!;
	const c = card(parent ? `Agregar dentro de «${parent.title}»` : "Nuevo elemento", "Crear");
	const title = el("input", "input");
	title.setAttribute("aria-label", "Título");
	title.maxLength = 200;
	const tl = el("label", "tb-flabel", "Título");
	const kinds = el("div", "tb-options tb-inline-options");
	kinds.setAttribute("role", "radiogroup");
	kinds.setAttribute("aria-label", "Tipo");
	for (const x of types) {
		const l = el("label", "tb-option");
		const i = el("input");
		i.type = "radio";
		i.name = "tb-new-type";
		i.checked = x === type;
		i.addEventListener("change", () => (type = x));
		l.append(i, typeMark(x), TYPE[x]);
		kinds.append(l);
	}
	const who = el("select", "input");
	who.setAttribute("aria-label", "Responsable");
	who.append(new Option("Sin responsable", ""));
	for (const a of railAgents().filter((x) => x.projectId === projectId))
		who.append(new Option(`@${a.name}`, a.name));
	const desc = el("textarea", "input tb-new-desc");
	desc.setAttribute("aria-label", "Descripción");
	desc.rows = 3;
	const more = el("details", "tb-new-more");
	more.append(el("summary", undefined, "Descripción"), desc);
	const err = errorLine();
	c.body.append(
		tl,
		title,
		kinds,
		el("label", "tb-flabel", "Responsable"),
		who,
		more,
		err,
		el("p", "tb-dialog-small", NOBODY),
	);
	title.addEventListener("input", () => (c.ok.disabled = !title.value.trim()));
	// Enter in the title creates, as a form would.
	title.addEventListener("keydown", (e) => {
		if (e.key !== "Enter" || e.isComposing || c.ok.disabled) return;
		e.preventDefault();
		c.ok.click();
	});
	c.ok.addEventListener("click", async () => {
		if (!title.value.trim()) return;
		c.setSending(true);
		try {
			const t = await acpCreateTask({
				title: title.value.trim(),
				type,
				...(parent ? { parentId: parent.id } : { projectId }),
				...(who.value ? { assignee: who.value } : {}),
				...(desc.value.trim() ? { description: desc.value.trim() } : {}),
			});
			c.setSending(false);
			c.close();
			showToast(`Creada #${t.id}`);
			await reloadTasks();
			flashHook(t.id);
		} catch (e) {
			c.setSending(false);
			// What was written stays in the form.
			say(err, errorText(e));
		}
	});
	c.open();
}

// ── Move (§5.2) ─────────────────────────────────────────────────────────────

/** «Mover a…»: only the valid destinations, and what it costs said before confirming. */
export function openMove(t: AcpTask): void {
	if (t.type === "epic") return;
	const b = boardOf(t.projectId);
	// Never under itself or what it contains; only a greater rank.
	const inside = (x: AcpTask) => {
		for (
			let p: AcpTask | undefined = x;
			p;
			p = p.parentId === null ? undefined : b.tasks.get(p.parentId)
		)
			if (p.id === t.id) return true;
		return false;
	};
	const items = treeOrder(b, (x) => RANK[x.type] > RANK[t.type] && !inside(x));
	let to: number | null | undefined;
	const c = card(`Mover «${t.title}» #${t.id}`, "Mover");
	const rule =
		t.type === "bug"
			? "un bug va bajo cualquier épica, historia o tarea."
			: t.type === "task"
				? "una tarea va bajo una épica o una historia."
				: "una historia va bajo una épica.";
	const foot = el("p", "tb-move-foot");
	foot.setAttribute("aria-live", "polite");
	const err = errorLine();
	c.body.append(
		el("p", "tb-dialog-small", `Solo se listan los que pueden contenerla: ${rule}`),
		picker(
			items,
			{
				label: "Destino",
				current: t.parentId,
				// Under a done parent an open element is refused (409 `parent-done`): never offered.
				refusal: (x) => (x.status === "done" && t.status !== "done" ? "no: está terminada" : null),
				...(t.parentId !== null
					? { extra: { label: "Sin padre (queda como raíz)", value: "none" } }
					: {}),
			},
			(v) => {
				to = v === "none" ? null : Number(v);
				c.ok.disabled = false;
				foot.replaceChildren(...consequence(t, to, b));
			},
		),
		foot,
		err,
		el("p", "tb-dialog-small", NOBODY),
	);
	c.ok.addEventListener("click", async () => {
		if (to === undefined) return;
		c.setSending(true);
		const answer = awaitTask();
		try {
			const r = await acpMoveTask(t.id, latestVersion(t), to);
			answer.take(r.task);
			c.setSending(false);
			c.close();
			const dest = to === null ? null : b.tasks.get(to);
			showToast(dest ? `Movida a «${dest.title}»` : "Quedó sin padre");
			await reloadTasks();
			flashHook(t.id);
		} catch (e) {
			c.setSending(false);
			say(err, errorText(e));
		} finally {
			answer.end();
		}
	});
	c.open();
}

/** What the move does, said before it is made (§5.2). */
function consequence(t: AcpTask, to: number | null, b: Board): Array<Node | string> {
	const dest = to === null ? null : (b.tasks.get(to) ?? null);
	const bugs = t.progress?.openBugs ?? 0;
	const used = t.progress?.requestsUsed ?? t.requestsUsed;
	const newRoot = dest ? (b.tasks.get(dest.rootId) ?? dest) : null;
	const out: Array<Node | string> = [];
	if (!dest)
		out.push("Queda como raíz: coordinala vos o quien la mueva, con su propio presupuesto.");
	else
		out.push(
			`Pasa a «${dest.title}».${bugs ? ` Sus ${bugs} ${bugs === 1 ? "bug va" : "bugs van"} con ella.` : ""}`,
		);
	// With nothing spent, there is no budget to speak of: only who coordinates it.
	if (dest && t.parentId === null && newRoot && used === 0)
		out.push(
			" ",
			`Deja de ser raíz: su coordinador pasa a ser ${newRoot.coordinator ? `@${newRoot.coordinator}` : "el de la raíz"}.`,
		);
	else if (dest && t.parentId === null && newRoot) {
		const limit = newRoot.budget?.limit ?? null;
		const left = limit === null ? null : limit - (newRoot.budget?.used ?? 0) - used;
		const text = `Deja de ser raíz: su coordinador pasa a ser ${newRoot.coordinator ? `@${newRoot.coordinator}` : "el de la raíz"} y sus ${used} pedidos cuentan en el presupuesto de «${newRoot.title}»${left !== null ? ` (quedarían ${Math.max(left, 0)} de ${limit})` : ""}.`;
		out.push(" ", left !== null && left <= 0 ? warnBox(text) : text);
	}
	return out;
}

function latestVersion(t: AcpTask): number {
	return boardNow(t.projectId)?.tasks.get(t.id)?.version ?? t.version;
}

// ── Change type (§5.3) ─────────────────────────────────────────────────────

export function openChangeType(t: AcpTask): void {
	const b = boardOf(t.projectId);
	let to: TaskType | null = null;
	const c = card(`Cambiar el tipo de #${t.id}`, "Cambiar");
	const group = el("div", "tb-options");
	group.setAttribute("role", "radiogroup");
	group.setAttribute("aria-label", "Tipo");
	for (const x of TYPES) {
		const why = x === t.type ? null : typeRefusal(t, x, b);
		const l = el("label", "tb-option");
		const i = el("input");
		i.type = "radio";
		i.name = "tb-type";
		i.checked = x === t.type;
		i.disabled = x === t.type || why !== null;
		i.addEventListener("change", () => {
			to = x;
			c.ok.disabled = false;
		});
		l.append(i, typeMark(x), TYPE[x]);
		// The reason is visible, not only in a title (DESIGN §1.7).
		if (x === t.type) l.append(el("span", "tb-option-note", "actual"));
		else if (why) l.append(el("span", "tb-option-note", why));
		group.append(l);
	}
	const err = errorLine();
	c.body.append(el("p", "tb-dialog-task", t.title), group, err, el("p", "tb-dialog-small", NOBODY));
	c.ok.addEventListener("click", async () => {
		const x = to;
		if (!x) return;
		c.setSending(true);
		const ok = await write(
			t,
			{ type: x },
			`Cambiar a ${TYPE[x]}`,
			`cambiaste el tipo a ${TYPE[x]}`,
			() => openChangeType(t),
			(e) => {
				if (e.code !== "hierarchy") return false;
				say(err, errorText(e));
				return true;
			},
		);
		c.setSending(false);
		if (ok) {
			c.close();
			void reloadTasks();
		}
	});
	c.open();
}

// ── Close with a resolution (§5.4) ──────────────────────────────────────────

/** «Terminado»: done, «no se hace» or a duplicate of another; with open descendants, the list. */
export function openClose(t: AcpTask): void {
	const b = boardOf(t.projectId);
	let resolution: TaskResolution = "done";
	let dupOf: number | null = null;
	const c = card(`Terminar #${t.id}`, "Terminar");
	c.ok.disabled = false;
	const label: Record<TaskResolution, string> = {
		done: "Terminar",
		wontdo: "Descartar",
		duplicate: "Marcar duplicada",
	};
	const pick = el("div", "tb-dup");
	pick.hidden = true;
	pick.append(
		picker(
			treeOrder(b, (x) => x.id !== t.id),
			{ label: "Duplicada de" },
			(v) => {
				dupOf = Number(v);
				c.ok.disabled = false;
			},
		),
	);
	const group = el("div", "tb-options");
	group.setAttribute("role", "radiogroup");
	group.setAttribute("aria-label", "Cómo se cierra");
	for (const [r, text] of [
		["done", "Hecho"],
		["wontdo", "No se hace"],
		["duplicate", "Duplicada de…"],
	] as Array<[TaskResolution, string]>) {
		const l = el("label", "tb-option");
		const i = el("input");
		i.type = "radio";
		i.name = "tb-res";
		i.checked = r === resolution;
		i.addEventListener("change", () => {
			resolution = r;
			c.ok.textContent = label[r];
			pick.hidden = r !== "duplicate";
			c.ok.disabled = r === "duplicate" && dupOf === null;
		});
		l.append(i, text);
		group.append(l);
	}
	const open = el("div", "tb-open-children");
	open.setAttribute("role", "alert");
	open.hidden = true;
	const err = errorLine();
	// Over something in course: closing stops nothing, and the contradiction stays in sight.
	const live = linesOf(t).filter((l) => l.kind !== "uncertain");
	const warn = live.length
		? [
				warnBox(
					`Ahora: ${live.map((l) => l.text).join("; ")}. `,
					"Marcarla Terminado no detiene nada. El tablero va a mostrar la contradicción hasta que eso termine o se cierre.",
				),
			]
		: [];
	c.body.append(
		el("p", "tb-dialog-task", t.title),
		...warn,
		group,
		pick,
		open,
		err,
		el("p", "tb-dialog-small", NOBODY),
	);
	c.ok.addEventListener("click", async () => {
		c.setSending(true);
		err.hidden = true;
		const ok = await write(
			// A dependency removed from this dialog bumped the version.
			boardNow(t.projectId)?.tasks.get(t.id) ?? t,
			{
				status: "done",
				...(resolution !== "done" ? { resolution } : {}),
				...(dupOf !== null && resolution === "duplicate" ? { duplicateOf: dupOf } : {}),
			},
			label[resolution],
			resolution === "wontdo"
				? "la descartaste"
				: resolution === "duplicate"
					? `la marcaste duplicada de #${dupOf}`
					: "la terminaste",
			() => openClose(t),
			(e) => {
				if (e.code === "open-children") {
					showOpen(open, t, (e.body?.children as OpenChild[] | undefined) ?? [], () => c.close());
					return true;
				}
				if (e.code === "open-dependencies") {
					const deps = (e.body?.dependencies as OpenChild[] | undefined) ?? [];
					showDeps(open, t, deps, () => c.close(), c.ok);
					return true;
				}
				if (e.status === 404 || e.code === "self-duplicate") {
					say(err, errorText(e));
					return true;
				}
				return false;
			},
		);
		c.setSending(false);
		if (ok) c.close();
	});
	c.open();
}

type OpenChild = { id: number; type: TaskType; title: string; status: AcpTask["status"] };

/**
 * «No se puede dar por hecha: depende de …» (#396): each open dependency with
 * «Quitar dependencia» (when it no longer applies); the other way out is «No se hace».
 */
function showDeps(
	box: HTMLElement,
	t: AcpTask,
	deps: OpenChild[],
	leave: () => void,
	finish: HTMLElement,
): void {
	const ul = el("ul", "tb-children");
	// Announced when it changes: «Ya no depende de nada abierto…» after the last removal.
	const head = el("strong");
	head.setAttribute("aria-live", "polite");
	const hint = el(
		"p",
		"tb-dialog-small",
		"Quitá la dependencia si ya no aplica, o cerrala como «No se hace».",
	);
	const left = () => ul.childElementCount;
	const say = () => {
		head.textContent = left()
			? `No se puede dar por hecha: depende de ${left()} ${left() === 1 ? "abierta" : "abiertas"}`
			: "Ya no depende de nada abierto: podés terminarla";
		// With nothing left to remove, the hint would contradict the head (#414).
		if (!left()) hint.remove();
	};
	for (const d of deps) {
		const li = el("li", "tb-child tb-dep");
		const main = el("span", "tb-child-main");
		const link = taskLink(t.projectId, d.id, `#${d.id} ${d.title}`);
		link.addEventListener("click", () => leave());
		main.append(typeMark(d.type), link);
		const drop = button("Quitar dependencia", "tb-link", async () => {
			drop.disabled = true;
			if (await unlinkRelation(boardNow(t.projectId)?.tasks.get(t.id) ?? t, "dep", d.id)) {
				// The focused button leaves with its row: focus the next removal, else «Terminar».
				const near = li.nextElementSibling ?? li.previousElementSibling;
				const next = near?.querySelector<HTMLElement>("button") ?? finish;
				li.remove();
				say();
				next.focus();
			} else drop.disabled = false;
		});
		drop.setAttribute("aria-label", `Quitar la dependencia de #${d.id}`);
		li.append(main, el("span", "tb-child-status", STATUS[d.status]), drop);
		ul.append(li);
	}
	say();
	box.replaceChildren(head, hint, ul);
	box.hidden = false;
}

/** «No se puede terminar: tiene 3 abiertos», each with its state and «Abrir ›» (§5.4). */
function showOpen(box: HTMLElement, t: AcpTask, kids: OpenChild[], leave: () => void): void {
	const ul = el("ul", "tb-children");
	for (const k of kids) {
		const li = el("li", "tb-child");
		const main = el("span", "tb-child-main");
		const link = taskLink(t.projectId, k.id, `#${k.id} ${k.title}`);
		link.addEventListener("click", () => leave());
		main.append(typeMark(k.type), link);
		li.append(main, el("span", "tb-child-status", STATUS[k.status]));
		ul.append(li);
	}
	box.replaceChildren(
		el(
			"strong",
			undefined,
			`No se puede terminar: tiene ${kids.length} ${kids.length === 1 ? "abierto" : "abiertos"}`,
		),
		el(
			"p",
			"tb-dialog-small",
			"Cerralos, descartalos («No se hace») o movelos, y volvé a terminarla.",
		),
		ul,
	);
	box.hidden = false;
}

// ── Relations (§5.5) ───────────────────────────────────────────────────────

/** «Agregar relación…»: blocked by / blocks / related to, with any element of the project. */
export function openRelation(t: AcpTask): void {
	const b = boardOf(t.projectId);
	let kind: "blockedBy" | "blocks" | "relates" = "blockedBy";
	let other: number | null = null;
	const c = card(`Agregar relación a #${t.id}`, "Agregar");
	const group = el("div", "tb-options tb-inline-options");
	group.setAttribute("role", "radiogroup");
	group.setAttribute("aria-label", "Relación");
	for (const [k, text] of [
		["blockedBy", "Bloqueada por"],
		["blocks", "Bloquea"],
		["relates", "Relacionada con"],
	] as const) {
		const l = el("label", "tb-option");
		const i = el("input");
		i.type = "radio";
		i.name = "tb-rel";
		i.checked = k === kind;
		i.addEventListener("change", () => (kind = k));
		l.append(i, text);
		group.append(l);
	}
	const err = errorLine();
	c.body.append(
		el("p", "tb-dialog-task", t.title),
		group,
		picker(
			treeOrder(b, (x) => x.id !== t.id),
			{ label: "Elemento" },
			(v) => {
				other = Number(v);
				c.ok.disabled = false;
			},
		),
		err,
		el("p", "tb-dialog-small", NOBODY),
	);
	c.ok.addEventListener("click", async () => {
		const o = other;
		if (o === null) return;
		c.setSending(true);
		const answer = awaitTask();
		try {
			// «Bloquea» is the other one's dependency on this one (it may have gone meanwhile).
			const holder = kind === "blocks" ? b.tasks.get(o) : t;
			if (!holder) {
				c.setSending(false);
				say(err, "Ya no existe.");
				return;
			}
			const [on, ref, k]: [AcpTask, number, TaskLink["kind"]] =
				kind === "blocks"
					? [holder, t.id, "dep"]
					: [t, o, kind === "blockedBy" ? "dep" : "relates"];
			const row = await acpLinkTask(on.id, latestVersion(on), k, String(ref));
			answer.take(row);
			c.setSending(false);
			c.close();
			showToast("Relación agregada");
			flashHook(t.id);
		} catch (e) {
			c.setSending(false);
			say(err, errorText(e));
		} finally {
			answer.end();
		}
	});
	c.open();
}

/** «Quitar relación» (no confirmation: it is added back the same way). */
export async function unlinkRelation(
	t: AcpTask,
	kind: TaskLink["kind"],
	ref: number,
): Promise<boolean> {
	const answer = awaitTask();
	try {
		answer.take(await acpUnlinkTask(t.id, latestVersion(t), kind, String(ref)));
		showToast("Relación quitada");
		return true;
	} catch (e) {
		showToast(errorText(e), true);
		return false;
	} finally {
		answer.end();
	}
}

// ── Archive (§5.6) ─────────────────────────────────────────────────────────

/** An epic done out of the board, or back (reversible: no confirmation). */
export async function archiveEpic(t: AcpTask, archived: boolean): Promise<void> {
	const answer = awaitTask();
	try {
		answer.take(await acpArchiveTask(t.id, latestVersion(t), archived));
		showToast(archived ? `Archivaste «${t.title}»` : `Desarchivaste «${t.title}»`);
		await reloadTasks();
	} catch (e) {
		showToast(errorText(e), true);
	} finally {
		answer.end();
	}
}

/** The menu items the hierarchy adds to a task's ⋯ (§5), by what applies. */
export function hierItems(t: AcpTask): Array<{ id: string; label: string; sepBefore?: boolean }> {
	const out: Array<{ id: string; label: string; sepBefore?: boolean }> = [];
	if (t.type !== "bug" && t.status !== "done")
		out.push({ id: "h:child", label: "Agregar hijo…", sepBefore: true });
	if (t.type !== "epic")
		out.push({ id: "h:move", label: "Mover a…", ...(out.length ? {} : { sepBefore: true }) });
	out.push({ id: "h:type", label: "Cambiar tipo…", ...(out.length ? {} : { sepBefore: true }) });
	out.push({ id: "h:rel", label: "Agregar relación…" });
	if (t.type === "epic" && t.parentId === null && t.status === "done")
		out.push({
			id: t.archivedAt ? "h:unarchive" : "h:archive",
			label: t.archivedAt ? "Desarchivar" : "Archivar",
		});
	return out;
}

export function runHier(t: AcpTask, id: string): boolean {
	if (id === "h:child") openCreate(t.projectId, t);
	else if (id === "h:move") openMove(t);
	else if (id === "h:type") openChangeType(t);
	else if (id === "h:rel") openRelation(t);
	else if (id === "h:archive") void archiveEpic(t, true);
	else if (id === "h:unarchive") void archiveEpic(t, false);
	else return false;
	return true;
}
