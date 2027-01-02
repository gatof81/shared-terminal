// managerActivity.ts — the Manager's requests in the person's conversation T
// (8C.1, criterio 2383 §1–§3), by data, never by the model's text: which
// requests of a person's message (its root R) are still the turn's live
// activity and under which item that line goes, which went to the foot of an
// answer, and every word the line, the foot and «Decisión tuya» say. A leaf:
// acpThread.ts draws it, its tests load no page.

import type {
	AcpEncargo,
	AcpEncargoDraft,
	AcpEncargoType,
	AcpEncargoWait,
	AcpMessage,
} from "./api.js";
import { clockTime, libraryDate } from "./format.js";

/** The kind of a request, as data where it is data (the project's row, X's card): never in the line. */
export const TYPE_WORD: Record<AcpEncargoType, string> = {
	consulta: "Consulta",
	propuesta: "Propuesta",
	ejecucion: "Ejecución",
};

/** What a person's message R still has going, drawn as one line under `anchor`. */
export interface RootActivity {
	rootId: number;
	/** Not under any answer of the Manager yet, in the order they went out. */
	live: AcpEncargo[];
	/** R's joint wait while it is open. */
	wait: AcpEncargoWait | null;
	/** Drafts of R still waiting for the person (counted only with a joint wait). */
	liveDrafts: number;
}

/**
 * An answer's foot (criterio 2383 §2): the requests it answered, and their
 * list as the live line opens it (the thread builds it).
 */
export interface ActivityFoot {
	encargos: AcpEncargo[];
	list: () => HTMLElement;
}

export interface ActivityPlan {
	/** Thread item key (`result:<id>` or `post:<R>`) → the live line under it. */
	live: Map<string, RootActivity>;
	/** An answer of the Manager (its message id) → the requests of its foot. */
	feet: Map<number, AcpEncargo[]>;
}

const isOpen = (e: AcpEncargo) =>
	(e.state === "pending" || e.state === "running") && !e.cancelledAt;

/**
 * When a request stopped asking for an answer: a notice when it went out (it
 * has none), a cancelled one when cancelled, any other when it finished.
 * Null while it is open.
 */
function settledAt(e: AcpEncargo): string | null {
	if (e.notice) return e.createdAt;
	if (e.cancelledAt) return e.cancelledAt;
	if (isOpen(e)) return null;
	return e.finishedAt ?? e.createdAt;
}

/**
 * Each request goes to the foot of the first answer of the Manager under its
 * root that finished after it settled — so an answer that came after the
 * close takes only what it answered, and an earlier foot never changes.
 * What no answer took yet is R's live line, under R's last answer (or R's
 * own message while the turn that sent runs).
 */
export function activityPlan(
	encargos: readonly AcpEncargo[],
	waits: readonly AcpEncargoWait[],
	drafts: readonly AcpEncargoDraft[],
	messages: readonly AcpMessage[],
	isManager: (name: string) => boolean,
): ActivityPlan {
	const plan: ActivityPlan = { live: new Map(), feet: new Map() };
	const roots = new Map<number, AcpEncargo[]>();
	for (const e of encargos) {
		if (e.rootId === null) continue;
		const list = roots.get(e.rootId) ?? [];
		list.push(e);
		roots.set(e.rootId, list);
	}
	for (const [rootId, list] of roots) {
		const answers = messages
			.filter(
				(a) =>
					!!a.result_text &&
					!!a.finished_at &&
					isManager(a.to_id) &&
					(a.root_id ?? a.id) === rootId,
			)
			.sort((a, b) => (a.finished_at ?? "").localeCompare(b.finished_at ?? ""));
		const live: AcpEncargo[] = [];
		for (const e of [...list].sort((a, b) => a.id - b.id)) {
			const at = settledAt(e);
			const owner = at === null ? undefined : answers.find((a) => (a.finished_at ?? "") > at);
			if (!owner) {
				live.push(e);
				continue;
			}
			const foot = plan.feet.get(owner.id) ?? [];
			foot.push(e);
			plan.feet.set(owner.id, foot);
		}
		if (live.length === 0) continue;
		const last = answers.at(-1);
		plan.live.set(last ? `result:${last.id}` : `post:${rootId}`, {
			rootId,
			live,
			wait: waits.find((w) => w.rootId === rootId && w.state === "open") ?? null,
			liveDrafts: drafts.filter((d) => d.rootId === rootId && d.state === "live").length,
		});
	}
	return plan;
}

// ── Words ───────────────────────────────────────────────────────────────────

const dayKey = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;

/** Today, tomorrow or another day, in the browser's zone (calendar days, CMP-11). */
function dayOf(iso: string, now: number): { d: Date; day: "today" | "tomorrow" | "other" } {
	const d = new Date(iso);
	const today = new Date(now);
	const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
	const day =
		dayKey(d) === dayKey(today) ? "today" : dayKey(d) === dayKey(tomorrow) ? "tomorrow" : "other";
	return { d, day };
}

/** «hasta las 18:30» · «hasta mañana 09:10» · «hasta el 13 dic 09:10». */
export function untilText(iso: string, now: number): string {
	const { d, day } = dayOf(iso, now);
	if (day === "today") return `hasta las ${clockTime(d)}`;
	if (day === "tomorrow") return `hasta mañana ${clockTime(d)}`;
	return `hasta el ${libraryDate(d)}`;
}

/** «Plataforma web» for one project, «3 proyectos» for more: projects, not requests. */
export function whoText(encargos: readonly AcpEncargo[]): string {
	const names = new Set(encargos.map((e) => e.projectName ?? e.projectId ?? e.to));
	if (names.size === 1) return encargos[0]!.projectName ?? "un proyecto";
	return `${names.size} proyectos`;
}

