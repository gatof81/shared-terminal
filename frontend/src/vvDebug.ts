/**
 * vvDebug.ts — an opt-in diagnostic for the app's height on the phone
 * (#1615: installed on the iPhone's home screen, an empty band stays under
 * the composer; in a Safari tab it does not. Chromium has no standalone iOS
 * mode, so the numbers have to come from the device — the same way #739
 * settled the keyboard). Temporary: it goes away with the fix.
 *
 * In the installed app it is ON by default until its «Cerrar» button: iOS
 * gives the home-screen app its own storage and always opens it at the
 * manifest's start_url, so neither a `?vvdebug=1` typed in Safari nor one
 * in the address (there is none) can reach it. In a browser tab
 * `?vvdebug=1` turns it on and `?vvdebug=0` off, kept in localStorage. It
 * records, at start and at every viewport resize/scroll, focus
 * change and return to the app, the numbers that decide the app's height —
 * display mode, screen, innerHeight, the visual viewport, the layout
 * viewport, 100dvh/100lvh/100svh/100vh and the four safe-area insets
 * measured with probes, what main.ts puts in --app-vh/data-kb, and the boxes
 * of the body and the composer — and shows a small panel with «Copiar registro».
 * Read-only and local: it changes nothing it measures and sends nothing.
 */

import { copyText } from "./clipboard.js";

const KEY = "st-vvdebug";
const MAX = 300;

/**
 * `?vvdebug=1` on, `?vvdebug=0` off, otherwise what this browser last
 * chose; with no choice yet, on only in the installed app (`standalone`).
 */
export function vvDebugEnabled(
	search: string,
	storage: Pick<Storage, "getItem" | "setItem"> | null,
	standalone: boolean,
): boolean {
	const v = new URLSearchParams(search).get("vvdebug");
	try {
		if (v === "1" || v === "0") storage?.setItem(KEY, v);
		const stored = storage?.getItem(KEY);
		return stored === "1" || (stored !== "0" && standalone);
	} catch {
		return v === "1" || (v !== "0" && standalone);
	}
}

/** The panel's «Cerrar»: off for good in this browser (or installed app). */
export function vvDebugDismiss(storage: Pick<Storage, "setItem"> | null): void {
	try {
		storage?.setItem(KEY, "0");
	} catch {
		// Private mode: it comes back on the next launch; nothing else to do.
	}
}

const r = (n: number | undefined | null) => (n === undefined || n === null ? null : Math.round(n));

function box(el: Element | null): [number, number, number] | null {
	if (!el) return null;
	const b = el.getBoundingClientRect();
	return [r(b.top) ?? 0, r(b.bottom) ?? 0, r(b.height) ?? 0];
}

/**
 * Hidden fixed probes: a CSS length is only known once laid out, and
 * `env()` / the viewport units are what the CSS actually sees — not what
 * the JS viewport APIs report, which is the very gap under suspicion.
 */
export function makeProbes(): HTMLElement {
	const wrap = document.createElement("div");
	wrap.id = "vv-debug-probes";
	wrap.setAttribute("aria-hidden", "true");
	Object.assign(wrap.style, {
		position: "fixed",
		top: "0",
		left: "0",
		width: "0",
		height: "0",
		overflow: "hidden",
		visibility: "hidden",
		pointerEvents: "none",
	});
	for (const unit of ["dvh", "lvh", "svh", "vh"]) {
		const p = document.createElement("div");
		p.dataset.probe = unit;
		Object.assign(p.style, { position: "absolute", top: "0", width: "1px", height: `100${unit}` });
		wrap.append(p);
	}
	const inset = document.createElement("div");
	inset.dataset.probe = "safe";
	Object.assign(inset.style, {
		position: "absolute",
		width: "0",
		height: "0",
		paddingTop: "env(safe-area-inset-top)",
		paddingRight: "env(safe-area-inset-right)",
		paddingBottom: "env(safe-area-inset-bottom)",
		paddingLeft: "env(safe-area-inset-left)",
	});
	wrap.append(inset);
	return wrap;
}

function probeHeights(probes: HTMLElement | null): Record<string, number | null> {
	const out: Record<string, number | null> = {};
	for (const unit of ["dvh", "lvh", "svh", "vh"]) {
		const p = probes?.querySelector<HTMLElement>(`[data-probe="${unit}"]`);
		out[unit] = p ? r(p.getBoundingClientRect().height) : null;
	}
	return out;
}

function safeInsets(probes: HTMLElement | null): [number, number, number, number] | null {
	const p = probes?.querySelector<HTMLElement>('[data-probe="safe"]');
	if (!p) return null;
	const cs = getComputedStyle(p);
	const px = (v: string) => r(Number.parseFloat(v) || 0) ?? 0;
	return [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)];
}

/** One line of measurements, compact JSON. */
export function sample(
	ev: string,
	t0: number,
	probes: HTMLElement | null,
): Record<string, unknown> {
	const vv = window.visualViewport;
	const root = document.documentElement;
	const bodyCss = getComputedStyle(document.body);
	const nav = navigator as Navigator & { standalone?: boolean };
	return {
		t: Math.round(performance.now() - t0),
		ev,
		standalone: window.matchMedia?.("(display-mode: standalone)").matches ?? null,
		navStandalone: nav.standalone ?? null,
		ih: window.innerHeight,
		iw: window.innerWidth,
		oh: window.outerHeight,
		vv: vv
			? {
					h: r(vv.height),
					w: r(vv.width),
					top: r(vv.offsetTop),
					pageTop: r(vv.pageTop),
					s: vv.scale,
				}
			: null,
		rootH: root.clientHeight,
		units: probeHeights(probes),
		safe: safeInsets(probes),
		appVh: root.style.getPropertyValue("--app-vh").trim(),
		kb: root.dataset.kb ?? "",
		sy: r(window.scrollY),
		body: box(document.body),
		bodyPad: [
			r(Number.parseFloat(bodyCss.paddingTop)),
			r(Number.parseFloat(bodyCss.paddingBottom)),
		],
		composer: box(document.querySelector(".acp-chat-composer")),
		focus:
			document.activeElement && document.activeElement !== document.body
				? document.activeElement.tagName.toLowerCase()
				: "",
	};
}

