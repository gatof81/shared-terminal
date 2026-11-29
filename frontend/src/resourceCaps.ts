import type { AdminStats, ResourceCaps } from "./api.js";

/** The raw text of the "Editar límites" inputs. */
export interface CapsForm {
	cpuCores: string;
	memMib: string;
	pids: string;
}

const parse = (raw: string): number => (raw.trim() === "" ? Number.NaN : Number(raw));

/** What the form asks to change, or the message to show. Only the fields the
 *  admin edited are sent: a row on the spawn default keeps following it
 *  instead of being pinned to that value, and a change of one cap never
 *  re-applies another to the running container. */
export function capsPatch(
	initial: CapsForm,
	form: CapsForm,
	limits: AdminStats["resources"]["limits"],
): ResourceCaps | { error: string } {
	const patch: ResourceCaps = {};
	// Math.round: the backend takes integer nano-CPUs / bytes (zod rejects a float).
	if (form.cpuCores !== initial.cpuCores) {
		patch.cpuLimit = Math.round(parse(form.cpuCores) * 1_000_000_000);
	}
	if (form.memMib !== initial.memMib) {
		patch.memLimit = Math.round(parse(form.memMib)) * 1024 * 1024;
	}
	if (Number.isNaN(patch.cpuLimit) || Number.isNaN(patch.memLimit)) {
		return { error: "Escribí valores válidos de CPU y memoria" };
	}
	if (form.pids !== initial.pids) {
		const pids = parse(form.pids);
		if (!Number.isInteger(pids) || pids < limits.minPidsLimit || pids > limits.maxPidsLimit) {
			return {
				error: `Procesos: escribí un número entero entre ${limits.minPidsLimit} y ${limits.maxPidsLimit}`,
			};
		}
		patch.pidsLimit = pids;
	}
	return patch;
}
