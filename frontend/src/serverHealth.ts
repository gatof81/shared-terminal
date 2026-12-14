/**
 * Free space under which Resumen warns about the workspaces' disk: twice the
 * 15 GiB below which the nightly backup refuses to run (`MIN_FREE_GB` in
 * ops/backup/st-backup-nas.sh), so the warning comes while there is still
 * room to act before a night goes without a backup.
 */
export const DISK_WARN_FREE_BYTES = 30 * 1024 ** 3;

/** The disk of `/admin/stats` is short of room; unread (null) warns nothing. */
export function diskLow(
	disk: { freeBytes: number; totalBytes: number } | null | undefined,
): boolean {
	return disk != null && disk.freeBytes < DISK_WARN_FREE_BYTES;
}

/** The server's physical memory, as Resumen says it. */
export const SERVER_MEM_BYTES = 32 * 1024 ** 3;
// Fixed (75 % of SERVER_MEM_BYTES): /admin/stats does not expose the host's memory.
export const MEM_WARN_USED_BYTES = 24 * 1024 ** 3;

/**
 * What the running sessions use (`resources.totalMemBytes` of /admin/stats)
 * is past the warning line. Their caps add up to more than the server has, so
 * no single cap stops the host running out. A partial total (sessions whose
 * stats could not be read) is judged as it is: it can only fall short.
 */
export function memHigh(resources: { totalMemBytes: number } | null | undefined): boolean {
	return resources != null && resources.totalMemBytes > MEM_WARN_USED_BYTES;
}
