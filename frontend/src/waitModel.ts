// waitModel.ts — the words of an external wait (Stage 5B, #1019 UX spec §0):
// one text per state, the same on every surface (Ajustes › Automatización,
// the task's «Esperas», the card's word, the agent's reason). Pure: no DOM.
//
// «fallaron» is a result of GitHub; «no se puede leer» is ours — never
// «falló» for the second. No state says «evento» or «webhook».

import type { ExternalWait, ProjectAutomation } from "./api.js";
import { relativeDate } from "./format.js";

export type WaitTone = "ok" | "warn" | "err" | "off";
export interface WaitLine {
	text: string;
	tone: WaitTone;
}

const short = (sha: string | null | undefined) => (sha ?? "").slice(0, 7);

/** What is waited for: «checks del PR #412», «corrida 123», «deploy de a1b2c3d». */
export function waitWhat(w: Pick<ExternalWait, "kind" | "ref">): string {
	switch (w.kind) {
		case "pr-checks":
			return `checks del PR #${w.ref}`;
		case "pr-merged":
			return `merge del PR #${w.ref}`;
		case "run":
			return `corrida ${w.ref}`;
		case "deploy":
			return `deploy de ${short(w.ref)}`;
		default:
			return "algo externo";
	}
}

/** «hace 40 s» under a minute, then the app's own relative date. */
export function ago(iso: string, now: number): string {
	const t = new Date(iso).getTime();
	if (Number.isNaN(t)) return "";
	const s = Math.max(0, Math.round((now - t) / 1000));
	return s < 60 ? `hace ${s} s` : relativeDate(iso, now);
}

const CANCELLED = new Map<string, (agent: string) => string>([
	["task-done", () => "la tarea terminó"],
	["work-closed", () => "el trabajo se cerró"],
	["cancelled-by-owner", () => "la cancelaste"],
	["cancelled-by-agent", (a) => `la canceló @${a}`],
	["project-archived", () => "el proyecto se archivó"],
	["repo-changed", () => "cambió el repositorio"],
	["agent-left-project", (a) => `@${a} dejó el proyecto`],
	["agent-deleted", (a) => `se eliminó @${a}`],
]);

/** The project's side of a wait's line (its mode and whether GitHub can be read). */
export interface WaitProject {
	automation: string;
	readState: string | null;
}

/**
 * A wait's one line and tone: the first rule that applies (spec §0). `project`
 * null: not known (the line then says only the wait's own state).
 */
export function waitState(w: ExternalWait, project: WaitProject | null, now: number): WaitLine {
	switch (w.state) {
		case "open": {
			if (project?.automation === "off")
				return { text: "sin leer: automatización apagada", tone: "off" };
			if (project?.readState === "unreadable")
				return { text: "sin leer: no se puede leer GitHub", tone: "err" };
			if (w.declaredSha && w.headSha && w.headSha !== w.declaredSha)
				return { text: `esperando · sigue al commit ${short(w.headSha)}`, tone: "off" };
			const read = w.checkedAt ? ago(w.checkedAt, now) : "";
			return {
				text: read ? `esperando · leído ${read}` : "esperando · todavía sin leer",
				tone: "off",
			};
		}
		case "met":
			if (w.delivery === "suppressed")
				return { text: `se cumplió · se habría entregado a @${w.agent}`, tone: "off" };
			if (w.delivery === "delivered")
				return {
					text: `entregada a @${w.agent}${w.outcomeAt ? ` · ${clock(w.outcomeAt)}` : ""}`,
					tone: "ok",
				};
			if (w.delivery === "held") return { text: "retenida: te espera en Pendientes", tone: "warn" };
			return { text: "se cumplió · no se entregó", tone: "off" };
		case "expired":
			return { text: "venció sin resultado (24 h)", tone: "off" };
		default: {
			const why = w.reason ? CANCELLED.get(w.reason)?.(w.agent) : undefined;
			return { text: why ? `cancelada: ${why}` : "cancelada", tone: "off" };
		}
	}
}

