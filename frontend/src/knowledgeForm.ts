// knowledgeForm.ts — the ONE knowledge form (Etapa 6, #527, ux-detalle §1.4,
// CMP-25): «Entrada nueva», «Editar», «Reemplazar…» and «Guardar como
// conocimiento…» (§2) are this dialog with different defaults — never two
// look-alike forms. A card of 40rem; a full-screen sheet at ≤ 600 px.
//
// What was typed is never lost (PRF-2): a server error keeps the dialog and
// the text; a stale edit offers «Copiar lo mío» and «Cargar la versión actual»
// (which asks first). Similar entries (409 `similar`) keep the dialog open
// with a choice nobody made for the person: none is preselected.

import {
	acpKnowledgeCreate,
	acpKnowledgeEdit,
	acpKnowledgeShow,
	type KnowledgeCategory,
	type KnowledgeDetail,
	type KnowledgeEntry,
	type KnowledgeInput,
	type KnowledgeSimilar,
	type KnowledgeSourceKind,
} from "./api.js";
import { autoGrow } from "./autoGrow.js";
import { copyText } from "./clipboard.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToastEx } from "./components/toast.js";
import { libraryDate } from "./format.js";
import {
	authorText,
	bytesCounter,
	CATEGORIES,
	CATEGORY_WORD,
	STATE_TONE,
	STATE_WORD,
	TEXT_MAX_BYTES,
	TITLE_MAX,
	utf8Bytes,
} from "./knowledgeModel.js";
import { projectName } from "./projectDirectory.js";
import { el, errorText } from "./ui.js";

export type KnowledgeFormMode =
	| { kind: "new"; projectId: string }
	| { kind: "edit"; entry: KnowledgeDetail }
	| { kind: "supersede"; entry: KnowledgeDetail }
	/** «Guardar como conocimiento…» (§2): the message's project, its fixed source. */
	| {
			kind: "message";
			projectId: string;
			messageId: number;
			title: string;
			text: string;
			/** «Fuente: mensaje de @arq en «tema», 14 dic 10:15». */
			sourceLine: string;
	  };

export interface KnowledgeFormOptions {
	mode: KnowledgeFormMode;
	opener: Element | null;
	/** After a save, with what the server kept. */
	onSaved?: (k: KnowledgeEntry) => void;
}

const SOURCE_KINDS: Array<[KnowledgeSourceKind, string]> = [
	["none", "Ninguna"],
	["task", "Tarea"],
	["pr", "PR"],
	["file", "Archivo del repo"],
	["url", "URL"],
];

const GLOBAL_NOTE = "Es global: el cambio vale para los agentes de todos tus proyectos.";

let seq = 0;

