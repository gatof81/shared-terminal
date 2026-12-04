// previewPorts.ts — «Abrir ↗» for a session's exposed ports (#149,
// r4-design §5): which port belongs to which work (a port inside a work's
// range `portBase … +99` is that work's; outside every range, the principal
// workspace's — NAV-7), the link that opens it, and the piece Herramientas'
// strip shows. Nothing is checked before the click (O-4): a private port with
// nothing listening answers the dispatcher's «Nada escucha» page.
//
// The ports are GET /sessions/:id/ports (`url` per port, null everywhere when
// the server has no PORT_PROXY_BASE_DOMAIN), read once per session and again
// after the ports dialog saves (`st:ports-changed`). Exposing stays explicit:
// only in that dialog, private by default.

import { type AcpWork, getSessionPorts } from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { showToast } from "./components/toast.js";
import { el } from "./ui.js";

export interface ExposedPort {
	container: number;
	public: boolean;
	url: string | null;
}

const cache = new Map<string, ExposedPort[]>();
const inFlight = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

/** Told when a session's ports were (re)read. */
export function onPorts(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

/** The session's exposed ports as last read; null until read (a read starts). */
export function sessionPorts(sessionId: string): ExposedPort[] | null {
	const got = cache.get(sessionId);
	if (got) return got;
	void readPorts(sessionId);
	return null;
}

export function readPorts(sessionId: string): Promise<void> {
	const running = inFlight.get(sessionId);
	if (running) return running;
	const p = getSessionPorts(sessionId)
		.then(
			(d) => {
				cache.set(
					sessionId,
					d.ports.map((x) => ({
						container: x.container,
						public: x.public,
						url: typeof x.url === "string" ? x.url : null,
					})),
				);
				for (const l of listeners) l();
			},
			() => {
				/* a row without its preview says less, nothing wrong; the next show retries */
			},
		)
		.finally(() => inFlight.delete(sessionId));
	inFlight.set(sessionId, p);
	return p;
}

/** Logout: nothing of this account stays. */
export function resetPorts(): void {
	cache.clear();
}

if (typeof window !== "undefined")
	window.addEventListener("st:ports-changed", (e) => {
		const sid = (e as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
		if (sid) void readPorts(sid);
	});

/** A work's range holds the port (cleaned works hold nothing). */
export function inRange(w: Pick<AcpWork, "portBase" | "state">, port: number): boolean {
	return (
		w.state !== "cleaned" &&
		typeof w.portBase === "number" &&
		port >= w.portBase &&
		port <= w.portBase + 99
	);
}

/** The work a port belongs to (null: the principal workspace). */
export function ownerOf(works: readonly AcpWork[], port: number): AcpWork | null {
	return works.find((w) => inRange(w, port)) ?? null;
}

/** The ports of `work` (null: the principal's — outside every work's range). */
export function portsOf(
	ports: readonly ExposedPort[],
	works: readonly AcpWork[],
	work: string | null,
): ExposedPort[] {
	return ports
		.filter((p) => (ownerOf(works, p.container)?.id ?? null) === work)
		.sort((a, b) => a.container - b.container);
}

/**
 * «Abrir ↗» (CMP-2: the one link to another tab): the URL only in the
 * title and in «Copiar enlace», never as the text — `p20074-<sid>.<base>`
 * says nothing to the person.
 */
export function openLink(port: ExposedPort, owner: string, text = "Abrir ↗"): HTMLAnchorElement {
	const a = el("a", "preview-open", text);
	a.href = port.url ?? "#";
	a.target = "_blank";
	a.rel = "noopener";
	a.title = port.url ?? "";
	a.setAttribute(
		"aria-label",
		`Abrir el puerto ${port.container} de ${owner} en una pestaña nueva`,
	);
	return a;
}

async function copy(url: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(url);
		showToast("Enlace copiado");
	} catch {
		showToast("No se pudo copiar el enlace", true);
	}
}

/**
 * Herramientas' piece, after «puertos 20000–20099» (§5.2): one port and its
 * «Abrir ↗»; several behind a menu (open / copy, one per row); none and the
 * way to expose one; no base domain; a stopped session. `ports` null: not
 * read yet — nothing (no false «ninguno expuesto»).
 */
export function previewPiece(opts: {
	ports: readonly ExposedPort[] | null;
	running: boolean;
	owner: string;
	expose: (opener: HTMLElement) => void;
}): HTMLElement | null {
	const { ports, running, owner } = opts;
	if (ports === null) return null;
	const box = el("span", "tools-strip-fact preview-piece");
	if (!running) {
		box.textContent = "sesión detenida";
		return box;
	}
	if (ports.length === 0) {
		box.append(el("span", "preview-none", "ninguno expuesto"), " ");
		const b = el("button", "ov-link preview-expose", "Exponer un puerto…");
		b.type = "button";
		b.addEventListener("click", () => opts.expose(b));
		box.append(b);
		return box;
	}
	if (ports.every((p) => p.url === null)) {
		const s = el("span", "preview-none", "sin preview en este servidor");
		s.title = "El servidor no tiene un dominio para los puertos (PORT_PROXY_BASE_DOMAIN)";
		box.append(s);
		return box;
	}
	const first = ports[0]!;
	if (ports.length === 1) {
		box.append(`preview :${first.container} `, openLink(first, owner));
		return box;
	}
	const more = el(
		"button",
		"ov-link preview-more",
		`preview :${first.container} y ${ports.length - 1} más ▾`,
	);
	more.type = "button";
	more.setAttribute("aria-haspopup", "menu");
	more.addEventListener("click", () =>
		openActionMenu({
			title: `Puertos de ${owner}`,
			opener: more,
			anchor: more,
			items: ports.flatMap((p, i) => [
				{
					id: `o:${p.container}`,
					label: `Abrir :${p.container} ↗`,
					...(p.public ? { hint: "público" } : {}),
					enabled: p.url !== null,
					...(i > 0 ? { sepBefore: true } : {}),
				},
				{
					id: `c:${p.container}`,
					label: `Copiar enlace de :${p.container}`,
					enabled: p.url !== null,
				},
			]),
			onPick: (id) => {
				const port = ports.find((p) => p.container === Number(id.slice(2)));
				if (!port?.url) return;
				// In the pick's own click: the browser allows the new tab.
				if (id.startsWith("o:")) window.open(port.url, "_blank", "noopener");
				else void copy(port.url);
			},
		}),
	);
	box.append(more);
	return box;
}
