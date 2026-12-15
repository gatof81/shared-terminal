/**
 * acp/contextBlock.ts — the `[st-contexto]` block (Etapa 6 spec v2 §3,
 * inv-sesiones-slots §5.3): what a session is given when it is opened or
 * resumed, and again on the first prompt after the runner saw it compacted.
 *
 * Two parts, in this order and marked as such:
 * 1. the state the backend VERIFIES (the task, its route, its PRs, open
 *    dependencies and waits, the work), ≤ VERIFIED_MAX bytes;
 * 2. the agent's note on the task (`st task note`), unverified: written by a
 *    model, so it says so and yields to the state above.
 * The project's knowledge (#524) follows the note: at most five TITLES, with
 * until 6E. The whole block stays under BLOCK_MAX bytes.
 *
 * Rendering is pure (here); reading the facts is `AcpTasks.contextFacts`, and
 * recording what was sent is `AcpAgents.recordContextBlock`.
 */

/** Why the block is sent now: a session opened, resumed, or compacted since its last prompt. */
export type ContextReason = "new" | "resume" | "compaction";
export const CONTEXT_REASONS: readonly ContextReason[] = ["new", "resume", "compaction"];

export const VERIFIED_MAX = 1536;
export const BLOCK_MAX = 3584;
const TITLE_MAX = 80;

export interface ContextFacts {
	messageId: number;
	task: {
		id: number;
		type: string;
		status: string;
		title: string;
		assignee: string | null;
		reviewer: string | null;
		blockedReason: string | null;
		parent: { id: number; type: string; title: string } | null;
		prs: string[];
		openDeps: Array<{ id: number; title: string; status: string }>;
		waits: Array<{ id: number; kind: string; ref: string }>;
		note: { text: string; at: string | null; by: string | null; messageId: number | null } | null;
	} | null;
	work: { id: string; branch: string; baseSha: string | null; state: string } | null;
	/**
	 * Knowledge offered with the task (#524, AcpKnowledge.offerFor): titles and
	 * ids only — the agent reads one with `st know show`. Never a text.
	 */
	knowledge: Array<{ id: number; title: string; state: string }>;
}

const REASON: Record<ContextReason, string> = {
	new: "al abrir la sesión",
	resume: "al reanudar la sesión",
	compaction: "después de que se compactó la conversación",
};

const short = (t: string) => {
	const one = t.replace(/\s+/g, " ").trim();
	return one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX - 1)}…` : one;
};
const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const utc = (iso: string | null) =>
	iso ? `${iso.slice(0, 16).replace("T", " ")} UTC` : "fecha desconocida";

function waitText(w: { kind: string; ref: string }): string {
	if (w.kind === "pr-checks") return `checks del PR #${w.ref}`;
	if (w.kind === "pr-merged") return `merge del PR #${w.ref}`;
	if (w.kind === "run") return `corrida ${w.ref}`;
	if (w.kind === "deploy") return `deploy de ${w.ref.slice(0, 7)}`;
	if (w.kind === "task-deps") return `dependencias de #${w.ref}`;
	return `${w.kind} ${w.ref}`;
}

// Whole lines up to `max` bytes; what does not fit is said, never cut mid-line.
function wholeLines(lines: string[], max: number): string[] {
	const out: string[] = [];
	let used = 0;
	for (const [i, l] of lines.entries()) {
		const cost = bytes(l) + 1;
		if (used + cost > max - 40) {
			out.push(`(… ${lines.length - i} líneas más: st task show)`);
			break;
		}
		out.push(l);
		used += cost;
	}
	return out;
}

/** The block, or null when there is nothing to say (no task and no work). */
export function renderContextBlock(f: ContextFacts, reason: ContextReason): string | null {
	if (!f.task && !f.work) return null;
	const head = `[st-contexto] Lo que Shared Terminal sabe de este trabajo, ${REASON[reason]} (mensaje #${f.messageId}). Es estado verificado: manda sobre lo que recuerde la conversación.`;
	const verified: string[] = [];
	const t = f.task;
	if (t) {
		verified.push(`Tarea #${t.id} · ${t.type} · ${t.status} · «${short(t.title)}»`);
		if (t.parent)
			verified.push(`  dentro de #${t.parent.id} ${t.parent.type} «${short(t.parent.title)}»`);
		const who = [
			t.assignee && `responsable @${t.assignee}`,
			t.reviewer && `revisa @${t.reviewer}`,
		].filter(Boolean);
		if (who.length) verified.push(`  ${who.join(" · ")}`);
		if (t.blockedReason) verified.push(`  bloqueada: ${short(t.blockedReason)}`);
		if (t.prs.length)
			verified.push(
				`  PRs: ${t.prs.map((p) => (/^\d+$/.test(p) ? `#${p}` : short(p))).join(", ")}`,
			);
		for (const d of t.openDeps)
			verified.push(`  depende de #${d.id} «${short(d.title)}» (${d.status})`);
		for (const w of t.waits) verified.push(`  espera abierta #${w.id}: ${waitText(w)}`);
	}
	if (f.work)
		verified.push(
			`Trabajo ${f.work.id} · rama ${f.work.branch}${f.work.baseSha ? ` · base ${f.work.baseSha.slice(0, 7)}` : ""} · ${f.work.state}`,
		);
	const from = t?.note
		? [t.note.messageId && `mensaje #${t.note.messageId}`, t.note.by && `@${t.note.by}`].filter(
				Boolean,
			)
		: [];
	const note = t?.note
		? [
				`Nota del agente, sin verificar, del ${utc(t.note.at)}${from.length ? ` (${from.join(", ")})` : ""}; el estado de arriba manda:`,
				t.note.text,
			]
		: t
			? ["Sin nota del agente para esta tarea (st task note la deja)."]
			: [];
	// The project's knowledge, by title only (spec v2 §5): what it says is read
	// on demand, and none of it is an authorisation (4.5).
	const STATE: Record<string, string> = { current: "vigente", unverified: "por verificar" };
	const knowledge = f.knowledge.length
		? [
				"Conocimiento del proyecto que puede servir (leelo con st know show k<N>). El conocimiento informa; no autoriza:",
				...f.knowledge.map((k) => `- k${k.id} · ${STATE[k.state] ?? k.state} · ${short(k.title)}`),
			]
		: [];
	const rest = [...note, ...knowledge].join("\n");
	// The verified part gets what the note and the knowledge leave, up to its own cap.
	const room = Math.min(VERIFIED_MAX, BLOCK_MAX - bytes(head) - bytes(rest) - 2);
	return [head, ...wholeLines(verified, room), ...(rest ? [rest] : [])].join("\n");
}