function header(): string {
	const meta = (name: string) =>
		document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? "";
	return [
		"vvdebug",
		navigator.userAgent,
		`dpr=${window.devicePixelRatio}`,
		`screen=${screen.width}x${screen.height}`,
		`avail=${screen.availWidth}x${screen.availHeight}`,
		`viewport="${meta("viewport")}"`,
		`statusBar="${meta("apple-mobile-web-app-status-bar-style")}"`,
	].join(" ");
}

export function initVvDebug(): void {
	const standalone = window.matchMedia?.("(display-mode: standalone)").matches ?? false;
	let storage: Storage | null = null;
	try {
		storage = window.localStorage;
	} catch {
		// Storage denied: only the address and the display mode decide.
	}
	const on = vvDebugEnabled(window.location.search, storage, standalone);
	if (!on) return;
	const t0 = performance.now();
	const log: string[] = [];
	const probes = makeProbes();
	const panel = document.createElement("div");
	panel.id = "vv-debug";
	panel.setAttribute("role", "status");
	Object.assign(panel.style, {
		position: "fixed",
		// Under the status bar in standalone mode, where the page draws behind it.
		top: "calc(env(safe-area-inset-top) + 4px)",
		right: "4px",
		zIndex: "2147483647",
		maxWidth: "70vw",
		padding: "4px 6px",
		font: "10px/1.3 ui-monospace, monospace",
		color: "#fff",
		background: "rgba(120, 20, 20, 0.85)",
		borderRadius: "4px",
		whiteSpace: "pre-wrap",
		wordBreak: "break-all",
	});
	const text = document.createElement("div");
	const copy = document.createElement("button");
	copy.type = "button";
	copy.textContent = "Copiar registro";
	const clear = document.createElement("button");
	clear.type = "button";
	clear.textContent = "Borrar";
	const close = document.createElement("button");
	close.type = "button";
	close.textContent = "Cerrar";
	for (const b of [copy, clear, close])
		Object.assign(b.style, { font: "inherit", marginRight: "4px", minHeight: "28px" });
	panel.append(text, copy, clear, close);
	const record = (ev: string) => {
		if (!document.body) return;
		const s = sample(ev, t0, probes.isConnected ? probes : null);
		log.push(JSON.stringify(s));
		if (log.length > MAX) log.shift();
		const vv = s.vv as { h: number; top: number } | null;
		const u = s.units as Record<string, number | null>;
		const body = s.body as [number, number, number] | null;
		text.textContent =
			`${ev} sa=${s.standalone} ih=${s.ih} vv.h=${vv?.h} top=${vv?.top} rootH=${s.rootH}\n` +
			`dvh=${u.dvh} lvh=${u.lvh} svh=${u.svh} safe=${JSON.stringify(s.safe)}\n` +
			`appVh=${s.appVh} kb=${s.kb} body=${JSON.stringify(body)} comp=${JSON.stringify(s.composer)}`;
	};
	// The clipboard fallback focuses a hidden textarea: not an event to record.
	let copying = false;
	copy.addEventListener("click", () => {
		copying = true;
		void copyText([header(), ...log].join("\n"), copy).then((ok) => {
			copying = false;
			copy.textContent = ok ? "Copiado ✓" : "No se pudo copiar";
			setTimeout(() => {
				copy.textContent = "Copiar registro";
			}, 1500);
		});
	});
	clear.addEventListener("click", () => {
		log.length = 0;
		record("clear");
	});
	close.addEventListener("click", () => {
		vvDebugDismiss(storage);
		panel.remove();
		probes.remove();
	});
	const attach = () => {
		if (!probes.isConnected) document.body.appendChild(probes);
		if (!panel.isConnected) document.body.appendChild(panel);
		record("start");
		// The installed app settles its viewport after launch: sample that too.
		for (const ms of [300, 1000, 3000]) setTimeout(() => record(`start+${ms}`), ms);
	};
	if (document.body) attach();
	else document.addEventListener("DOMContentLoaded", attach);
	window.visualViewport?.addEventListener("resize", () => record("vv-resize"));
	window.visualViewport?.addEventListener("scroll", () => record("vv-scroll"));
	window.addEventListener("scroll", () => record("win-scroll"), { passive: true });
	window.addEventListener("resize", () => record("win-resize"));
	window.addEventListener("orientationchange", () => record("orientation"));
	window.addEventListener("pageshow", () => record("pageshow"));
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") record("visible");
	});
	document.addEventListener("focusin", (e) => {
		// Ignore the panel's own buttons and the copy's hidden textarea.
		if (copying || panel.contains(e.target as Node)) return;
		record("focusin");
		// iOS moves the viewport a few hundred ms after focus: sample the settle too.
		for (const ms of [300, 1000]) setTimeout(() => record(`focus+${ms}`), ms);
	});
	document.addEventListener("focusout", (e) => {
		if (copying || panel.contains(e.target as Node)) return;
		record("focusout");
		for (const ms of [300, 1000]) setTimeout(() => record(`blur+${ms}`), ms);
	});
}
