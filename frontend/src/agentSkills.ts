/**
 * agentSkills.ts — «Skills» of «Ajustes del agente» (#938 §2): the agent's
 * skills as they are on its disk (backend acp/agentSkills.ts), in three groups
 * by origin; «Ver» (SKILL.md and its files, read-only), «Quitar…» (only its
 * own) and «Instalar skill…» in two steps — the origin pinned to a commit,
 * then the review (`dryRun`: nothing is written) and the install. A skill
 * without scripts installs whole, with nothing to choose; with scripts the
 * safe choice is the default (only the text, naming what it leaves out) and
 * «Todo» needs a confirmation that names them and asks for the skill's name
 * (DEC-2, CMP-23).
 *
 * Everything happens inside the tab's panel (a list, a skill, a step), so the
 * dialog keeps one layer and the terminal its box (INV-1).
 */

import {
	type DiskError,
	diskError,
	fillHead,
	readFailText,
	sessionRunning,
	stoppedStrip,
} from "./agentDiskUi.js";
import {
	type AcpAgentInfo,
	type AgentSkill,
	type AgentSkillShown,
	acpInstallSkill,
	acpListSkills,
	acpRemoveSkill,
	acpShowSkill,
	type SkillOrigin,
	type SkillReview,
} from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { formatBytes } from "./format.js";
import { renderMarkdown } from "./markdown.js";
import { routeHash } from "./router.js";
import { button, el, retryButton, stateBox } from "./ui.js";

// The backend's rules (acp/agentSkills.ts), checked here first so a typo is
// said under its field without a round trip; the backend checks them again.
const REPO_RE = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;

interface Form {
	repo: string;
	commit: string;
	path: string;
}
type FieldErrors = Partial<Record<keyof Form, string>>;

type View =
	| { kind: "list" }
	| { kind: "show"; skill: AgentSkill; data: AgentSkillShown | null; err: DiskError | null }
	| {
			kind: "form";
			form: Form;
			errors: FieldErrors;
			busy: boolean;
			problem: string | null;
			retry: boolean;
	  }
	| {
			kind: "review";
			form: Form;
			review: SkillReview;
			include: "text" | "all" | null;
			busy: boolean;
			problem: string | null;
	  };

interface AgentState {
	list:
		| { state: "idle" }
		| { state: "loading"; prev: AgentSkill[] | null }
		| { state: "ready"; skills: AgentSkill[] }
		| { state: "error"; err: DiskError };
	readAt: Date | null;
	gen: number;
	view: View;
	/** The row to focus after the next list paint (a skill just installed). */
	focusSkill: string | null;
}

const states = new Map<string, AgentState>();

function stateOf(name: string): AgentState {
	let s = states.get(name);
	if (!s) {
		s = { list: { state: "idle" }, readAt: null, gen: 0, view: { kind: "list" }, focusSkill: null };
		states.set(name, s);
	}
	return s;
}

let panel: HTMLElement | null = null;
let agent: AcpAgentInfo | null = null;

/** Show agent `a`'s skills in `host` (the tab's panel); read on every show. */
export function showSkills(host: HTMLElement, a: AcpAgentInfo): void {
	panel = host;
	agent = a;
	lastRunning = sessionRunning(a.sessionId);
	const s = stateOf(a.name);
	// A new opening starts at the list (a step left half-done is not kept).
	if (s.view.kind !== "form" && s.view.kind !== "review") s.view = { kind: "list" };
	if (s.list.state !== "loading") void load(a.name);
	else render();
}

export function hideSkills(): void {
	panel = null;
	agent = null;
}

/** A dialog opening: every step starts again from the list. */
export function resetSkillsView(name: string): void {
	stateOf(name).view = { kind: "list" };
}

export function skillsAgentUpdated(a: AcpAgentInfo): void {
	if (agent?.name === a.name) agent = a;
}

/** The session's state when the panel last painted (a poll that changes nothing repaints nothing). */
let lastRunning: boolean | null = null;

export function skillsSessionSynced(): void {
	if (!agent || !panel) return;
	const s = stateOf(agent.name);
	// Only a change of the session's state repaints: the list polls every
	// few seconds, and a repaint would reset what the person is reading.
	const running = sessionRunning(agent.sessionId);
	if (running === lastRunning) return;
	lastRunning = running;
	if (running && s.list.state === "error" && s.list.err.code === "session-not-running")
		void load(agent.name);
	else render();
}

