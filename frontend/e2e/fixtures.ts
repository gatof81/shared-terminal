/**
 * fixtures.ts — the e2e test base: a fresh MockBackend per test, the
 * page's clock pinned to the seed's "now" (relative dates stay stable),
 * the vendored fonts forced on every element (identical rendering on
 * every machine), and an `app` helper that knows how to drive the two
 * layouts — desktop and the mobile drawers — so a spec reads the same
 * for both projects.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { MockBackend, type USERS } from "./mockBackend.js";

/** The seed data is stamped around 2026-10-31T10:00Z; the page's clock sits 30 min later. */
export const FIXED_NOW = "2026-10-31T10:30:00Z";

export type View = "terminal" | "files" | "git";

const FONTS_DIR = fileURLToPath(new URL("./fonts/", import.meta.url));
// The faces go in from their bytes (FontFace + ArrayBuffer), not from an
// @font-face url(): a url() face loads when text first needs it, AFTER the
// first layout, and what was laid out with the fallback's metrics does not
// always follow the swap — a <select>'s text stayed 1 px off for good
// (task #241), so a capture depended on whether the font beat the app's first
// render. A face built from bytes is `loaded` the moment it is added, before
// the document has any content.
const FONT_FACES = [
	{ family: "E2E Sans", file: "LiberationSans-Regular.ttf", weight: "400" },
	{ family: "E2E Sans", file: "LiberationSans-Bold.ttf", weight: "500 800" },
	{ family: "E2E Mono", file: "LiberationMono-Regular.ttf", weight: "400" },
].map((f) => ({ ...f, data: readFileSync(path.join(FONTS_DIR, f.file)).toString("base64") }));
// Monospace is decided by the class NAME, not by the element's real
// font-family: a text the app draws in mono must carry «mono» or «code» in a
// class (e.g. `ov-work-mono`), or the captures show it in sans.
const FONT_CSS = `
* { font-family: "E2E Sans" !important; }
pre, code, kbd, [class*="code"], [class*="diff"], [class*="mono"], .xterm, #key-bar button { font-family: "E2E Mono" !important; }
`;

async function installFonts(page: Page): Promise<void> {
	await page.addInitScript(
		({ css, faces }: { css: string; faces: typeof FONT_FACES }) => {
			for (const f of faces) {
				const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
				document.fonts.add(new FontFace(f.family, bytes, { weight: f.weight }));
			}
			const inject = () => {
				const style = document.createElement("style");
				style.id = "e2e-fonts";
				style.textContent = css;
				document.head.appendChild(style);
			};
			if (document.head) inject();
			else document.addEventListener("DOMContentLoaded", inject);
		},
		{ css: FONT_CSS, faces: FONT_FACES },
	);
}

export class App {
	readonly errors: string[] = [];

	constructor(
		readonly page: Page,
		readonly backend: MockBackend,
		readonly mobile: boolean,
	) {
		page.on("pageerror", (err) => this.errors.push(String(err)));
	}

	/** Open the user menu: the avatar, or under 400 px the drawer's «Cuenta» row. */
	async openUserMenu(): Promise<void> {
		if (await this.page.locator("#user-menu-btn").isVisible()) {
			await this.page.click("#user-menu-btn");
		} else {
			await this.openSidebar();
			await this.page.click("#sidebar-account-btn");
		}
		await expect(this.page.locator('[role="menu"].action-menu')).toBeVisible();
	}

	/**
	 * Pick an entry of the user menu by its id (templates, invites,
	 * my-groups, admin, notifications, logout): from the avatar, or under
	 * 400 px from the drawer's «Cuenta» row.
	 */
	async appMenu(id: string): Promise<void> {
		await this.openUserMenu();
		await this.page.locator(`[role="menu"].action-menu [data-action="${id}"]`).click();
	}

