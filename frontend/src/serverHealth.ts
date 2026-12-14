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