async function load(name: string): Promise<void> {
	const s = stateOf(name);
	const g = ++s.gen;
	s.list = { state: "loading", prev: s.list.state === "ready" ? s.list.skills : null };
	render();
	try {
		const skills = await acpListSkills(name);
		if (g !== s.gen) return;
		s.list = { state: "ready", skills };
		s.readAt = new Date();
	} catch (err) {
		if (g !== s.gen) return;
		s.list = { state: "error", err: diskError(err) };
	}
	if (agent?.name === name) render();
}

function render(): void {
	if (!panel || !agent) return;
	const a = agent;
	const s = stateOf(a.name);
	const stopped =
		!sessionRunning(a.sessionId) ||
		(s.list.state === "error" && s.list.err.code === "session-not-running");
	const strip = stopped ? [stoppedStrip(a.sessionId, "Leer e instalar skills", render)] : [];
	const v = s.view;
	if (v.kind === "show") panel.replaceChildren(...strip, showView(a, s, v));
	else if (v.kind === "form") panel.replaceChildren(...strip, formView(a, s, v, stopped));
	else if (v.kind === "review") panel.replaceChildren(...strip, reviewView(a, s, v, stopped));
	else {
		panel.replaceChildren(...listView(a, s, stopped, strip));
		if (s.focusSkill !== null) {
			// Kept until its row is drawn (the list is read again after an install).
			const row = panel.querySelector<HTMLElement>(`[data-skill="${CSS.escape(s.focusSkill)}"]`);
			if (row || s.list.state !== "loading") s.focusSkill = null;
			row?.focus();
		}
	}
}

// ── The list ────────────────────────────────────────────────────────────────

const GROUPS: Array<{ origin: SkillOrigin; title: (a: AcpAgentInfo) => string; where: string }> = [
	{ origin: "shared", title: () => "Compartidas", where: "llegan con Shared Terminal" },
	{ origin: "project", title: () => "Del proyecto", where: ".claude/skills del repo" },
	{ origin: "own", title: (a) => `Propias de @${a.name}`, where: "~/.claude/skills" },
];

function listView(
	a: AcpAgentInfo,
	s: AgentState,
	stopped: boolean,
	strip: HTMLElement[],
): HTMLElement[] {
	const startInstall = (): void => {
		s.view = {
			kind: "form",
			form: { repo: "", commit: "", path: "" },
			errors: {},
			busy: false,
			problem: null,
			retry: false,
		};
		render();
		panel?.querySelector<HTMLInputElement>("#skill-repo")?.focus();
	};
	// Wide: by the title. A phone: in the tab's foot, across, in reach of the
	// thumb (the review's own foot, CMP-23); CSS shows one of the two.
	const install = button("Instalar skill…", "btn sm primary skill-install-head", startInstall);
	install.disabled = stopped;
	const head = el("div", "agent-disk-head");
	fillHead(
		head,
		`Skills de @${a.name}`,
		[],
		{ at: s.readAt, reload: () => void load(a.name), busy: s.list.state === "loading" },
		install,
	);
	const foot = el("div", "skill-actions skill-install-foot");
	const install2 = button("Instalar skill…", "btn primary", startInstall);
	install2.disabled = stopped;
	foot.append(install2);
	const note = el(
		"p",
		"agent-disk-note",
		"Se leen cada vez que se usan: un cambio vale desde el próximo mensaje.",
	);
	const out: HTMLElement[] = [head, note, ...strip];
	const l = s.list;
	if (l.state === "error") {
		if (l.err.code !== "session-not-running")
			out.push(
				stateBox(
					"error",
					{
						title: "No se pudieron leer las skills",
						text: readFailText(l.err),
						detail: l.err.message,
					},
					retryButton(() => void load(a.name)),
				),
			);
		return out;
	}
	const skills = l.state === "ready" ? l.skills : l.state === "loading" ? l.prev : null;
	if (!skills) {
		out.push(stateBox("loading", "Leyendo…"));
		return out;
	}
	const body = el("div", "skill-groups");
	if (l.state === "loading") body.setAttribute("aria-busy", "true");
	for (const g of GROUPS) {
		const section = el("section", "skill-group");
		const h = el("h4", "skill-group-title");
		h.append(g.title(a), el("span", "skill-group-where", ` · ${g.where}`));
		section.append(h);
		const mine = skills.filter((x) => x.origin === g.origin);
		if (mine.length === 0) section.append(el("p", "skill-none", "Ninguna"));
		else {
			const ul = el("ul", "skill-list");
			for (const sk of mine) ul.append(skillRow(a, sk));
			section.append(ul);
		}
		body.append(section);
	}
	out.push(body, foot);
	return out;
}