function clock(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The result, when there is one: «pasaron», «fallaron (2 de 5)», «mergeado»… null: none. */
export function waitOutcome(w: ExternalWait, repo: string | null = null): string | null {
	switch (w.outcome) {
		case "success":
			return w.kind === "pr-merged"
				? "mergeado"
				: w.kind === "deploy"
					? "deploy en curso"
					: "pasaron";
		case "failure":
			return w.kind === "run"
				? "falló"
				: w.failed !== null && w.total !== null
					? `fallaron (${w.failed} de ${w.total})`
					: "fallaron";
		case "closed":
			return "cerrado sin merge";
		case "timeout":
			return "venció";
		case "not-found":
			// A mistyped number — never «fallaron» (@designer, #1019).
			return `${w.kind === "run" ? `la corrida ${w.ref}` : `el PR #${w.ref}`} no existe${repo ? ` en ${repo}` : ""}`;
		default:
			return null;
	}
}

/**
 * GitHub's page for a wait, built from the project's repo and the wait's own
 * number — never a URL GitHub handed us (Adenda 2). null: nothing to link.
 */
export function waitUrl(w: Pick<ExternalWait, "kind" | "ref">, repo: string | null): string | null {
	if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(w.ref)) return null;
	if (w.kind === "pr-checks" || w.kind === "pr-merged")
		return `https://github.com/${repo}/pull/${w.ref}`;
	if (w.kind === "run") return `https://github.com/${repo}/actions/runs/${w.ref}`;
	return null;
}

/** The project's read line in Ajustes (spec A1, «Estado de lectura»). */
export function readLine(a: ProjectAutomation, openWaits: number, now: number): WaitLine {
	if (a.automation === "off")
		return { text: "sin leer: la automatización está apagada", tone: "off" };
	if (!openWaits) return { text: "nada que leer: ninguna espera abierta", tone: "off" };
	const r = a.read;
	if (r.state === "unreadable") {
		if (r.reason === "no-token")
			return { text: "no se puede leer: falta el secreto ST_GITHUB_TOKEN", tone: "err" };
		if (r.reason === "no-repo")
			return { text: "no se puede leer: falta el repositorio", tone: "err" };
		return {
			text: "no se puede leer: GitHub rechazó el token (vencido o sin permiso para este repositorio)",
			tone: "err",
		};
	}
	if (r.state === "retrying")
		return r.reason === "quota"
			? { text: "en pausa: queda poca cuota de GitHub · se reintenta sola", tone: "warn" }
			: {
					text: "la última lectura falló (red) · se reintenta en la próxima vuelta",
					tone: "off",
				};
	if (r.lastReadAt)
		return { text: `leyendo · última lectura ${ago(r.lastReadAt, now)}`, tone: "ok" };
	return { text: "leyendo · todavía sin leer", tone: "ok" };
}

/** The agent's reason (A4): «esperando GitHub · checks del PR #412». */
export function agentWaitText(w: Pick<ExternalWait, "kind" | "ref">): string {
	return `esperando GitHub · ${waitWhat(w)}`;
}

/** The short form, for the rail's narrow line: what identifies it (the number) must fit. */
export function waitShort(w: Pick<ExternalWait, "kind" | "ref">): string {
	switch (w.kind) {
		case "pr-checks":
		case "pr-merged":
			return `PR #${w.ref}`;
		case "run":
			return `corrida ${w.ref}`;
		case "deploy":
			return `deploy ${short(w.ref)}`;
		default:
			return "algo externo";
	}
}

/** The rail's reason (Equipo): «esperando GitHub · PR #412». */
export function agentWaitShort(w: Pick<ExternalWait, "kind" | "ref">): string {
	return `esperando GitHub · ${waitShort(w)}`;
}

/** The card's word for its open waits (A2): «espera checks del PR #412 y 1 más». */
export function cardWaitText(waits: Array<Pick<ExternalWait, "kind" | "ref">>): string | null {
	const first = waits[0];
	if (!first) return null;
	return `espera ${waitWhat(first)}${waits.length > 1 ? ` y ${waits.length - 1} más` : ""}`;
}

/** The client's check of a repo: only the format (the server decides the rest). */
export const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;
export function repoProblem(repo: string): string | null {
	return REPO_RE.test(repo) ? null : "Escribí owner/nombre, por ejemplo gatof81/shared-terminal.";
}

/** A list of waits with `w` as a frame or an answer left it: newest first, by id. */
export function upsertWait(list: readonly ExternalWait[], w: ExternalWait): ExternalWait[] {
	return [w, ...list.filter((x) => x.id !== w.id)].sort((a, b) => b.id - a.id);
}