const FINAL = (e: AcpEncargo) => !isOpen(e);

export interface RowWords {
	/** «Esperando a » · «Cancelaste » */
	lead: string;
	/** The project or the count, in --c-text 600. */
	who: string;
	/** « · 1 de 3 · hasta las 18:30» */
	rest: string;
	/** « · 1 espera tu decisión»: the only amber of the line, while it lasts. */
	warn: string;
	/** The button's whole name (A11Y-5). */
	aria: string;
	/** What the polite live region says: the count and the decision only. */
	live: string;
	tone: "busy" | "warn" | "off";
}

/** The live line of R, folded (criterio 2383 §1). The verb is always «Esperando a»: the kind is not in the thread. */
export function rowWords(a: RootActivity, now: number): RowWords {
	const n = a.live.length;
	if (!a.wait && a.live.every((e) => !!e.cancelledAt)) {
		const who = n === 1 ? "el encargo" : `los ${n} encargos`;
		return {
			lead: "Cancelaste ",
			who,
			rest: "",
			warn: "",
			aria: `Actividad: cancelaste ${who}`,
			live: "",
			tone: "off",
		};
	}
	const who = whoText(a.live);
	const done = a.live.filter(FINAL).length;
	const count = n > 1 ? `${done} de ${n}` : "";
	const until = a.wait ? untilText(a.wait.expiresAt, now) : "";
	const drafts = a.wait && a.liveDrafts > 0 ? `${a.liveDrafts} sin autorizar` : "";
	const asking = a.live.filter((e) => e.awaitingOwner).length;
	const warn =
		asking === 0 ? "" : asking === 1 ? "1 espera tu decisión" : `${asking} esperan tu decisión`;
	const rest = [count, until, drafts]
		.filter(Boolean)
		.map((x) => ` · ${x}`)
		.join("");
	return {
		lead: "Esperando a ",
		who,
		rest,
		warn: warn ? ` · ${warn}` : "",
		aria: `Actividad: ${[`esperando a ${who}`, count, until, drafts, warn].filter(Boolean).join(", ")}`,
		live: [count, warn].filter(Boolean).join(", "),
		tone: asking > 0 ? "warn" : "busy",
	};
}

/**
 * An answer's foot (criterio 2383 §2), one for what it wrote and what it read:
 * «Le escribió a Plataforma web · 12:04», «Le escribió a 2 proyectos · leyó 3
 * fuentes», «Leyó 3 fuentes» («Sin fuentes» when its labels name none). «Le
 * escribió a», never «Consultó a»: it is also true of an execution.
 */
export function footWords(
	encargos: readonly AcpEncargo[],
	sources: number,
	labelled: boolean,
): { lead: string; who: string; rest: string } {
	const read = labelled && sources > 0 ? `${sources} ${sources === 1 ? "fuente" : "fuentes"}` : "";
	if (encargos.length === 0)
		return { lead: read ? `Leyó ${read}` : "Sin fuentes", who: "", rest: "" };
	const at = encargos[0]!.createdAt;
	return {
		lead: "Le escribió a ",
		who: whoText(encargos),
		rest: read ? ` · leyó ${read}` : ` · ${clockTime(new Date(at))}`,
	};
}

// ── «Decisión tuya» (criterio 2383 §3) ──────────────────────────────────────
//
// Every word of the block is the code's or a datum's (reconciliación §5.6):
// what the Manager thinks of it is in its own message, above, never inside.

export const DECISION_TITLE = "Decisión tuya";
export const DECISION_SUB = "Autorizar una ejecución · ";
export const decisionWhat = (project: string) => `Que ${project} haga lo que dice este texto.`;
export const DECISION_NOT = "Deploy, gastos nuevos ni credenciales.";
export function decisionFoot(expiresAt: string, now: number): string {
	const { d, day } = dayOf(expiresAt, now);
	const due =
		day === "today"
			? `hoy a las ${clockTime(d)}`
			: day === "tomorrow"
				? `mañana a las ${clockTime(d)}`
				: `el ${libraryDate(d)}`;
	return `Lo autorizás vos y queda a tu nombre. Vence ${due}.`;
}

/** A draft no longer live, as one system line (DEC-41); null while it is live. */
export function draftLine(d: AcpEncargoDraft, confirmedAt: string | null): string | null {
	const p = d.projectName;
	switch (d.state) {
		case "confirmed":
			return `✓ Autorizaste la ejecución · ${p}${confirmedAt ? ` · ${clockTime(new Date(confirmedAt))}` : ""}`;
		case "discarded":
			return `Descartaste la ejecución · ${p}`;
		case "expired":
			return `La ejecución para ${p} venció sin autorizar`;
		case "replaced":
			return `Reemplazada por una nueva · ${p}`;
		default:
			return null;
	}
}

/**
 * Why «Autorizar y enviar» sent nothing, from the server's code; null = not
 * known (no answer, a 5xx): the thread reads the drafts again instead.
 */
export function refusalText(code: string | undefined, project: string): string | null {
	const why: Record<string, string> = {
		"manager-execution-off": `Sacaste la ejecución de ${project}.`,
		"manager-send-off": `Pusiste ${project} en "Solo lee".`,
		"manager-revoked": `Quitaste ${project} del Manager.`,
		"draft-expired": "Venció: pasaron 24 h.",
		"draft-discarded": "Ya estaba descartada.",
		"conversation-archived": "Archivaste esta conversación.",
		"chain-budget": "Este pedido ya llegó al tope de pedidos entre agentes.",
		"manager-already-sent": "Ya había salido un encargo igual.",
		"manager-too-many": "Este pedido ya llegó al tope de encargos.",
	};
	const said = code ? why[code] : undefined;
	return said ? `No se envió: ${said}` : null;
}
