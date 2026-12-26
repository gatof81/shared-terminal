// waitModel.ts — the words of an external wait (Stage 5B, #1019 UX spec §0):
// one text per state, the same on every surface (Ajustes › Automatización,
// the task's «Esperas», the card's word, the agent's reason). Pure: no DOM.
//
// «fallaron» is a result of GitHub; «no se puede leer» is ours — never
// «falló» for the second. No state says «evento» or «webhook».

import type { ExternalWait, ProjectAutomation } from "./api.js";
import { clockTime, libraryDate, relativeDate } from "./format.js";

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
		case "task-deps":
			return `que terminen las dependencias de #${w.ref}`;
		case "continuation":
			return `seguir con #${w.ref}`;
		case "comment": {
			const [issue, mark] = w.ref.split("/");
			return `el resultado «${mark ?? ""}» del issue #${issue}`;
		}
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
	["deploy-not-configured", () => "el proyecto no tiene configurado cómo verificar un deploy"],
	["deploy-source-changed", () => "cambió cómo se verifica un deploy"],
	["agent-left-project", (a) => `@${a} dejó el proyecto`],
	["agent-deleted", (a) => `se eliminó @${a}`],
]);

/** The reader's `read_error` for a «checks» wait whose check runs the token cannot see (backend's CHECKS_UNREADABLE). */
export const CHECKS_UNREADABLE = "checks-unreadable";
/** The reader's `read_error` when the visible checks and GitHub's aggregate state disagree (#263): open, never decided. */
export const CHECKS_CONTRADICTION = "checks-contradiction";
/** The reader's `read_error` for a deploy wait whose GitHub deployments the token cannot read (#338). */
export const DEPLOY_UNREADABLE = "deploy-unreadable";

/** The project's side of a wait's line (its mode and whether GitHub can be read). */
export interface WaitProject {
	automation: string;
	readState: string | null;
	/** Why it cannot be read (#335): each open wait says it, not only Ajustes. */
	readReason?: string | null;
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
				return {
					text:
						project.readReason === undefined
							? "sin leer: no se puede leer GitHub"
							: `sin leer: ${unreadableReason(project.readReason)}`,
					tone: "err",
				};
			// The project reads fine; only this wait's checks are hidden (#1065): never decided on part of them.
			if (w.kind === "pr-checks" && w.readError === CHECKS_UNREADABLE) {
				// #263: the checks are read through Actions; what is refused there is a permission.
				const missing = (w.observed as { missing?: unknown } | null)?.missing;
				return {
					text:
						missing === "Actions: read"
							? "sin leer los checks: el token no puede leer los checks ni Actions (falta el permiso Actions)"
							: "sin leer los checks: GitHub no deja leer el detalle de los checks con este tipo de token",
					tone: "warn",
				};
			}
			if (w.kind === "pr-checks" && w.readError === CHECKS_CONTRADICTION)
				return {
					text: "sin decidir: lo que se ve de los checks y el estado de GitHub no coinciden · se vuelve a leer",
					tone: "warn",
				};
			if (w.kind === "deploy" && w.readError === DEPLOY_UNREADABLE)
				return {
					text: "sin leer el deploy: el token no puede leer los deployments (falta el permiso Deployments)",
					tone: "warn",
				};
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
			if (w.delivery === "held" || w.delivery === "stopped") return heldOrStopped(w);
			// null: closed in an active project, the reader's next pass delivers it.
			return { text: "se cumplió · entregando…", tone: "off" };
		case "expired":
			if (w.delivery === "held" || w.delivery === "stopped") return heldOrStopped(w);
			if (w.kind === "deploy" && w.delivery === "delivered")
				return {
					text: `venció sin resultado (24\u00a0h) · se le avisó a @${w.agent}`,
					tone: "off",
				};
			return { text: "venció sin resultado (24\u00a0h)", tone: "off" };
		default: {
			const why = w.reason ? CANCELLED.get(w.reason)?.(w.agent ?? "") : undefined;
			return { text: why ? `cancelada: ${why}` : "cancelada", tone: "off" };
		}
	}
}