export function openKnowledgeForm(o: KnowledgeFormOptions): void {
	const id = `kf-${++seq}`;
	const m = o.mode;
	const entry = m.kind === "edit" || m.kind === "supersede" ? m.entry : null;
	const projectId = m.kind === "new" || m.kind === "message" ? m.projectId : entry?.projectId;

	const root = el("div", "modal kf");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card dialog-card kf-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", `${id}-title`);
	const header = el("div", "modal-header");
	const h2 = el(
		"h2",
		undefined,
		m.kind === "new"
			? "Entrada nueva"
			: m.kind === "edit"
				? `Editar «${m.entry.title}»`
				: m.kind === "supersede"
					? `Reemplazar «${m.entry.title}»`
					: "Guardar como conocimiento",
	);
	h2.id = `${id}-title`;
	const x = el("button", "modal-close", "×");
	x.type = "button";
	x.setAttribute("aria-label", "Cerrar");
	x.setAttribute("data-close-modal", "");
	header.append(h2, x);

	const form = el("form", "dialog-form kf-form");
	form.noValidate = true;
	const body = el("div", "kf-body");

	// A stale edit's panel (above the form, role=alert).
	const stalePanel = el("div", "kf-stale");
	stalePanel.setAttribute("role", "alert");
	stalePanel.hidden = true;

	const errEl = (suffix: string) => {
		const e = el("span", "kf-field-error");
		e.id = `${id}-${suffix}-err`;
		return e;
	};
	const field = (label: string, control: HTMLElement, ...extra: HTMLElement[]) => {
		const f = el("label", "modal-field kf-field");
		f.append(el("span", undefined, label), control, ...extra);
		return f;
	};

	const title = el("input");
	title.type = "text";
	title.autocomplete = "off";
	title.maxLength = TITLE_MAX;
	title.value =
		m.kind === "message"
			? m.title
			: m.kind === "edit" || m.kind === "supersede"
				? m.entry.title
				: "";
	const titleErr = errEl("title");
	title.setAttribute("aria-describedby", titleErr.id);

	// Starts at four lines and grows with its text up to the cap (ux-detalle
	// §1.4): an empty one tall enough to push Categoría, Ámbito and Fuente
	// below the fold hid their errors (#529).
	const text = el("textarea", "kf-text");
	text.rows = 4;
	const fitText = autoGrow(text);
	text.value =
		m.kind === "message" ? m.text : m.kind === "edit" || m.kind === "supersede" ? m.entry.text : "";
	const counter = el("span", "kf-count");
	counter.setAttribute("aria-live", "polite");
	const textErr = errEl("text");
	const tip = el("span", "kf-tip", "Lo que ya está en el repo, mejor como enlace a la fuente.");
	tip.id = `${id}-tip`;
	text.setAttribute("aria-describedby", `${textErr.id} ${tip.id}`);

	const category = el("select");
	const pick = el("option", undefined, "Elegí una");
	pick.value = "";
	category.append(pick);
	for (const c of CATEGORIES) {
		const opt = el("option", undefined, cap(CATEGORY_WORD[c]));
		opt.value = c;
		category.append(opt);
	}
	category.value = entry?.category ?? "";
	const categoryErr = errEl("category");
	category.setAttribute("aria-describedby", categoryErr.id);

	body.append(
		stalePanel,
		field("Título", title, titleErr),
		field("Texto", text, tip, counter, textErr),
		field("Categoría", category, categoryErr),
	);

	// Ámbito: radios when creating; text when editing (it does not change) or
	// from a message (only its project, 4.2).
	const pname = projectId ? (projectName(projectId) ?? "este proyecto") : "";
	let scopeGlobal: HTMLInputElement | null = null;
	if (m.kind === "new" || m.kind === "supersede") {
		const fs = el("fieldset", "kf-scope");
		fs.append(el("legend", undefined, "Ámbito"));
		const radio = (value: string, label: string, checked: boolean) => {
			const l = el("label", "kf-radio");
			const r = el("input");
			r.type = "radio";
			r.name = `${id}-scope`;
			r.value = value;
			r.checked = checked;
			l.append(r, el("span", undefined, label));
			fs.append(l);
			return r;
		};
		const isGlobal = m.kind === "supersede" && m.entry.scope === "global";
		radio("project", `Este proyecto: la leen los agentes de ${pname}.`, !isGlobal);
		scopeGlobal = radio("global", "Global: lo leen los agentes de todos tus proyectos.", isGlobal);
		body.append(fs);
	} else if (m.kind === "edit")
		body.append(
			el(
				"p",
				"kf-line",
				m.entry.scope === "global"
					? "Ámbito: global, lo leen los agentes de todos tus proyectos."
					: `Ámbito: ${pname}.`,
			),
		);
	else
		body.append(
			el("p", "kf-line", `Se guarda en ${pname}. Lo global se escribe a mano desde Conocimiento.`),
		);

	// Fuente: a select and its field; fixed from a message.
	const sourceKind = el("select");
	const sourceRef = el("input", "kf-source-ref");
	sourceRef.type = "text";
	sourceRef.autocomplete = "off";
	const sourceErr = errEl("source");
	sourceRef.setAttribute("aria-describedby", sourceErr.id);
	const sourceRefLabel = el("label", "modal-field kf-field");
	const sourceRefName = el("span");
	sourceRefLabel.append(sourceRefName, sourceRef, sourceErr);
	if (m.kind === "message") body.append(el("p", "kf-line", m.sourceLine));
	else {
		for (const [v, label] of SOURCE_KINDS) {
			const opt = el("option", undefined, label);
			opt.value = v;
			sourceKind.append(opt);
		}
		const src = m.kind === "edit" ? m.entry.source : null;
		// A message is a source only «Guardar como conocimiento…» sets: kept as it is.
		if (src?.kind === "message") {
			const opt = el("option", undefined, `Mensaje #${src.ref ?? ""}`);
			opt.value = "message";
			sourceKind.append(opt);
		}
		sourceKind.value = src?.kind ?? "none";
		sourceRef.value = src?.ref ?? "";
		body.append(field("Fuente", sourceKind), sourceRefLabel);
	}

	// Similar entries (spec 5): radios, none chosen.
	const similarBox = el("div", "kf-similar");
	similarBox.setAttribute("role", "group");
	similarBox.setAttribute("aria-labelledby", `${id}-similar-title`);
	similarBox.hidden = true;
	const similarStatus = el("p", "visually-hidden");
	similarStatus.setAttribute("role", "status");

	const globalNote = el("p", "kf-line", GLOBAL_NOTE);
	globalNote.hidden = !(entry && entry.scope === "global" && m.kind !== "new");
	const status = el("p", "kf-status");
	status.setAttribute("role", "alert");
	const footLine = el(
		"p",
		"kf-foot-line",
		m.kind === "message"
			? "Los agentes no leen tus guardados; esto sí. El conocimiento informa; no autoriza."
			: "El conocimiento informa; no autoriza. Para permitirle algo a un agente, escribilo en sus instrucciones.",
	);
	// The line closes the body and scrolls with it: fixed, it took ~90 px of
	// a phone and hid Ámbito and Fuente under it (#529). Only the buttons stay.
	body.append(similarBox, similarStatus, globalNote, status, footLine);

	const foot = el("div", "modal-actions");
	const cancel = el("button", "dialog-cancel", "Cancelar");
	cancel.type = "button";
	cancel.setAttribute("data-close-modal", "");
	const save = el("button", "modal-primary-action");
	save.type = "submit";
	const saveWhy = el("span", "kf-why");
	saveWhy.id = `${id}-why`;
	foot.append(saveWhy, cancel, save);
	form.append(body, foot);
	card.append(header, form);
	root.append(backdrop, card);
	document.body.append(root);

	// ── State ──────────────────────────────────────────────────────────────
	let saving = false;
	let tried = false;
	let similar: KnowledgeSimilar[] | null = null;
	/** `distinct`, or the id it replaces; null: nothing chosen yet. */
	let similarChoice: "distinct" | number | null = null;
	let base = entry;
	let gone = false;
	const snapshot = () =>
		`${title.value}\n${text.value}\n${category.value}\n${sourceKind.value}\n${sourceRef.value}\n${scopeGlobal?.checked}`;
	const initial = snapshot();

	const refName: Record<KnowledgeSourceKind, string> = {
		none: "",
		message: "",
		task: "Número de tarea",
		pr: "Número de PR",
		file: "Ruta en el repo",
		url: "URL",
	};
	const problems = () => {
		const p: { title?: string; text?: string; category?: string; source?: string } = {};
		if (!title.value.trim()) p.title = "Escribile un título.";
		if (!text.value.trim()) p.text = "Escribí el texto.";
		if (!category.value) p.category = "Elegí una categoría.";
		const k = sourceKind.value as KnowledgeSourceKind;
		const ref = sourceRef.value.trim();
		if (m.kind !== "message" && k !== "none" && k !== "message") {
			if (!ref)
				p.source = `Escribí ${k === "file" ? "la ruta" : k === "url" ? "la URL" : "el número"}.`;
			else if ((k === "task" || k === "pr") && !/^\d+$/.test(ref.replace(/^#/, "")))
				p.source = "Tiene que ser un número.";
			else if (k === "url" && !/^https:\/\/\S+$/.test(ref))
				p.source = "Tiene que empezar con https://.";
			else if (k === "file" && (ref.startsWith("/") || ref.split("/").includes("..")))
				p.source = "Una ruta relativa al repo, sin «..».";
		}
		return p;
	};

	const tooBig = () => utf8Bytes(text.value) > TEXT_MAX_BYTES;
	const paint = (server?: { field?: "title" | "text" | "source"; text: string }) => {
		const p = tried ? problems() : {};
		const msg = (f: "title" | "text" | "source") => (server?.field === f ? server.text : "");
		const titleMsg = msg("title") || p.title || "";
		const textMsg = msg("text") || p.text || "";
		const sourceMsg = msg("source") || p.source || "";
		titleErr.textContent = titleMsg;
		textErr.textContent = textMsg;
		categoryErr.textContent = p.category ?? "";
		sourceErr.textContent = sourceMsg;
		title.setAttribute("aria-invalid", String(titleMsg !== ""));
		text.setAttribute("aria-invalid", String(textMsg !== "" || tooBig()));
		category.setAttribute("aria-invalid", String(Boolean(p.category)));
		sourceRef.setAttribute("aria-invalid", String(sourceMsg !== ""));
		const bytes = utf8Bytes(text.value);
		counter.textContent = tooBig()
			? `${bytesCounter(bytes)} · Supera 4 KB: resumilo o dejá la fuente como enlace.`
			: bytesCounter(bytes);
		counter.classList.toggle("is-over", tooBig());
		status.textContent = server && !server.field ? server.text : "";
		const k = sourceKind.value as KnowledgeSourceKind;
		sourceRefLabel.hidden = m.kind === "message" || k === "none" || k === "message";
		sourceRefName.textContent = refName[k] ?? "";
		sourceRef.classList.toggle("is-mono", k === "file");
		// Why «Guardar» cannot be used, said beside it (STA-5).
		const why = tooBig()
			? m.kind === "message"
				? "El mensaje supera 4 KB: resumilo."
				: "Supera 4 KB: resumilo."
			: similar && similarChoice === null
				? "Elegí una opción."
				: gone
					? "Esta entrada ya no existe."
					: "";
		saveWhy.textContent = why;
		save.textContent = saving
			? "Guardando…"
			: typeof similarChoice === "number"
				? "Guardar y reemplazar"
				: m.kind === "supersede"
					? "Reemplazar"
					: "Guardar";
		save.disabled = saving || why !== "";
		if (why) save.setAttribute("aria-describedby", saveWhy.id);
		else save.removeAttribute("aria-describedby");
		save.setAttribute("aria-busy", String(saving));
		for (const c of [title, text, category, sourceKind, sourceRef, cancel, x])
			(c as HTMLInputElement).disabled = saving;
		card.setAttribute("aria-busy", String(saving));
	};

	const showSimilar = (list: KnowledgeSimilar[]) => {
		similar = list;
		similarChoice = null;
		const h = el("p", "kf-similar-title", "Hay entradas parecidas. ¿Esta reemplaza a alguna?");
		h.id = `${id}-similar-title`;
		h.tabIndex = -1;
		const opts: HTMLElement[] = [];
		const radio = (value: string, label: Node[], extra?: HTMLElement) => {
			const row = el("div", "kf-similar-row");
			const l = el("label", "kf-radio");
			const r = el("input");
			r.type = "radio";
			r.name = `${id}-similar`;
			r.value = value;
			r.addEventListener("change", () => {
				similarChoice = value === "distinct" ? "distinct" : Number(value);
				paint();
			});
			const span = el("span");
			span.append(...label);
			l.append(r, span);
			row.append(l);
			if (extra) row.append(extra);
			opts.push(row);
		};
		for (const s of list) {
			const meta = el("span", "kf-similar-meta");
			meta.append(
				el("span", `chip bare tone-${STATE_TONE[s.state]}`, STATE_WORD[s.state]),
				` · ${authorText(s)} · ${libraryDate(s.updatedAt, false)}`,
			);
			const more = el("button", "acp-link kf-similar-more", "Ver ▾");
			more.type = "button";
			more.setAttribute("aria-expanded", "false");
			const excerpt = el("p", "kf-similar-excerpt", s.excerpt);
			excerpt.hidden = true;
			more.setAttribute("aria-label", `Ver «${s.title}»`);
			more.addEventListener("click", () => {
				excerpt.hidden = !excerpt.hidden;
				more.setAttribute("aria-expanded", String(!excerpt.hidden));
				more.textContent = excerpt.hidden ? "Ver ▾" : "Ocultar ▴";
			});
			const wrap = el("div", "kf-similar-extra");
			wrap.append(more, excerpt);
			radio(String(s.id), [document.createTextNode(`Reemplaza a «${s.title}» · `), meta], wrap);
		}
		radio("distinct", [document.createTextNode("Es distinta: guardarla igual")]);
		similarBox.replaceChildren(h, ...opts);
		similarBox.hidden = false;
		similarStatus.textContent =
			list.length === 1 ? "Hay 1 entrada parecida." : `Hay ${list.length} entradas parecidas.`;
		paint();
		h.focus();
	};

	const showStale = (now: KnowledgeEntry) => {
		const copy = el("button", "btn sm", "Copiar lo mío");
		copy.type = "button";
		copy.addEventListener("click", () => {
			void copyText(`${title.value}\n\n${text.value}`, copy).then((ok) =>
				showToastEx(
					ok ? { message: "Copiado." } : { message: "No se pudo copiar.", kind: "error" },
				),
			);
		});
		const load = el("button", "btn sm", "Cargar la versión actual");
		load.type = "button";
		load.addEventListener("click", () => {
			void confirmDialog({
				title: "¿Cargar la versión actual?",
				message: "Se reemplaza lo que escribiste por la versión actual.",
				confirmLabel: "Cargar",
				cautious: true,
			}).then(async (ok) => {
				if (!ok) return;
				try {
					const fresh = await acpKnowledgeShow(now.id);
					base = fresh;
					title.value = fresh.title;
					text.value = fresh.text;
					fitText();
					category.value = fresh.category;
					sourceKind.value = fresh.source.kind;
					sourceRef.value = fresh.source.ref ?? "";
					stalePanel.hidden = true;
					paint();
					title.focus();
				} catch {
					showToastEx({ message: "No se pudo leer la versión actual.", kind: "error" });
				}
			});
		});
		const actions = el("div", "kf-stale-actions");
		actions.append(copy, load);
		stalePanel.replaceChildren(
			el(
				"p",
				undefined,
				"Esta entrada cambió desde que la abriste (probablemente la editó un agente). Tus cambios siguen acá, sin guardar.",
			),
			actions,
		);
		stalePanel.hidden = false;
	};

	const source = (): KnowledgeInput["source"] => {
		if (m.kind === "message") return { kind: "message", ref: String(m.messageId) };
		const k = sourceKind.value as KnowledgeSourceKind;
		return k === "none"
			? { kind: "none" }
			: { kind: k, ref: sourceRef.value.trim().replace(/^#/, "") };
	};

	const submit = async () => {
		if (saving || save.disabled) return;
		tried = true;
		const p = problems();
		if (p.title || p.text || p.category || p.source) {
			paint();
			const first = p.title ? title : p.text ? text : p.category ? category : sourceRef;
			first.focus();
			// The field and its error in view, not only the focus (#529).
			(first.closest(".kf-field") ?? first).scrollIntoView({ block: "nearest" });
			return;
		}
		saving = true;
		paint();
		try {
			let saved: KnowledgeEntry;
			const content = {
				title: title.value.trim(),
				text: text.value,
				category: category.value as KnowledgeCategory,
				source: source(),
			};
			if (m.kind === "edit")
				saved = await acpKnowledgeEdit(m.entry.id, { version: base!.version, ...content });
			else {
				const global = scopeGlobal?.checked === true;
				const input: KnowledgeInput = {
					...content,
					...(global ? { scope: "global" as const } : { projectId: projectId! }),
				};
				if (m.kind === "supersede") {
					input.supersedes = m.entry.id;
					input.version = base!.version;
				} else if (typeof similarChoice === "number") {
					const choice = similarChoice;
					input.supersedes = choice;
					input.version = similar?.find((x) => x.id === choice)?.version;
				} else if (similarChoice === "distinct") input.distinct = true;
				saved = await acpKnowledgeCreate(input);
			}
			saving = false;
			dialog.close();
			o.onSaved?.(saved);
		} catch (err) {
			saving = false;
			const e = err as {
				status?: number;
				code?: string;
				body?: {
					secret?: string;
					similar?: KnowledgeSimilar[];
					knowledge?: KnowledgeEntry;
					field?: string;
				};
			};
			if (e.code === "similar" && e.body?.similar?.length) return showSimilar(e.body.similar);
			if (e.code === "stale" && e.body?.knowledge) {
				showStale(e.body.knowledge);
				return paint();
			}
			paint(serverError(e));
		}
	};

	const serverError = (e: {
		status?: number;
		code?: string;
		body?: { secret?: string; field?: string };
	}): { field?: "title" | "text" | "source"; text: string } => {
		if (e.code === "contains-secret")
			return {
				field: "text",
				text: `Tiene el valor del secreto ${e.body?.secret ?? ""}: sacalo antes de guardar.`,
			};
		if (e.code === "too-large")
			return e.body?.field === "title"
				? { field: "title", text: `Hasta ${TITLE_MAX} caracteres.` }
				: { field: "text", text: "Supera 4 KB: resumilo o dejá la fuente como enlace." };
		if (e.code === "task-not-found")
			return {
				field: "source",
				text: `No hay una tarea #${sourceRef.value.replace(/^#/, "")} en este proyecto.`,
			};
		if (e.code === "bad-source-ref") return { field: "source", text: "Esa fuente no es válida." };
		// Only the entry's own 404 means it is gone: the backend also answers
		// 404 for the message it cites and for the project.
		if (e.code === "not-found") {
			gone = true;
			return { text: "Esta entrada ya no existe. Lo que escribiste se puede copiar." };
		}
		if (e.code === "message-not-found")
			return {
				field: "source",
				text: `No hay un mensaje #${sourceRef.value.replace(/^#/, "")} que se pueda citar.`,
			};
		return {
			text: errorText(e, {
				failed: "No se pudo guardar",
				codes: {
					"project-not-found": "Este proyecto ya no existe.",
					archived: "El proyecto está archivado: su conocimiento se puede leer, no cambiar.",
					"not-live": "Esta entrada ya no está vigente: se reemplazó o se invalidó.",
				},
			}),
		};
	};

	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void submit();
	});
	for (const c of [title, text, category, sourceKind, sourceRef])
		c.addEventListener("input", () => paint());
	sourceKind.addEventListener("change", () => paint());
	text.addEventListener("keydown", (e) => {
		if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
		e.preventDefault();
		void submit();
	});

	let asking = false;
	const dialog = createDialog(root, {
		initialFocus: () => (title.value === "" ? title : text),
		canDismiss: () => {
			if (saving) return false;
			if (snapshot() === initial) return true;
			if (!asking) {
				asking = true;
				void confirmDialog({
					title: "¿Descartar lo que escribiste?",
					confirmLabel: "Descartar",
					danger: true,
				})
					.catch(() => false)
					.then((ok) => {
						asking = false;
						if (ok) dialog.close();
					});
			}
			return false;
		},
		onClose: () => root.remove(),
	});
	paint();
	dialog.open(o.opener ?? document.activeElement);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