	/** Load the app at `/` (optionally with a hash) already authenticated as `user`. */
	async login(user: keyof typeof USERS, hash = ""): Promise<void> {
		this.backend.loginAs(user);
		await this.page.goto(`/${hash}`);
		await expect(this.page.locator("#app-view")).toBeVisible();
		// The session list is the first thing the app loads after auth; a
		// deep link is consumed right after it lands.
		await expect
			.poll(() =>
				this.backend.requests.some((r) => r.method === "GET" && r.path.startsWith("/sessions")),
			)
			.toBe(true);
	}

	/** The login form, as a person would use it. */
	async loginViaForm(username: string, password = "pw"): Promise<void> {
		await this.page.goto("/");
		await expect(this.page.locator("#auth-view")).toBeVisible();
		await this.page.fill("#auth-username", username);
		await this.page.fill("#auth-password", password);
		await this.page.click("#auth-submit");
	}

	/**
	 * A session's row by the session's name: shown on a session's row; on an
	 * agent's row (the tree, UX iter3 §1) the row shows "@agent" and the
	 * session's name is its `data-session-name` (tooltip, accessible name).
	 */
	sessionRow(name: string) {
		return this.page
			.locator("#session-list .session-item", {
				has: this.page.locator(".session-name", { hasText: new RegExp(`^${name}$`) }),
			})
			.or(
				this.page.locator("#session-list .session-item", {
					has: this.page.locator(`.session-select[data-session-name="${name}"]`),
				}),
			);
	}

	async openSidebar(): Promise<void> {
		if (!this.mobile) return;
		// The phone's home (an address that names nothing): the list is the screen.
		if (await this.page.locator("body").evaluate((b) => b.classList.contains("home-on"))) return;
		const main = this.page.locator("main");
		if (!(await main.evaluate((el) => el.classList.contains("sidebar-open")))) {
			await this.page.click("#sidebar-toggle");
		}
		await expect(main).toHaveClass(/sidebar-open/);
		// The drawer slides in (0.2 s): a row clicked mid-slide is "not stable".
		await expect(this.page.locator("#sidebar")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
	}

	/** The Sessions section's ⋯ (the sidebar tree): Show/Hide terminated. */
	async showTerminated(): Promise<void> {
		await this.openSidebar();
		await this.page.locator(".sgroup-sessions .ssection-menu").click();
		await this.page.getByRole("menuitem", { name: /^Mostrar terminadas/ }).click();
		await expect(this.page.locator("#show-terminated-toggle")).toBeChecked();
	}

	/** The Sessions section's ⋯ → Refresh: re-reads the session list. */
	async refreshSessions(): Promise<void> {
		await this.openSidebar();
		await this.page.locator(".sgroup-sessions .ssection-menu").click();
		await this.page.getByRole("menuitem", { name: /^Actualizar/ }).click();
	}

	async sidebarOpen(): Promise<boolean> {
		return this.page.locator("main").evaluate((el) => el.classList.contains("sidebar-open"));
	}

	/**
	 * Select a session from the sidebar and wait for it to become active (the
	 * bar names it; an agent's session shows "@agent" there, the session's
	 * name being its `data-session-name`).
	 */
	async openSession(name: string): Promise<void> {
		await this.openSidebar();
		await this.sessionRow(name).click();
		await expect(this.page.locator("#terminal-toolbar")).toHaveAttribute("data-session-name", name);
	}

	/**
	 * An ACP agent's settings dialog, from the bar's ⋯ ("Ajustes del agente",
	 * acpSettings.ts). Returns the ⋯ (Escape gives the focus back to it).
	 */
	async openAgentSettings(): Promise<Locator> {
		const more = this.page.locator("#session-menu-btn");
		await more.click();
		await this.page.getByRole("menuitem", { name: /^Ajustes del agente/ }).click();
		return more;
	}

	/** Wait until the active session's terminal has attached and painted the mock's prompt. */
	async expectTerminalReady(): Promise<void> {
		await expect(this.page.locator("#terminal-container .tab-pane.active .xterm")).toBeVisible();
		await expect
			.poll(() => this.backend.terminalSockets.filter((s) => !s.closed).length)
			.toBeGreaterThan(0);
		// The welcome banner the mock writes on attach, rendered by xterm.
		await expect(this.page.locator("#terminal-container .tab-pane.active")).toContainText(
			"Welcome",
		);
	}

	async currentView(): Promise<View> {
		for (const v of ["files", "git"] as const) {
			if (await this.page.locator(`#${v}-view`).isVisible()) return v;
		}
		return "terminal";
	}

	/** Switch views with the session bar's view tabs (on screen on every view). */
	async switchView(view: View): Promise<void> {
		const current = await this.currentView();
		if (current === view) return;
		await this.page.click(`#view-${view}-btn`);
		await this.expectView(view);
	}

	async expectView(view: View): Promise<void> {
		for (const v of ["files", "git"] as const) {
			const overlay = this.page.locator(`#${v}-view`);
			if (v === view) await expect(overlay).toBeVisible();
			else await expect(overlay).toBeHidden();
		}
		if (view === "terminal") {
			// Either a live pane or the state panel (stopped / no tabs / lost socket).
			await expect(
				this.page.locator("#terminal-container, #terminal-state").filter({ visible: true }),
			).toHaveCount(1);
		}
	}

	toast(text: string | RegExp) {
		return this.page.locator("#toast .toast-item", { hasText: text });
	}

	/** Escape, as a keyboard user presses it (on whatever has focus). */
	async escape(): Promise<void> {
		await this.page.keyboard.press("Escape");
	}
}

/**
 * No WebGL in WebKit. Chromium drops it by launch flag (playwright.config.ts)
 * so xterm falls back to its DOM renderer, whose rows are text the specs read;
 * WebKit has no such flag, so the context request itself answers null and
 * xterm's WebGL addon fails over the same way.
 */
async function disableWebGl(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const getContext = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (
			this: HTMLCanvasElement,
			type: string,
			...rest: unknown[]
		) {
			if (/webgl/i.test(type)) return null;
			return (getContext as (...a: unknown[]) => unknown).call(this, type, ...rest);
		} as typeof getContext;
	});
}