function originText(a: AcpAgentInfo, sk: AgentSkill): string {
	if (sk.origin === "shared")
		return a.skills?.hash ? `runtime ${a.skills.hash.slice(0, 7)}` : "runtime";
	if (sk.origin === "project") return "repo";
	const src = sk.source;
	if (src?.repo && src.commit) {
		const repo = src.repo.replace(/^https:\/\/github\.com\//, "");
		return `${repo} @ ${src.commit.slice(0, 7)}${src.onBranch === null ? " · sin verificar" : ""}`;
	}
	return "a mano";
}

function firstLine(text: string): string {
	return (
		text
			.split("\n")
			.find((l) => l.trim() !== "")
			?.trim() ?? ""
	);
}

function skillRow(a: AcpAgentInfo, sk: AgentSkill): HTMLElement {
	const li = el("li", "skill-row");
	const open = el("button", "skill-row-main");
	open.type = "button";
	open.dataset.skill = `${sk.origin}:${sk.name}`;
	const marks: string[] = [];
	if (sk.disableModelInvocation) marks.push("no se invoca sola");
	if (sk.hasScripts) marks.push("trae scripts");
	if (sk.symlink) marks.push("enlace");
	const desc = firstLine(sk.description);
	const name = el("span", "skill-name skill-mono", sk.name);
	const descEl = el("span", "skill-desc", desc || "Sin descripción");
	if (sk.description) descEl.title = sk.description;
	// «trae scripts» in the review's warn tone (CMP-23); the word says it too (COL-3).
	const meta = el("span", "skill-meta", originText(a, sk));
	for (const m of marks) {
		meta.append(" · ");
		meta.append(m === "trae scripts" ? el("span", "skill-mark-warn", m) : m);
	}
	open.append(name, descEl, meta);
	open.addEventListener("click", () => void openShow(a.name, sk));
	const more = button("", "btn sm btn-icon skill-more", () => {
		const items = [{ id: "show", label: "Ver" }];
		if (sk.origin === "project") items.push({ id: "files", label: "Abrir en Files ›" });
		const remove =
			sk.origin === "own"
				? { id: "remove", label: "Quitar…", kind: "danger" as const, sepBefore: true }
				: sk.origin === "shared"
					? {
							id: "remove",
							label: "Quitar…",
							kind: "danger" as const,
							sepBefore: true,
							enabled: false,
							reason: "Llega con Shared Terminal",
						}
					: null;
		openActionMenu({
			title: sk.name,
			opener: more,
			anchor: more,
			anchorAlign: "end",
			items: remove ? [...items, remove] : items,
			onPick: (id) => {
				if (id === "show") void openShow(a.name, sk);
				else if (id === "files") openInFiles(a, sk);
				else if (id === "remove") void removeSkill(a, sk);
			},
		});
	});
	more.setAttribute("aria-label", `Acciones de ${sk.name}`);
	more.append(fileIcon("more"));
	li.append(open, more);
	return li;
}

function openInFiles(a: AcpAgentInfo, sk: AgentSkill): void {
	window.location.hash = routeHash({
		sessionId: a.sessionId,
		view: "files",
		detail: `.claude/skills/${sk.name}/SKILL.md`,
	});
}

async function removeSkill(a: AcpAgentInfo, sk: AgentSkill): Promise<void> {
	const ok = await confirmDialog({
		title: `Quitar ${sk.name} de @${a.name}`,
		message: `Se borra ~/.claude/skills/${sk.name}. @${a.name} deja de verla desde su próximo mensaje.`,
		confirmLabel: "Quitar",
		cancelLabel: "Cancelar",
		danger: true,
		onConfirm: async () => {
			try {
				await acpRemoveSkill(a.name, sk.name);
				return null;
			} catch (err) {
				const e = diskError(err);
				if (e.code === "skill-not-found") return null; // already gone: what the person wanted
				if (e.code === "shared") return "Llega con Shared Terminal: no se quita.";
				if (e.code === "session-not-running")
					return "La sesión está detenida: ponela en marcha primero.";
				return "No se pudo quitar. Reintentá en unos segundos.";
			}
		},
	});
	if (!ok) return;
	showToast(`${sk.name} quitada de @${a.name}`);
	void load(a.name);
}

// ── «Ver» ───────────────────────────────────────────────────────────────────

async function openShow(name: string, sk: AgentSkill): Promise<void> {
	const s = stateOf(name);
	const v: View = { kind: "show", skill: sk, data: null, err: null };
	s.view = v;
	render();
	panel?.querySelector<HTMLElement>(".skill-back")?.focus();
	try {
		v.data = await acpShowSkill(name, sk.name, sk.origin);
	} catch (err) {
		v.err = diskError(err);
	}
	if (s.view === v && agent?.name === name) render();
}

function backButton(s: AgentState, focusSkill: string | null): HTMLElement {
	return button(
		"‹ Skills",
		"btn sm skill-back",
		() => {
			s.view = { kind: "list" };
			s.focusSkill = focusSkill;
			render();
		},
		"Volver a la lista de skills",
	);
}

function showView(a: AcpAgentInfo, s: AgentState, v: Extract<View, { kind: "show" }>): HTMLElement {
	const box = el("div", "skill-show");
	const head = el("div", "agent-disk-head");
	const title = el("h3", "agent-disk-title");
	title.append(el("span", "skill-name skill-mono", v.skill.name));
	head.append(backButton(s, `${v.skill.origin}:${v.skill.name}`), title);
	box.append(head, el("p", "agent-disk-note", originText(a, v.skill)));
	if (v.err) {
		box.append(
			stateBox(
				"error",
				{
					title: "No se pudo leer la skill",
					text:
						v.err.code === "skill-not-found"
							? "Ya no está en el disco del agente."
							: readFailText(v.err),
					detail: v.err.message,
				},
				retryButton(() => void openShow(a.name, v.skill)),
			),
		);
		return box;
	}
	if (!v.data) {
		box.append(stateBox("loading", "Leyendo…"));
		return box;
	}
	const md = el("div", "skill-md files-preview-scroll markdown");
	if (v.data.skillMd === null) md.append(el("p", "skill-none", "No tiene SKILL.md."));
	else md.append(renderMarkdown(v.data.skillMd));
	box.append(md);
	if (v.data.skillMdTruncated)
		box.append(el("p", "agent-disk-note", "Se muestra solo el principio de SKILL.md."));
	box.append(fileList(v.data.files, v.data.filesTruncated === true));
	return box;
}

/**
 * A path that breaks after its «/», never inside a name («snapshot.m / js»):
 * a <wbr> after each slash; CSS breaks a name only when it alone is wider.
 */
function pathEl(cls: string, path: string): HTMLElement {
	const span = el("span", cls);
	path.split("/").forEach((part, i, all) => {
		span.append(i < all.length - 1 ? `${part}/` : part);
		if (i < all.length - 1) span.append(el("wbr"));
	});
	return span;
}

function fileList(
	files: Array<{ path: string; size: number; script?: boolean }>,
	truncated: boolean,
): HTMLElement {
	const total = files.reduce((n, f) => n + f.size, 0);
	const wrap = el("div", "skill-files");
	wrap.append(
		el(
			"h4",
			"skill-group-title",
			`Archivos (${files.length}${truncated ? "+" : ""} · ${formatBytes(total)})`,
		),
	);
	const ul = el("ul", "skill-file-list");
	for (const f of files) {
		const li = el("li", "skill-file");
		li.append(pathEl("skill-file-path skill-mono", f.path));
		const meta = [formatBytes(f.size)];
		if (f.script) meta.push("script");
		li.append(el("span", "skill-file-meta", meta.join(" · ")));
		ul.append(li);
	}
	wrap.append(ul);
	return wrap;
}

// ── «Instalar skill…», paso 1: el origen ────────────────────────────────────

function validate(f: Form): FieldErrors {
	const e: FieldErrors = {};
	const m = REPO_RE.exec(f.repo.trim());
	if (!m || m[2]!.toLowerCase().endsWith(".git") || m[2] === "." || m[2] === "..")
		e.repo = "Tiene que ser https://github.com/<dueño>/<repositorio>, sin .git ni / al final.";
	if (!COMMIT_RE.test(f.commit.trim()))
		e.commit = "Un commit completo (40 caracteres), no una rama: las ramas cambian.";
	const p = f.path.trim().replace(/^\/+|\/+$/g, "");
	if (p !== "" && p.split("/").some((seg) => !SEGMENT_RE.test(seg) || seg === "." || seg === ".."))
		e.path = "Una carpeta del repositorio, con / entre sus partes y sin «..».";
	return e;
}

function clean(f: Form): Form {
	return {
		repo: f.repo.trim(),
		commit: f.commit.trim().toLowerCase(),
		path: f.path.trim().replace(/^\/+|\/+$/g, ""),
	};
}

function field(
	id: string,
	label: string,
	value: string,
	onInput: (v: string) => void,
	error: string | undefined,
	opts: { placeholder?: string; hint?: string; mono?: boolean },
): HTMLElement {
	const wrap = el("div", "skill-field");
	const lab = el("label", "skill-field-label", label);
	lab.htmlFor = id;
	const input = el("input", `input${opts.mono ? " skill-mono" : ""}`);
	input.id = id;
	input.type = "text";
	input.value = value;
	input.autocomplete = "off";
	input.spellcheck = false;
	input.setAttribute("autocapitalize", "off");
	if (opts.placeholder) input.placeholder = opts.placeholder;
	input.addEventListener("input", () => onInput(input.value));
	wrap.append(lab, input);
	const described: string[] = [];
	if (opts.hint) {
		const h = el("p", "skill-field-hint", opts.hint);
		h.id = `${id}-hint`;
		described.push(h.id);
		wrap.append(h);
	}
	if (error) {
		const e = el("p", "acp-set-error", error);
		e.id = `${id}-error`;
		described.push(e.id);
		input.setAttribute("aria-invalid", "true");
		wrap.append(e);
	}
	if (described.length) input.setAttribute("aria-describedby", described.join(" "));
	return wrap;
}

function formView(
	a: AcpAgentInfo,
	s: AgentState,
	v: Extract<View, { kind: "form" }>,
	stopped: boolean,
): HTMLElement {
	const box = el("form", "skill-step");
	box.noValidate = true;
	const head = el("div", "agent-disk-head");
	head.append(el("h3", "agent-disk-title", `Instalar una skill en @${a.name}`));
	box.append(
		head,
		el(
			"p",
			"agent-disk-note",
			"Paso 1 de 2 · Origen. Se descarga ese commit exacto; nada se instala hasta que lo revises.",
		),
	);
	const set = (k: keyof Form) => (val: string) => {
		v.form[k] = val;
		if (v.errors[k]) {
			delete v.errors[k];
			const input = box.querySelector<HTMLInputElement>(`#skill-${k}`);
			input?.removeAttribute("aria-invalid");
			box.querySelector(`#skill-${k}-error`)?.remove();
		}
	};
	box.append(
		field("skill-repo", "Repositorio", v.form.repo, set("repo"), v.errors.repo, {
			placeholder: "https://github.com/<dueño>/<repositorio>",
			mono: true,
		}),
		field("skill-commit", "Commit", v.form.commit, set("commit"), v.errors.commit, {
			placeholder: "40 caracteres hexadecimales",
			hint: v.errors.commit
				? undefined
				: "Un commit completo (40 caracteres), no una rama: las ramas cambian.",
			mono: true,
		}),
		field("skill-path", "Carpeta", v.form.path, set("path"), v.errors.path, {
			placeholder: "skills/unslop",
			hint: "Por ejemplo skills/unslop. El nombre de la skill es la última parte; vacía, la raíz del repositorio.",
			mono: true,
		}),
	);
	const problem = el("div", "skill-problem");
	problem.setAttribute("role", "alert");
	if (v.problem) {
		problem.append(el("p", undefined, v.problem));
		if (v.retry) problem.append(button("Reintentar", "btn sm", () => void review(a.name, v)));
	}
	box.append(problem);
	const bar = el("div", "skill-actions");
	const cancel = button("Cancelar", "btn sm", () => {
		s.view = { kind: "list" };
		render();
		// The «Instalar skill…» on screen (by the title, or the phone's foot).
		const back = [
			...(panel?.querySelectorAll<HTMLElement>(".skill-install-head, .skill-install-foot .btn") ??
				[]),
		].find((b) => b.offsetParent !== null);
		back?.focus();
	});
	const go = el("button", "btn sm primary", v.busy ? "Descargando el commit…" : "Revisar");
	go.type = "submit";
	go.disabled = v.busy || stopped;
	go.setAttribute("aria-busy", String(v.busy));
	bar.append(cancel, go);
	box.append(bar);
	box.addEventListener("submit", (e) => {
		e.preventDefault();
		void review(a.name, v);
	});
	return box;
}

/** Words for what the review or the install answered (never the server's code on screen). */
function installProblem(
	e: DiskError,
	name: string,
): { text: string; retry: boolean; field?: keyof Form } {
	switch (e.code) {
		case "reserved-name":
			return {
				text: "Ese nombre es de una skill que llega con Shared Terminal.",
				retry: false,
				field: "path",
			};
		case "not-in-repo":
			return {
				text: "Ese commit no está en ninguna rama ni tag del repositorio: puede venir de un fork.",
				retry: false,
			};
		case "invalid-repo":
			return { text: "", retry: false, field: "repo" };
		case "invalid-commit":
			return { text: "", retry: false, field: "commit" };
		case "invalid-path":
		case "invalid-name":
		case "bad-name":
			return { text: "", retry: false, field: "path" };
		case "not-found":
			return { text: "No se encontró esa carpeta en ese commit.", retry: false };
		case "download-failed":
			return { text: "No se pudo descargar el repositorio.", retry: true };
		case "no-skill-md":
			return { text: "La carpeta no tiene SKILL.md.", retry: false };
		case "symlink":
			return { text: "La carpeta tiene un enlace simbólico: no se instala.", retry: false };
		case "submodule":
			return { text: "La carpeta tiene un submódulo: no se instala.", retry: false };
		case "too-many-files":
			return { text: "La carpeta tiene más de 300 archivos: no se instala.", retry: false };
		case "too-large":
			return {
				text: "Es muy grande: un archivo pasa de 2 MiB o el total de 10 MiB.",
				retry: false,
			};
		case "exists":
			return {
				text: `@${name} ya tiene una skill con ese nombre. Quitala antes; no se pisa.`,
				retry: false,
			};
		case "runs-commands":
			return {
				text: "Su SKILL.md ejecuta comandos al cargarse: no se puede instalar solo el texto.",
				retry: false,
			};
		case "busy":
			return {
				text: `Ya hay una instalación en curso en @${name}. Esperá que termine.`,
				retry: true,
			};
		case "unavailable":
			return { text: "La carpeta de skills del agente no está disponible.", retry: false };
		default:
			return { text: readFailText(e), retry: true };
	}
}

const FIELD_ERROR: Record<keyof Form, string> = {
	repo: "Tiene que ser https://github.com/<dueño>/<repositorio>, sin .git ni / al final.",
	commit: "Un commit completo (40 caracteres), no una rama: las ramas cambian.",
	path: "Una carpeta del repositorio, con / entre sus partes y sin «..».",
};

async function review(name: string, v: Extract<View, { kind: "form" }>): Promise<void> {
	const s = stateOf(name);
	if (v.busy) return;
	v.errors = validate(v.form);
	v.problem = null;
	const first = (["repo", "commit", "path"] as const).find((k) => v.errors[k]);
	if (first) {
		render();
		panel?.querySelector<HTMLInputElement>(`#skill-${first}`)?.focus();
		return;
	}
	const form = clean(v.form);
	v.busy = true;
	render();
	try {
		const r = await acpInstallSkill(name, { ...form, include: "text", dryRun: true });
		if (s.view !== v) return;
		s.view = {
			kind: "review",
			form,
			review: r,
			// Nothing executable to set apart ⇒ the whole skill (a LICENSE.txt, a
			// .json are part of it); with scripts, the safe choice by default.
			// runsCommands puts SKILL.md among the scripts, so it never lands here.
			include: r.scripts.length === 0 ? "all" : r.runsCommands ? null : "text",
			busy: false,
			problem: null,
		};
		render();
		panel?.querySelector<HTMLElement>(".skill-review-title")?.focus();
	} catch (err) {
		if (s.view !== v) return;
		v.busy = false;
		const e = diskError(err);
		if (e.code === "session-not-running") {
			s.list = { state: "error", err: e };
			render();
			return;
		}
		const p = installProblem(e, name);
		if (p.field) v.errors[p.field] = p.text || FIELD_ERROR[p.field];
		else {
			v.problem = p.text;
			v.retry = p.retry;
		}
		render();
		if (p.field) panel?.querySelector<HTMLInputElement>(`#skill-${p.field}`)?.focus();
	}
}

// ── Paso 2: la revisión ─────────────────────────────────────────────────────

function reviewView(
	a: AcpAgentInfo,
	s: AgentState,
	v: Extract<View, { kind: "review" }>,
	stopped: boolean,
): HTMLElement {
	const r = v.review;
	const box = el("div", "skill-step skill-review");
	const repo = v.form.repo.replace(/^https:\/\/github\.com\//, "");
	const title = el("h3", "agent-disk-title skill-review-title");
	title.tabIndex = -1;
	title.append(el("span", "skill-name skill-mono", r.name));
	title.append(
		el(
			"span",
			"skill-review-src skill-mono",
			` · ${repo} @ ${v.form.commit.slice(0, 7)}${v.form.path ? ` · ${v.form.path}` : ""}`,
		),
	);
	box.append(title, el("p", "agent-disk-note", "Paso 2 de 2 · Revisión. Nada se instaló todavía."));
	if (r.disableModelInvocation)
		box.append(
			el("p", "skill-review-line", `No se invoca sola: @${a.name} la usa solo si se lo pedís.`),
		);
	if (r.exists)
		box.append(
			el("p", "skill-warn", `@${a.name} ya tiene una skill ${r.name}. Quitala antes; no se pisa.`),
		);
	// Where the commit comes from (GitHub serves a fork's commit under the original's name).
	if (r.onBranch === false)
		box.append(
			el(
				"p",
				"skill-warn",
				`Ese commit no está en ninguna rama ni tag de ${repo}: puede venir de un fork. No se instala.`,
			),
		);
	else if (r.onBranch === null)
		box.append(el("p", "skill-warn", `No se pudo comprobar que el commit sea de ${repo}.`));
	const md = el("div", "skill-md files-preview-scroll markdown");
	md.setAttribute("tabindex", "0");
	md.setAttribute("aria-label", "SKILL.md");
	md.append(renderMarkdown(r.skillMd));
	box.append(el("h4", "skill-group-title", "SKILL.md"), md);
	if (r.skillMdTruncated)
		box.append(el("p", "agent-disk-note", "Se muestra solo el principio de SKILL.md."));
	const n = r.scripts.length;
	// The scripts are said before the files' list, not under it: on a phone
	// the list scrolls and the sticky foot covered a warning placed after it.
	if (n > 0) {
		const warn = el("div", "skill-warn");
		const line = el("p", undefined, `⚠ Trae ${n} ${n === 1 ? "script" : "scripts"}: `);
		r.scripts.forEach((path, i) => {
			if (i > 0) line.append(", ");
			const code = el("code", "skill-mono");
			code.append(pathEl("", path));
			line.append(code);
		});
		warn.append(line);
		box.append(warn);
	}
	box.append(fileList(r.files, false));
	if (n > 0) {
		const fs = el("fieldset", "skill-choice");
		fs.append(el("legend", undefined, "Qué instalar"));
		const opt = (
			value: "text" | "all",
			label: string,
			disabled: string | null,
			note: string | null = null,
		): HTMLElement => {
			const lab = el("label", "skill-radio");
			const input = el("input");
			input.type = "radio";
			input.name = "skill-include";
			input.value = value;
			input.checked = v.include === value;
			input.disabled = disabled !== null || v.busy;
			input.addEventListener("change", () => {
				v.include = value;
				v.problem = null;
				render();
				panel
					?.querySelector<HTMLInputElement>(`input[name="skill-include"][value="${value}"]`)
					?.focus();
			});
			lab.append(input, el("span", undefined, label));
			const why = disabled ?? note;
			if (why) {
				const line = el("span", "skill-radio-why", why);
				line.id = `skill-include-${value}-why`;
				input.setAttribute("aria-describedby", line.id);
				lab.append(line);
			}
			return lab;
		};
		fs.append(
			opt(
				"text",
				"Solo el texto: SKILL.md y los archivos .md e imágenes",
				r.runsCommands
					? "Su SKILL.md ejecuta comandos al cargarse: no hay una versión solo texto."
					: null,
				leftOut(r.files),
			),
			opt("all", `Todo, incluidos ${n === 1 ? "el script" : `los ${n} scripts`}`, null),
		);
		box.append(fs);
	}
	const problem = el("div", "skill-problem");
	problem.setAttribute("role", "alert");
	if (v.problem) problem.append(el("p", undefined, v.problem));
	box.append(problem);
	box.append(el("p", "skill-foot", "Esta pantalla no instala hooks ni subagentes."));
	const bar = el("div", "skill-actions");
	const back = button("Volver", "btn sm", () => {
		s.view = {
			kind: "form",
			form: { ...v.form },
			errors: {},
			busy: false,
			problem: null,
			retry: false,
		};
		render();
		panel?.querySelector<HTMLInputElement>("#skill-repo")?.focus();
	});
	back.disabled = v.busy;
	const withScripts = n > 0 && v.include === "all";
	const go = button(
		v.busy
			? "Instalando…"
			: withScripts
				? `Instalar ${r.name} con scripts…`
				: `Instalar ${r.name} en @${a.name}`,
		"btn sm primary",
		() => void install(a, s, v),
	);
	go.disabled = v.busy || stopped || r.exists || r.onBranch === false || v.include === null;
	go.setAttribute("aria-busy", String(v.busy));
	bar.append(back, go);
	box.append(bar);
	return box;
}

const LEFT_OUT_SHOWN = 5;

/** What «Solo el texto» does not install (the backend's own `text` mark), by name. */
function leftOut(files: SkillReview["files"]): string | null {
	const out = files.filter((f) => !f.text).map((f) => f.path);
	if (out.length === 0) return null;
	const shown = out.slice(0, LEFT_OUT_SHOWN).join(", ");
	const more = out.length - LEFT_OUT_SHOWN;
	return `No se instalan: ${shown}${more > 0 ? ` y ${more} más` : ""}.`;
}

async function install(
	a: AcpAgentInfo,
	s: AgentState,
	v: Extract<View, { kind: "review" }>,
): Promise<void> {
	if (v.busy || v.include === null) return;
	const r = v.review;
	if (v.include === "all" && r.scripts.length > 0) {
		const ok = await confirmDialog({
			title: `Instalar ${r.name} con scripts`,
			message: `@${a.name} va a poder ejecutar ${r.scripts.length === 1 ? "este script" : `estos ${r.scripts.length} scripts`}, con sus permisos dentro de su sesión. Revisalos antes:`,
			codeList: r.scripts,
			confirmLabel: "Instalar con scripts",
			cancelLabel: "Cancelar",
			cautious: true,
			requireText: {
				expected: r.name,
				label: ["Escribí ", el("code", undefined, r.name), " para confirmar"],
			},
		});
		if (!ok || s.view !== v) return;
	}
	v.busy = true;
	v.problem = null;
	render();
	try {
		await acpInstallSkill(a.name, { ...v.form, include: v.include });
		if (s.view !== v) return;
		s.view = { kind: "list" };
		s.focusSkill = `own:${r.name}`;
		showToast(`${r.name} instalada en @${a.name}`);
		await load(a.name);
	} catch (err) {
		if (s.view !== v) return;
		const e = diskError(err);
		// No answer, or one that proves nothing (a timeout): the disk decides.
		if (e.status === 0 || e.status >= 500) {
			await load(a.name);
			const l = s.list;
			const there =
				l.state === "ready" &&
				l.skills.some(
					(x) => x.origin === "own" && x.name === r.name && x.source?.commit === v.form.commit,
				);
			if (there && s.view === v) {
				s.view = { kind: "list" };
				s.focusSkill = `own:${r.name}`;
				showToast(`${r.name} instalada en @${a.name}`);
				render();
				return;
			}
			if (s.view !== v) return;
		}
		v.busy = false;
		if (e.code === "exists") v.review = { ...r, exists: true };
		else v.problem = installProblem(e, a.name).text || readFailText(e);
		render();
	}
}
