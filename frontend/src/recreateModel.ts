// recreateModel.ts — «Recrear» a project's agents (#1654): who goes, who is
// skipped, the confirmation's words and the chain, one agent at a time.
// Pure: the soft delete + start and the screen are recreateAgents.ts's.

import type { AcpAgentInfo } from "./api.js";
import type { SessionStatus } from "./sessionActions.js";

export type AgentLoad = Pick<
	AcpAgentInfo,
	"name" | "sessionId" | "running" | "runningIn" | "queue" | "pending"
>;

/**
 * Why an agent is not recreated now, or null when it is free. A soft delete
 * answers as failed the requests other agents left pending for it and marks
 * the running ones uncertain (backend `onTerminated`), so a busy agent is
 * skipped — there is no way to force it.
 */
export function busyReason(a: AgentLoad): string | null {
	if (a.running.length || a.runningIn.length) return "tiene un mensaje en curso";
	if (a.queue.length || a.pending) return "tiene mensajes en cola";
	return null;
}

/** Why its session cannot be recreated, or null. */
function sessionReason(status: SessionStatus | undefined): string | null {
	if (status === undefined) return "no se encontró su sesión";
	if (status === "failed") return "su sesión falló al crearse";
	return null;
}

export interface RecreatePlan {
	go: string[];
	skip: Array<{ agent: string; reason: string }>;
}

/** Who of `agents` is recreated, in their order, and who is skipped and why. */
export function planRecreate(
	agents: readonly AgentLoad[],
	statusOf: (sessionId: string) => SessionStatus | undefined,
): RecreatePlan {
	const plan: RecreatePlan = { go: [], skip: [] };
	for (const a of agents) {
		const reason = sessionReason(statusOf(a.sessionId)) ?? busyReason(a);
		if (reason) plan.skip.push({ agent: a.name, reason });
		else plan.go.push(a.name);
	}
	return plan;
}

const names = (xs: readonly string[]) => xs.map((x) => `@${x}`).join(", ");

/** The one confirmation: who goes, who is skipped, what is lost and what is kept. */
export function recreateConfirm(plan: RecreatePlan): {
	title: string;
	message: string;
	confirmLabel: string;
} {
	const one = plan.go.length === 1;
	const head = one
		? `@${plan.go[0]} recibe un contenedor nuevo con la imagen actual.`
		: `Se recrean de a uno, en este orden: ${names(plan.go)}. Cada uno recibe un contenedor nuevo con la imagen actual.`;
	const skipped = plan.skip.length
		? `Se saltean: ${plan.skip.map((s) => `@${s.agent} (${s.reason})`).join(", ")}.`
		: "";
	return {
		title: one ? `Recrear a @${plan.go[0]}` : `Recrear ${plan.go.length} agentes`,
		message: [
			head,
			skipped,
			"Se pierde lo que vive fuera del workspace: paquetes instalados, navegadores descargados, la configuración global de git (la conexión de git con GitHub se repone con gh auth setup-git), /tmp, los procesos y las pestañas de la terminal.",
			`Se conserva el workspace, las conversaciones, los MCP y el login. ${one ? "Sigue" : "Siguen"} en el proyecto.`,
		]
			.filter(Boolean)
			.join("\n\n"),
		confirmLabel: one ? "Recrear" : `Recrear ${plan.go.length} agentes`,
	};
}

export type StepState = "waiting" | "running" | "done" | "skipped" | "failed";
export interface RecreateStep {
	agent: string;
	state: StepState;
	reason?: string;
}

export interface RecreateDeps {
	/** The agent as it is now (null: it left the project). */
	current: (name: string) => AgentLoad | null;
	statusOf: (sessionId: string) => SessionStatus | undefined;
	/** Soft delete + start of the session; the failure in words, or null. */
	recreate: (sessionId: string, status: SessionStatus) => Promise<string | null>;
	/** Told after every change of a step. */
	onChange: (steps: readonly RecreateStep[]) => void;
}

/**
 * Runs the plan one agent at a time, in order. Each agent is read again just
 * before its turn (one of the earlier ones may have taken minutes): one that
 * became busy or left meanwhile is skipped. A failure is said and the chain
 * goes on; the session it left terminated is restored from its Terminal.
 */
export async function runRecreate(plan: RecreatePlan, deps: RecreateDeps): Promise<RecreateStep[]> {
	const steps: RecreateStep[] = [
		...plan.go.map((agent) => ({ agent, state: "waiting" as const })),
		...plan.skip.map((s) => ({ agent: s.agent, state: "skipped" as const, reason: s.reason })),
	];
	deps.onChange(steps);
	for (const step of steps) {
		if (step.state !== "waiting") continue;
		const a = deps.current(step.agent);
		const status = a ? deps.statusOf(a.sessionId) : undefined;
		const reason = !a ? "ya no está en el proyecto" : (sessionReason(status) ?? busyReason(a));
		if (reason || !a || !status) {
			step.state = "skipped";
			step.reason = reason ?? "no se encontró su sesión";
			deps.onChange(steps);
			continue;
		}
		step.state = "running";
		deps.onChange(steps);
		const failed = await deps.recreate(a.sessionId, status).catch(() => "no se pudo completar");
		step.state = failed ? "failed" : "done";
		if (failed) step.reason = failed;
		deps.onChange(steps);
	}
	return steps;
}

/** A step in words, for the progress list. */
export function stepWords(s: RecreateStep): string {
	switch (s.state) {
		case "waiting":
			return "en espera";
		case "running":
			return "recreando…";
		case "done":
			return "recreado";
		case "skipped":
			return `salteado: ${s.reason ?? ""}`;
		case "failed":
			// The reason is a whole sentence of its own (sessionRefusal's).
			return s.reason ?? "falló";
	}
}

/** The progress' one line: where the chain is, or how it ended. */
export function progressTitle(steps: readonly RecreateStep[]): string {
	const total = steps.filter((s) => s.state !== "skipped").length;
	const running = steps.findIndex((s) => s.state === "running");
	if (running >= 0 || steps.some((s) => s.state === "waiting")) {
		const at = steps.filter((s) => s.state === "done" || s.state === "failed").length + 1;
		const who = steps[running]?.agent;
		return `Recreando ${at} de ${total}${who ? `: @${who}` : ""}…`;
	}
	const done = steps.filter((s) => s.state === "done").length;
	const failed = steps.filter((s) => s.state === "failed").length;
	const skipped = steps.filter((s) => s.state === "skipped").length;
	return [
		`${done} ${done === 1 ? "recreado" : "recreados"}`,
		failed ? `${failed} ${failed === 1 ? "falló" : "fallaron"}` : "",
		skipped ? `${skipped} ${skipped === 1 ? "salteado" : "salteados"}` : "",
	]
		.filter(Boolean)
		.join(" · ");
}
