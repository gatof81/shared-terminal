// inboxOpen.ts — opens Pendientes without importing acpInbox.ts (#1535).
// taskParts and topicActions open it, and acpInbox imports what reaches
// them (taskActions, topicActions): a direct import closed that cycle.
// acpInbox registers its opener when it loads; main.ts imports it at
// startup, so nobody can click before it is there.

type Opener = (opener?: Element | null, opts?: { question?: number }) => void;

let open: Opener = () => {};

export function registerInboxOpener(fn: Opener): void {
	open = fn;
}

export function openInbox(opener?: Element | null, opts?: { question?: number }): void {
	open(opener, opts);
}