/**
 * Requests a test may make without a mock route, as exact "METHOD /path"
 * (no query string). Only for admin/*, invites, templates and
 * auth/register, which are not mocked on purpose: they wait on X1's
 * decision about multi-user («espera la decisión de X1 sobre el
 * multiusuario») — if those screens go away, a mock would be deleted with
 * them. Today no spec requests any of them, so the list is empty. A spec
 * that requests one in passing (loading a screen) adds it here, with that
 * reason, instead of a mock route; anything else gets a mock route.
 */
const UNMOCKED_TOLERATED: ReadonlySet<string> = new Set<string>([]);

export const test = base.extend<{ backend: MockBackend; app: App }>({
	backend: async ({ page, browserName }, use) => {
		const backend = new MockBackend();
		await backend.install(page);
		await installFonts(page);
		if (browserName === "webkit") await disableWebGl(page);
		await page.clock.setFixedTime(FIXED_NOW);
		await use(backend);
		// A route the mock does not know answers 501 (mockBackend.ts,
		// `notMocked`); a test that got one passed against an answer no
		// backend gives. Mock the route with the backend's real shape.
		const unmocked = backend.unmocked
			.map((r) => `${r.method} ${r.path}`)
			.filter((r) => !UNMOCKED_TOLERATED.has(r));
		expect(unmocked, "requests the e2e mock does not know (501 not-mocked)").toEqual([]);
	},
	app: async ({ page, backend, isMobile }, use) => {
		const app = new App(page, backend, isMobile === true);
		await use(app);
		expect(app.errors, "uncaught errors in the page").toEqual([]);
	},
});

export { expect };