function heldOrStopped(w: ExternalWait): WaitLine {
	if (w.delivery === "stopped")
		return {
			text: "se cumplió · no entregada: automatización detenida en todo el servidor",
			tone: "off",
		};
	return w.reviewedAt
		? { text: "retenida · la diste por vista", tone: "off" }
		: { text: "retenida: te espera en Pendientes", tone: "warn" };
}

export function clock(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The result, when there is one: «pasaron», «fallaron (2 de 5)», «mergeado»… null: none. */
export type OutcomeOf = Pick<
	ExternalWait,
	"kind" | "ref" | "outcome" | "failed" | "total" | "result" | "passed" | "skipped" | "neutral"
> & {
	/** A delivered result's structured `error` (wait_json): `access-unavailable` (#335). */
	error?: string | null;
};
export function waitOutcome(w: OutcomeOf, repo: string | null = null): string | null {
	switch (w.outcome) {
		case "success":
			// Closed or removed (#506): what holds in both is that none is left open.
			if (w.kind === "task-deps") return "sin dependencias abiertas";
			return w.kind === "pr-merged"
				? "mergeado"
				: w.kind === "deploy"
					? // Met: a successful deployment of that commit (or a later one) exists —
						// it already runs, it is not still deploying (#503).
						"ya corre"
					: passedText(w);
		case "failure":
			return w.kind === "run"
				? "falló"
				: w.failed !== null && w.total !== null
					? `fallaron (${w.failed} de ${w.total})`
					: "fallaron";
		case "not-started": {
			// GitHub Actions did not start them — not a failed check (@designer, 5C).
			const n = notStartedCount(w);
			return n !== null && w.total !== null
				? `no arrancaron (${n} de ${w.total})`
				: "no arrancaron";
		}
		case "partial":
			return "parcial";
		case "closed":
			return "cerrado sin merge";
		case "timeout":
			return "venció";
		case "not-found":
			// #335: closed because the project's token cannot read it — not a mistyped number.
			if (accessError(w)) return "no se puede leer con este token";
			// A mistyped number — never «fallaron» (@designer, #1019).
			return `${w.kind === "run" ? `la corrida ${w.ref}` : `el PR #${w.ref}`} no existe${repo ? ` en ${repo}` : ""}`;
		default:
			return null;
	}
}

/** A `not-found` that is the access diagnosis's close (#335): by the structured field, never the text. */
function accessError(w: OutcomeOf): boolean {
	if (w.error === "access-unavailable") return true;
	const r = w.result as { error?: unknown } | null;
	return !Array.isArray(r) && r?.error === "access-unavailable";
}

/** «pasaron», or with skipped / neutral apart (#399): «pasaron 2 · salteados 3 (de 5)» — never counted as passed. */
function passedText(w: OutcomeOf): string {
	const skipped = w.skipped ?? 0;
	const neutral = w.neutral ?? 0;
	if (w.kind !== "pr-checks" || w.passed == null || (!skipped && !neutral)) return "pasaron";
	const parts = [`pasaron ${w.passed}`];
	if (skipped) parts.push(`salteados ${skipped}`);
	if (neutral) parts.push(`${neutral === 1 ? "neutral" : "neutrales"} ${neutral}`);
	return `${parts.join(" · ")}${w.total !== null ? ` (de ${w.total})` : ""}`;
}

/** How many checks did not start: the stored list (≤ 10, as the reader keeps it). */
function notStartedCount(w: OutcomeOf): number | null {
	// A delivered result's `result` is already that list; a wait's is the reader's summary.
	const list = Array.isArray(w.result)
		? w.result
		: (w.result as { notStarted?: unknown } | null)?.notStarted;
	return Array.isArray(list) ? list.length : null;
}

/** The result's tone where it is a chip (the topic's delivery, Pendientes). */
export function outcomeTone(outcome: ExternalWait["outcome"]): WaitTone {
	if (outcome === "success") return "ok";
	if (outcome === "failure" || outcome === "closed") return "err";
	if (outcome === "not-started" || outcome === "partial") return "warn";
	return "off";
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
	if (r.state === "unreadable")
		return { text: `no se puede leer: ${unreadableReason(r.reason)}`, tone: "err" };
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

/** Why a project cannot be read — Ajustes' read line and Pendientes' row say the same. */
export function unreadableReason(reason: string | null): string {
	if (reason === "no-token") return "falta el secreto ST_GITHUB_TOKEN";
	if (reason === "no-repo") return "falta el repositorio";
	return "GitHub rechazó el token (vencido o sin permiso para este repositorio)";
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
		case "task-deps":
			return `dependencias de #${w.ref}`;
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

// ── 5C: held results (Pendientes) and the delivered result (the topic) ──────

/** Why a held result did not reach its agent (@designer #5661/#5672). */
export function heldReasonText(w: ExternalWait): string {
	const task = w.taskId ? `la tarea #${w.taskId}` : "la tarea";
	const who = w.agent ? `@${w.agent}` : "el agente";
	switch (w.heldReason) {
		case "task-budget":
			return `${task} no tiene presupuesto`;
		case "goal-budget":
			return w.taskId
				? `la épica de la tarea #${w.taskId} no tiene presupuesto`
				: "la épica no tiene presupuesto";
		case "chain-budget":
			return "esta conversación ya usó su tope de pedidos entre agentes";
		case "loop":
			return `3 resultados fallidos seguidos para ${task}: el cuarto no se le entregó a ${who}`;
		case "agent-daily-cap":
			return `${who} llegó a su tope de continuaciones de las últimas 24\u00a0h`;
		case "no-recipient":
			switch (w.heldDetail) {
				case "work-inactive":
					return w.context ? `el trabajo ${w.context} no está activo` : "su trabajo no está activo";
				case "agent-left":
					return `${who} ya no está en el proyecto`;
				case "task-done":
					return `${task} ya terminó`;
				case "session-ended":
					return `la sesión de ${who} está terminada`;
				case "no-assignee":
					return `${task} no tiene un agente responsable`;
				case "topic-archived":
					return "su tema ya no está activo";
				default:
					return `no le llegó a ${who}`;
			}
		default:
			return "no se pudo entregar";
	}
}

/** Pendientes' sentence for a held result, a held continuation or an expired deploy. */
export function pendingText(w: ExternalWait, cap: number | null = null): string {
	// A continuation that was not asked (#526, ux-detalle §4.5 and @designer's 24 h adenda).
	if (w.kind === "continuation") {
		const who = w.agent ? `@${w.agent}` : "el agente";
		if (w.heldReason === "loop")
			return `No se le pidió a ${who}: 3 continuaciones de #${w.ref} sin avances.`;
		if (w.heldReason === "agent-daily-cap")
			return `No se le pidió a ${who}: llegó al tope de ${cap !== null ? `${cap} ` : ""}continuaciones en las últimas 24\u00a0h.`;
	}
	if (w.kind === "deploy" && w.state === "expired") {
		const res = w.result as { running?: unknown; environment?: unknown } | null;
		const runs =
			typeof res?.environment === "string"
				? `ningún deployment exitoso de ese commit (o uno posterior) en «${res.environment}»`
				: typeof res?.running === "string" && res.running
					? `el backend corre ${short(res.running)}`
					: "no se sabe qué versión corre el backend";
		const told =
			w.delivery === "delivered"
				? ` Se le avisó a @${w.agent}.`
				: w.delivery === "held"
					? ` No se le avisó: ${heldReasonText(w)}.`
					: "";
		return `El deploy de ${short(w.ref)} no llegó en 24\u00a0h: ${runs}.${told}`;
	}
	// The row's bold line already says what and with what result: this one gives only the why.
	return `${w.agent ? `No se le entregó a @${w.agent}` : "No se entregó"}: ${heldReasonText(w)}.`;
}

/** The row's way out: the budget dialog, the topic (no task, or the chain's cap) or the task. */
export function pendingAction(
	w: ExternalWait,
): "budget-task" | "budget-goal" | "topic" | "task" | null {
	// An expired deploy: the agent was told in its topic; that is where to follow it (§6.1).
	if (w.kind === "deploy" && w.state === "expired")
		return w.conversationId ? "topic" : w.taskId ? "task" : null;
	if (w.heldReason === "task-budget" && w.taskId) return "budget-task";
	if (w.heldReason === "goal-budget" && w.taskId) return "budget-goal";
	if (w.heldReason === "chain-budget" || !w.taskId) return w.conversationId ? "topic" : null;
	return "task";
}

/** A check of a delivered result, as the backend wrote it (`wait_json`). */
export interface DeliveredCheck {
	name: string;
	conclusion: string | null;
	url: string | null;
}
/** A `system` message's structured result (5C): what the thread's variant draws. */
export interface DeliveredWait {
	id: number;
	kind: ExternalWait["kind"];
	ref: string;
	outcome: ExternalWait["outcome"];
	outcomeSha: string | null;
	/** `access-unavailable` (#335): a `not-found` that is the token's, not a mistyped number. */
	error: string | null;
	failed: number | null;
	total: number | null;
	passed: number | null;
	skipped: number | null;
	neutral: number | null;
	result: DeliveredCheck[];
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The delivered result of a message, or null: only from its structured field,
 * never from the text. Anything malformed is null (the generic note).
 */
export function deliveredWait(m: {
	from_id: string;
	wait_json?: string | null;
}): DeliveredWait | null {
	if (m.from_id !== "system" || !m.wait_json) return null;
	let o: Record<string, unknown>;
	try {
		o = JSON.parse(m.wait_json) as Record<string, unknown>;
	} catch {
		return null;
	}
	if (!o || typeof o !== "object") return null;
	const id = num(o.id);
	const kind = str(o.kind) as ExternalWait["kind"] | null;
	const ref = str(o.ref);
	if (id === null || !kind || ref === null) return null;
	const list = Array.isArray(o.result) ? o.result : [];
	// A check's link only under the repo the backend checked it against (#303):
	// never another host, nor another repo of the same one.
	const repoUrl = str(o.repoUrl);
	const base = repoUrl?.startsWith("https://") ? `${repoUrl}/` : null;
	return {
		id,
		kind,
		ref,
		outcome: str(o.outcome) as ExternalWait["outcome"],
		outcomeSha: str(o.outcomeSha),
		error: str(o.error),
		failed: num(o.failed),
		total: num(o.total),
		passed: num(o.passed),
		skipped: num(o.skipped),
		neutral: num(o.neutral),
		result: list
			.filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
			.map((c) => ({
				name: str(c.name) ?? "",
				conclusion: str(c.conclusion),
				url: base && str(c.url)?.startsWith(base) ? (c.url as string) : null,
			})),
	};
}

// ── #337: the wait's time and its detail (Ajustes › Esperas) ────────────────

const HOUR = 3_600_000;

/** «11 dic, 14:02»: the detail's full date. */
export function fullDate(iso: string): string {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? "" : `${libraryDate(d, false)}, ${clockTime(d)}`;
}

/** «desde hace 2 h»: how long an open wait has waited (the same words as «leído hace …»). */
export function sinceText(w: Pick<ExternalWait, "createdAt">, now: number): string {
	const a = ago(w.createdAt, now);
	return a ? `desde ${a}` : "";
}

/**
 * «vence 14:30» today, «vence mañana 09:10», else «vence 13 dic 09:10»;
 * `soon` under an hour left (the chip's warn tone, no icon).
 */
export function dueText(
	w: Pick<ExternalWait, "expiresAt">,
	now: number,
): { text: string; soon: boolean } | null {
	const d = new Date(w.expiresAt);
	if (Number.isNaN(d.getTime())) return null;
	const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
	const today = new Date(now);
	const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
	const when =
		day(d) === day(today)
			? clockTime(d)
			: day(d) === day(tomorrow)
				? `mañana ${clockTime(d)}`
				: libraryDate(d);
	return { text: `vence ${when}`, soon: d.getTime() - now < HOUR };
}

/** «pasaron 4 · fallaron 1 · salteados 2 (de 7)»: the result's own words, counted. */
export function checksCount(
	w: Pick<ExternalWait, "passed" | "failed" | "skipped" | "neutral" | "total">,
): string | null {
	if (w.total == null) return null;
	const parts: string[] = [];
	if (w.passed != null) parts.push(`pasaron ${w.passed}`);
	if (w.failed) parts.push(`fallaron ${w.failed}`);
	if (w.skipped) parts.push(`salteados ${w.skipped}`);
	if (w.neutral) parts.push(`${w.neutral === 1 ? "neutral" : "neutrales"} ${w.neutral}`);
	return parts.length ? `${parts.join(" · ")} (de ${w.total})` : `${w.total} en total`;
}

/** A piece of a detail's value: text, a link, in mono. */
export interface DetailPart {
	text: string;
	href?: string;
	mono?: boolean;
}
export interface DetailField {
	label: string;
	parts: DetailPart[];
}

const KNOWN_READ_ERRORS = new Set([CHECKS_UNREADABLE, CHECKS_CONTRADICTION, DEPLOY_UNREADABLE]);
const RAW_MAX = 300;

const sentence = (s: string) => {
	const t = s.trim();
	if (!t) return "";
	const up = t[0]!.toUpperCase() + t.slice(1);
	return /[.!?…]$/.test(up) ? up : `${up}.`;
};

/**
 * What a wait's «Detalle ▾» shows (@designer, #337), in order; a field with
 * nothing is left out. The chip already says a known read error: only an
 * unknown one is shown here, raw.
 */
export function waitDetail(w: ExternalWait, repo: string | null): DetailField[] {
	const out: DetailField[] = [];
	const commit = (sha: string): DetailPart => ({
		text: short(sha),
		mono: true,
		...(repo ? { href: `https://github.com/${repo}/commit/${sha}` } : {}),
	});
	if (w.declaredSha) {
		const parts = [commit(w.declaredSha)];
		if (w.headSha && w.headSha !== w.declaredSha)
			parts.push({ text: " → " }, commit(w.headSha), { text: " (sigue al último commit)" });
		out.push({ label: "Commit", parts });
	}
	out.push({ label: "Desde", parts: [{ text: fullDate(w.createdAt) }] });
	if (w.state === "open") out.push({ label: "Vence", parts: [{ text: fullDate(w.expiresAt) }] });
	else out.push({ label: "Cerró", parts: [{ text: fullDate(w.closedAt ?? w.expiresAt) }] });
	const checks = checksCount(w);
	if (checks) out.push({ label: "Checks", parts: [{ text: checks }] });
	const delivery = w.deliveryNote
		? sentence(w.deliveryNote)
		: w.heldReason || w.heldDetail
			? sentence(heldReasonText(w))
			: "";
	if (delivery) out.push({ label: "Entrega", parts: [{ text: delivery }] });
	if (w.readError && !KNOWN_READ_ERRORS.has(w.readError)) {
		const raw = w.readError.length > RAW_MAX ? `${w.readError.slice(0, RAW_MAX)}…` : w.readError;
		out.push({ label: "Respuesta de GitHub", parts: [{ text: raw, mono: true }] });
	}
	return out;
}
