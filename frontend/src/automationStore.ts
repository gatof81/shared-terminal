// automationStore.ts — each project's automation (mode, repo, read state) as
// last known (Stage 5B): read once per project when a surface needs it (the
// task's «Esperas» builds GitHub's link from the repo and words a wait by the
// mode), then kept by the `{type: "automation"}` frames. Ajustes reads the
// whole page itself and lands its part here too.

import { type AcpLiveEvent, watchAcpEvents } from "./acpLive.js";
import { acpAutomation, type ProjectAutomation } from "./api.js";

const known = new Map<string, ProjectAutomation>();
const loading = new Set<string>();
const listeners = new Set<() => void>();

export function automationOf(projectId: string): ProjectAutomation | null {
	return known.get(projectId) ?? null;
}

/** Reads it once (nothing when known or on its way); a failure leaves it unknown. */
export function ensureAutomation(projectId: string): void {
	if (known.has(projectId) || loading.has(projectId)) return;
	loading.add(projectId);
	acpAutomation(projectId)
		.then((p) => landAutomation(p))
		.catch(() => {})
		.finally(() => loading.delete(projectId));
}

export function landAutomation(p: ProjectAutomation): void {
	known.set(p.projectId, {
		projectId: p.projectId,
		automation: p.automation,
		repo: p.repo,
		deploy: p.deploy,
		read: p.read,
	});
	for (const fn of [...listeners]) fn();
}

export function onAutomation(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

watchAcpEvents((ev: AcpLiveEvent) => {
	if (ev.type === "automation") landAutomation(ev);
	// Nothing is replayed after a reconnect: what was known may be old.
	else if (ev.type === "open" && !ev.initial && known.size) {
		known.clear();
		for (const fn of [...listeners]) fn();
	}
});
