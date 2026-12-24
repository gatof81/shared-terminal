// Batch 4 of the UX audit (#123, #907 comment 7354262003 B + mejora 7,
// DESIGN.md §12): what enters and leaves animates with the motion tokens —
// a dialog, an anchored menu from its trigger's corner, the phone's drawer
// and its backdrop —, reduced motion keeps only a short fade, and a view
// switch animates nothing (no resize either: terminal-invariant.spec).
// Read from the running transitions (getAnimations), not from pixels.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS, SESSION_IDS } from "./mockBackend.js";

/** The transition an element's current state declares (property → [s, easing]). */
const declared = (l: Locator): Promise<Record<string, [number, string]>> =>
	l.evaluate((e) => {
		const cs = getComputedStyle(e);
		const props = cs.transitionProperty.split(", ");
		const durs = cs.transitionDuration.split(", ").map((d) => Number.parseFloat(d) * 1000);
		const eases = cs.transitionTimingFunction.split(/,\s*(?![^(]*\))/);
		const out: Record<string, [number, string]> = {};
		props.forEach((p, i) => {
			out[p] = [durs[i % durs.length]!, eases[i % eases.length]!.trim()];
		});
		return out;
	});

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_DRAWER = "cubic-bezier(0.32, 0.72, 0, 1)";

async function openNewSession(page: Page, app: { openSidebar: () => Promise<void> }) {
	await app.openSidebar();
	await page.click("#new-session-btn");
}

test.describe("motion (#123)", () => {
	test("the tokens are DESIGN.md §12's", async ({ app, page }) => {
		await app.login("alice");
		// Compared as numbers: a browser may serialise them differently.
		const t = await page.evaluate(() => {
			const s = getComputedStyle(document.documentElement);
			const num = (v: string) => (v.match(/-?[\d.]+/g) ?? []).map(Number);
			const ms = (v: string) =>
				v.trim().endsWith("ms") ? Number.parseFloat(v) : Number.parseFloat(v) * 1000;
			return {
				out: num(s.getPropertyValue("--ease-out")),
				drawer: num(s.getPropertyValue("--ease-drawer")),
				durs: ["--dur-fast", "--dur-modal", "--dur-sheet", "--dur-drawer"].map((n) =>
					ms(s.getPropertyValue(n)),
				),
			};
		});
		expect(t).toEqual({
			out: [0.23, 1, 0.32, 1],
			drawer: [0.32, 0.72, 0, 1],
			durs: [150, 200, 240, 280],
		});
	});

	test("a dialog enters with opacity and scale (a sheet on a phone) and leaves with opacity in 150 ms", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await openNewSession(page, app);
		const card = page.locator("#new-session-modal > .modal-card");
		const dur = app.mobile ? 240 : 200;
		const ease = app.mobile ? EASE_DRAWER : EASE_OUT;
		const open = await declared(card);
		expect(open.opacity).toEqual([dur, ease]);
		expect(open.transform).toEqual([dur, ease]);
		await card.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
		await app.escape();
		// It leaves with opacity only, shorter.
		const closed = await declared(card);
		expect(Object.keys(closed)).toEqual(["opacity"]);
		expect(closed.opacity![0]).toBe(app.mobile ? 200 : 150);
		await expect(page.locator("#new-session-modal")).toBeHidden();
	});

	test("an anchored menu enters in 150 ms from its trigger's corner", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ui}`);
		const btn = page.locator("#project-view .ps-topic .acp-msg-menu").first();
		await btn.click();
		const menu = page.locator(".action-menu-anchored");
		await expect(menu).toBeVisible();
		const runs = await declared(menu);
		expect(runs.opacity).toEqual([150, EASE_OUT]);
		expect(runs.transform).toEqual([150, EASE_OUT]);
		// A row's ⋯ (anchorAlign "end"): from the top right corner.
		const origin = await menu.evaluate((e) => {
			const [x, y] = getComputedStyle(e).transformOrigin.split(" ").map(Number.parseFloat);
			// The layout width, which the origin is measured against: the
			// bounding box is scaled mid-entry (.97 → 1) and read narrower.
			return { x, y, w: (e as HTMLElement).offsetWidth };
		});
		expect(origin.y).toBe(0);
		expect(Math.abs(origin.x! - origin.w)).toBeLessThan(1);
	});

	test("the phone's drawer: 280 ms on the drawer curve, the backdrop fades in 200 ms", async ({
		app,
		page,
	}) => {
		test.skip(!app.mobile, "a phone's drawer");
		await app.login("alice", `#/sessions/${SESSION_IDS.running}`);
		await app.openSidebar();
		expect(await declared(page.locator("#sidebar"))).toEqual({ transform: [280, EASE_DRAWER] });
		expect((await declared(page.locator("#sidebar-backdrop"))).opacity).toEqual([200, EASE_OUT]);
	});

	test("reduced motion: only opacity, in 100 ms; the drawer does not slide", async ({
		app,
		page,
	}) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await app.login("alice");
		await openNewSession(page, app);
		const card = await declared(page.locator("#new-session-modal > .modal-card"));
		expect(Object.keys(card).sort()).toEqual(["display", "opacity"]);
		expect(card.opacity![0]).toBeLessThanOrEqual(100);
		await app.escape();
		if (app.mobile) {
			await app.openSidebar();
			// Nothing slides: every declared duration is 0.
			for (const [d] of Object.values(await declared(page.locator("#sidebar")))) expect(d).toBe(0);
		}
	});

	test("a view switch animates nothing in the terminal's area", async ({ app, page }) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		for (const v of ["files", "git", "terminal"] as const) {
			await app.switchView(v);
			const n = await page.evaluate(
				() =>
					document
						.getAnimations()
						.filter((a) => {
							const t = (a.effect as KeyframeEffect | null)?.target;
							// xterm's own cursor blink is the terminal's, not the UI's.
							return (
								t instanceof Element &&
								t.closest("#terminal-area") !== null &&
								t.closest(".xterm") === null
							);
						})
						.filter((a) => !String((a as CSSAnimation).animationName ?? "").includes("spin"))
						.length,
			);
			expect(n, `switch to ${v}`).toBe(0);
		}
	});
});
