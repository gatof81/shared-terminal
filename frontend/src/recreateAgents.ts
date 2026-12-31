// recreateAgents.ts — «Recrear» an agent and «Recrear todos» from a project's
// Equipo (#1654): one confirmation, then the chain in the page (one agent at a
// time), its progress told to the rail. Only the interface runs it: closing
// the page cuts the chain, and what it left terminated reads «sesión terminada».

import type { AcpAgentInfo } from "./api.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { planRecreate, type RecreateStep, recreateConfirm, runRecreate } from "./recreateModel.js";
import { recreateSession } from "./sessionCore.js";
import { sessions } from "./sessionState.js";

export interface RecreateProgress {
	projectId: string;
	steps: readonly RecreateStep[];
	running: boolean;
}

let progress: RecreateProgress | null = null;
const listeners: Array<() => void> = [];

/** The last chain's progress (running or ended), until dismissed. */
export function recreateProgress(): RecreateProgress | null {
	return progress;
}

/** Told after every step of the chain. */
export function onRecreateChange(fn: () => void): void {
	listeners.push(fn);
}

function told(): void {
	for (const fn of listeners) fn();
}

/** The ended chain's list leaves the Equipo. */
export function dismissRecreate(): void {
	if (progress?.running) return;
	progress = null;
	told();
}

/** Why «Recrear» is not offered now, or null. */
export function recreateBlocked(): string | null {
	return progress?.running ? "ya se están recreando agentes" : null;
}

const statusOf = (sid: string) => sessions.find((s) => s.sessionId === sid)?.status;

/**
 * Asks once and runs the chain over `team`, in its order. `current` reads an
 * agent as it is now, just before its turn.
 */
export async function recreateAgents(
	projectId: string,
	team: readonly AcpAgentInfo[],
	current: (name: string) => AcpAgentInfo | null,
): Promise<void> {
	const blocked = recreateBlocked();
	if (blocked) {
		showToast(`No se puede recrear ahora: ${blocked}.`, true);
		return;
	}
	const plan = planRecreate(team, statusOf);
	if (plan.go.length === 0) {
		const why = plan.skip.map((s) => `@${s.agent} ${s.reason}`).join("; ");
		showToast(`No hay agentes para recrear ahora: ${why}.`, true);
		return;
	}
	const words = recreateConfirm(plan);
	const ok = await confirmDialog({
		...words,
		cancelLabel: "Cancelar",
		cautious: true,
	});
	if (!ok || recreateBlocked()) return;
	progress = { projectId, steps: [], running: true };
	const steps = await runRecreate(plan, {
		current,
		statusOf,
		recreate: recreateSession,
		onChange: (s) => {
			progress = { projectId, steps: s.map((x) => ({ ...x })), running: true };
			told();
		},
	});
	progress = { projectId, steps, running: false };
	told();
}
