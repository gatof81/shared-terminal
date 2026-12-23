/**
 * acp/managerMemory.ts — «Borrar» one memory of the Manager (spec-8b1a §2;
 * `DELETE /api/acp/manager/memory/<archivo>`). The interface defers it (10 s,
 * «Deshacer»): the backend only deletes, never rewrites or restores.
 *
 * The file is named by the person, so it is checked twice: by its form (a
 * plain `*.md` name, never `MEMORY.md`, no separators) and by being one of the
 * entries the backend itself lists in the Manager's memory folders
 * (agentMemory.ts `memoryEntries`) — the path handed to the delete is that
 * entry's, never one built from the request. Both writes run inside the
 * container, as the reset's (agentDisk.ts): the file (a symlink, itself),
 * then its line of the index, by the sha256 the index was read with.
 *
 * Like the reset, a turn in course is `busy` and a stopped session refuses.
 * Unlike «Reiniciar memoria completa», the context epoch stays: a
 * conversation already open may keep what it read until «Reiniciar
 * contexto» — the interface says so.
 */

import { createHash } from "node:crypto";
import type { AcpAgents, AgentRow } from "./agents.js";
import { ManagerResetError } from "./managerReset.js";

/** A memory's file name as the route takes it. */
export const MEMORY_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,126}\.md$/;

export interface MemoryDisk {
	running(agent: AgentRow): Promise<boolean>;
	entries(agent: AgentRow): Promise<{ rel: string; dir: boolean }[]>;
	/** The bytes of a file of `~/.claude` (the index), or null when there is none. */
	read(agent: AgentRow, rel: string): Promise<Buffer | null>;
	remove(agent: AgentRow, rel: string): Promise<boolean>;
	write(agent: AgentRow, rel: string, content: Buffer, baseHash: string): Promise<void>;
}

/**
 * The index without the lines that link to `file` — `[…](file)` or
 * `[…](./file)`, exactly that name: `aa.md` stays when `a.md` goes. Every
 * other byte as it was, line ends included.
 */
export function withoutIndexLine(index: string, file: string): string {
	const links = [`](${file})`, `](./${file})`];
	return index
		.split(/(?<=\n)/)
		.filter((line) => !links.some((l) => line.includes(l)))
		.join("");
}

export async function deleteManagerMemory(
	deps: { acp: AcpAgents; disk: MemoryDisk },
	ownerUserId: string,
	file: string,
): Promise<{ file: string; deleted: boolean; index: "updated" | "unchanged" | "none" }> {
	if (!MEMORY_FILE_RE.test(file) || file === "MEMORY.md" || file.includes(".."))
		throw new ManagerResetError(400, "bad-memory-file");
	const m = await deps.acp.managerOf(ownerUserId);
	if (!m) throw new ManagerResetError(404, "no-manager");
	if (await deps.acp.hasRunning(m)) throw new ManagerResetError(409, "busy");
	if (!(await deps.disk.running(m))) throw new ManagerResetError(409, "session-stopped");
	const entries = await deps.disk.entries(m);
	const own = entries.filter((e) => !e.dir && e.rel.endsWith(`/memory/${file}`));
	const indexes = entries.filter((e) => !e.dir && e.rel.endsWith("/memory/MEMORY.md"));
	let deleted = false;
	for (const e of own) deleted = (await deps.disk.remove(m, e.rel)) || deleted;
	// Its line goes too — also when the file was already gone (a repeated
	// delete completes one that failed between the two steps).
	let index: "updated" | "unchanged" | "none" = "none";
	for (const ix of indexes) {
		const bytes = await deps.disk.read(m, ix.rel);
		if (bytes === null) continue;
		const before = bytes.toString("utf8");
		const after = withoutIndexLine(before, file);
		if (after === before) {
			if (index === "none") index = "unchanged";
			continue;
		}
		const base = createHash("sha256").update(bytes).digest("hex");
		await deps.disk.write(m, ix.rel, Buffer.from(after, "utf8"), base);
		index = "updated";
	}
	if (!own.length && index !== "updated") throw new ManagerResetError(404, "memory-not-found");
	return { file, deleted, index };
}
