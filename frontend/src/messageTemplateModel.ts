// messageTemplateModel.ts — the pure part of message templates (#938 §3):
// when `/` opens the list, which templates a topic offers and in what order,
// what a template's `‹…›` selects, and the editor's rules. A leaf: no DOM.

import type { MessageTemplate } from "./api.js";

export const NAME_MAX = 60;
export const BODY_MAX = 8000;
/** The editor shows its counter only past this many characters. */
export const BODY_COUNT_FROM = 7000;
export const TEMPLATES_MAX = 100;

/** Case- and accent-insensitive: «/revision» finds «Revisión de PR». */
export function fold(s: string): string {
	return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * The `/query` being typed at the caret, when its `/` is the first character
 * of its line — in the middle of a sentence a `/` is text (a path, «y/o») and
 * opens nothing. `start` is the `/`'s index. A query may hold spaces (names
 * do), never a line break; one that starts with a space or another `/` is
 * not a query («/ » or «//»).
 */
export function slashQuery(text: string, caret: number): { start: number; query: string } | null {
	const start = text.lastIndexOf("\n", caret - 1) + 1;
	const line = text.slice(start, caret);
	if (!/^\/(?:[^\s/][^\n]*)?$/.test(line) || line.length > NAME_MAX + 1) return null;
	return { start, query: line.slice(1) };
}

const byUse = (a: MessageTemplate, b: MessageTemplate) =>
	b.uses - a.uses || a.name.localeCompare(b.name, "es") || a.id - b.id;

/**
 * What a topic of `projectId` offers: that project's templates, then the
 * global ones — the most used first in each group, then by name. Another
 * project's templates are not offered.
 */
export function topicTemplates(
	list: readonly MessageTemplate[],
	projectId: string | null,
): { project: MessageTemplate[]; global: MessageTemplate[] } {
	return {
		project: projectId ? list.filter((t) => t.projectId === projectId).sort(byUse) : [],
		global: list.filter((t) => t.projectId === null).sort(byUse),
	};
}

/**
 * The `/` list: the topic's templates whose name contains the query, in the
 * button menu's groups and order (this project's, then «Todos los proyectos»).
 */
export function matchTemplateGroups(
	list: readonly MessageTemplate[],
	projectId: string | null,
	query: string,
): { project: MessageTemplate[]; global: MessageTemplate[] } {
	const q = fold(query.trim());
	const g = topicTemplates(list, projectId);
	const has = (t: MessageTemplate) => fold(t.name).includes(q);
	return { project: g.project.filter(has), global: g.global.filter(has) };
}

/** The `/` list flat, in order. */
export function matchTemplates(
	list: readonly MessageTemplate[],
	projectId: string | null,
	query: string,
): MessageTemplate[] {
	const g = matchTemplateGroups(list, projectId, query);
	return [...g.project, ...g.global];
}

/** The first `‹…›` of a text, as a selection range; null without one. */
export function placeholderRange(text: string): [number, number] | null {
	const a = text.indexOf("‹");
	if (a < 0) return null;
	const b = text.indexOf("›", a + 1);
	if (b < 0) return null;
	return [a, b + 1];
}

/** A template's first line with text, for its row. */
export function firstLine(body: string): string {
	return (
		body
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l !== "") ?? ""
	);
}

export interface TemplateProblems {
	name?: string;
	body?: string;
}

/**
 * The editor's rules, the server's own (it decides; this only says it
 * first): a name of 1–60 characters, unique in its scope; a text of
 * 1–8000 characters.
 */
export function templateProblems(
	input: { name: string; body: string; projectId: string | null },
	list: readonly MessageTemplate[],
	editingId: number | null,
): TemplateProblems {
	const out: TemplateProblems = {};
	const name = input.name.trim();
	if (name === "") out.name = "Escribí un nombre.";
	else if (name.length > NAME_MAX) out.name = `Hasta ${NAME_MAX} caracteres.`;
	else if (
		list.some((t) => t.id !== editingId && t.projectId === input.projectId && t.name === name)
	)
		out.name = "Ya hay una plantilla con ese nombre.";
	if (input.body.trim() === "") out.body = "Escribí el texto de la plantilla.";
	else if (input.body.length > BODY_MAX)
		out.body = `Hasta ${BODY_MAX.toLocaleString("es")} caracteres.`;
	return out;
}

/** «7.012 / 8.000», only past BODY_COUNT_FROM; empty below. */
export function bodyCounter(body: string): string {
	if (body.length <= BODY_COUNT_FROM) return "";
	return `${body.length.toLocaleString("es")} / ${BODY_MAX.toLocaleString("es")}`;
}

/** A name for a copy that its scope does not have yet: «X (copia)», «X (copia 2)»… */
export function copyName(
	name: string,
	projectId: string | null,
	list: readonly MessageTemplate[],
): string {
	const taken = new Set(list.filter((t) => t.projectId === projectId).map((t) => t.name));
	for (let i = 1; ; i++) {
		const tail = i === 1 ? " (copia)" : ` (copia ${i})`;
		const n = `${name.slice(0, NAME_MAX - tail.length)}${tail}`;
		if (!taken.has(n)) return n;
	}
}
