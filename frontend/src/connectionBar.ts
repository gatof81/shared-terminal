// connectionBar.ts — «Sin conexión con el servidor · reintentando…» (#907
// mejora 3, A3): one bar at the top of the content, on every screen, once
// three reads of the session list in a row failed (the poll every 5 s, or a
// read stalled for three ticks); gone with the first good one. Over the
// content, out of the flow: it never changes the terminal's box (zero
// resize). While it shows, the live socket's own banner (acpLiveBanner.ts)
// says nothing — one bar, the server's message wins.

const SHOW_AFTER_MISSES = 3;

let misses = 0;
let bar: HTMLElement | null = null;
const listeners = new Set<() => void>();

export function serverDown(): boolean {
	return misses >= SHOW_AFTER_MISSES;
}

/** Whether any read is failing now (the poll then reads on every tick). */
export function serverMissing(): boolean {
	return misses > 0;
}

export function onServerDown(fn: () => void): void {
	listeners.add(fn);
}

function paint(): void {
	const down = serverDown();
	if (bar) bar.textContent = down ? "Sin conexión con el servidor · reintentando…" : "";
	for (const l of listeners) l();
}

/** One read of the session list: answered or not. */
export function noteServerRead(ok: boolean): void {
	const before = serverDown();
	misses = ok ? 0 : misses + 1;
	if (serverDown() !== before || ok) paint();
}

/** A read that has not answered for three ticks counts as three misses. */
export function noteServerStalled(): void {
	const before = serverDown();
	misses = Math.max(misses, SHOW_AFTER_MISSES);
	if (!before) paint();
}

/** The bar, placed once in `main` (styles: over the content column). */
export function mountConnectionBar(into: HTMLElement): void {
	if (bar) return;
	bar = document.createElement("p");
	bar.id = "conn-bar";
	// A live region stays in the tree (empty, CSS collapses it).
	bar.setAttribute("role", "status");
	into.append(bar);
	paint();
}
