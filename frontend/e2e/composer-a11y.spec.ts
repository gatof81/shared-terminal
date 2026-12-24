// Batch 3 of the UX audit (#122, #907 comment 7354262003, mejoras 5 y 8):
// long @names in the composer's menus and chips, and the topic for a
// keyboard and a screen reader — «Ir al mensaje» first, each message named
// «@autor, hh:mm», the app's focus ring everywhere.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";
import { expectPx } from "./px.js";

const WEB = PROJECT_IDS.web;
const P = "#project-view .ps-topic";
const LONGS = [
	"seguridad-cumplimiento-normas-ok",
	"frontend-accesibilidad-y-diseno1",
	"plataforma-infraestructura-cloud",
];
const LONG_TOPIC = "Optimización de CI ".repeat(7).slice(0, 120).trim();

function seedLong(backend: MockBackend): void {
	backend.enableConversations();
	const arq = backend.acpAgents.find((a) => a.name === "arq")!;
	for (const [i, name] of LONGS.entries())
		backend.acpAgents.push({ ...arq, name, sessionId: `${arq.sessionId}-l${i}` });
	// The first one busy in a topic with a 120-character title.
	backend.acpConversations.find((c) => c.id === CONV_IDS.ci)!.title = LONG_TOPIC;
	const run = backend.addAcpMessage({
		to_id: LONGS[0]!,
		body: `@${LONGS[0]} trabajá`,
		state: "running",
		project_id: WEB,
		conversation_id: CONV_IDS.ci,
	});
	backend.acpAgents.find((a) => a.name === LONGS[0])!.running = [run.id];
	backend.acpAgents.find((a) => a.name === LONGS[0])!.runningIn = [
		{ id: run.id, conversationId: CONV_IDS.ci, work: null },
	];
}

const outline = (page: Page, sel: string) =>
	page
		.locator(sel)
		.first()
		.evaluate((e) => {
			const s = getComputedStyle(e);
			return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`;
		});

test.describe("composer with long names (#122, mejora 5)", () => {
	test("«@»: every face 22×22; «+»: rows of one height, the state on one line; «Para» chips cut at 14ch with a title and a fade", async ({
		app,
		backend,
		page,
	}) => {
		seedLong(backend);
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.backend}`);
		const input = page.locator(`${P} .acp-chat-input`);
		await expect(input).toBeEnabled();

		// The «@» menu.
		await input.fill("@");
		const mention = page.locator(`${P} .acp-mention-menu`);
		await expect(mention).toBeVisible();
		const faces = mention.locator(".acp-mention-row > .acp-avatar");
		expect(await faces.count()).toBeGreaterThanOrEqual(LONGS.length);
		for (const b of await faces.evaluateAll((els) =>
			els.map((e) => [e.getBoundingClientRect().width, e.getBoundingClientRect().height]),
		))
			expect(b).toEqual([22, 22]);
		await input.fill("");

		// The «+» menu.
		await page.locator(`${P} .acp-pick-btn`).click();
		const rows = page.locator(`${P} .acp-pick-menu .acp-pick-row`);
		await expect(rows.first()).toBeVisible();
		const heights = await rows.evaluateAll((els) =>
			els.map((e) => e.getBoundingClientRect().height),
		);
		expect(new Set(heights).size).toBe(1);
		expectPx(heights[0], app.mobile ? 44 : 40);
		const busy = page.locator(`${P} .acp-pick-row[data-agent="${LONGS[0]}"] .acp-pick-state`);
		await expect(busy).toContainText("ocupado");
		expect(await busy.evaluate((e) => getComputedStyle(e).whiteSpace)).toBe("nowrap");
		expect(await busy.evaluate((e) => getComputedStyle(e).textOverflow)).toBe("ellipsis");
		expect(await busy.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);

		// Pick the three long ones: three chips.
		for (const name of LONGS)
			await page.locator(`${P} .acp-pick-row[data-agent="${name}"]`).click();
		await app.escape();
		const chips = page.locator(`${P} .acp-to-chips .acp-chip:not(.acp-chip-team)`);
		await expect(chips).toHaveCount(LONGS.length);
		for (const [i, name] of LONGS.entries()) {
			const n = chips.nth(i).locator(".acp-chip-name");
			await expect(n).toHaveAttribute("title", `@${name}`);
			const w = await n.evaluate((e) => {
				const probe = document.createElement("span");
				probe.style.cssText = "position:absolute;visibility:hidden;width:14ch";
				e.appendChild(probe);
				const ch14 = probe.getBoundingClientRect().width;
				probe.remove();
				return e.getBoundingClientRect().width - ch14;
			});
			expect(w).toBeLessThanOrEqual(0.5);
		}
		// On a phone they overflow the row: the fade says there is more.
		if (app.mobile) {
			const box = page.locator(`${P} .acp-to-chips`);
			await expect(box).toHaveClass(/is-overflowing/);
			expect(await box.evaluate((e) => getComputedStyle(e).maskImage)).toContain("gradient");
		}
		expect(app.errors).toEqual([]);
	});
});

test.describe("the topic for a keyboard and a reader (#122, mejora 8)", () => {
	test("one Tab from the load: «Ir al mensaje»; Enter: the composer", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.ui}`);
		await expect(page.locator(`${P} .acp-chat-input`)).toBeEnabled();
		// The topic opens with its heading focused (for a reader): one Tab from there.
		await expect(page.locator("#ps-topic-title")).toBeFocused();
		await page.keyboard.press("Tab");
		const skip = page.locator(".skip-link:focus");
		await expect(skip).toHaveText("Ir al mensaje");
		await expect(skip).toBeInViewport();
		await page.keyboard.press("Enter");
		await expect(page.locator(`${P} .acp-chat-input`)).toBeFocused();
		// The board: «Ir al tablero».
		backend.enableTasks();
		await page.evaluate((h) => {
			location.hash = h;
		}, `#/projects/${WEB}/tasks`);
		// From the board's heading (where a reader starts): one Tab.
		await expect(page.locator("#ps-board-title")).toBeVisible();
		await page.locator("#ps-board-title").focus();
		await page.keyboard.press("Tab");
		await expect(skip).toHaveText("Ir al tablero");
		await page.keyboard.press("Enter");
		await expect(page.locator("#project-view .tb-scroll")).toBeFocused();
	});

	test("each message is an article named «@autor, hh:mm», without the avatar's initial", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.ui}`);
		const arts = page.locator(`${P} .acp-chat-thread article`);
		await expect(arts.first()).toBeVisible();
		for (const name of await arts.evaluateAll((els) =>
			els.map((e) => e.getAttribute("aria-label")),
		))
			expect(name).toMatch(/^(@[a-z0-9-]+|Vos|Shared Terminal), \d\d:\d\d$/);
		await expect(page.getByRole("article", { name: "@arq, 10:15" })).toBeVisible();
		// Every face in the thread is hidden from the reader.
		for (const h of await page
			.locator(`${P} .acp-chat-thread .acp-avatar`)
			.evaluateAll((els) => els.map((e) => e.closest("[aria-hidden='true']") !== null)))
			expect(h).toBe(true);
	});

	test("the recipient check, a link button and ☰ show the app's 2-px accent ring", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.ui}`);
		await expect(page.locator(`${P} .acp-rs-check`).first()).toBeVisible();
		const ring = "solid 2px rgb(88, 166, 255)";
		// A keyboard focus (focus-visible): a key first, then the focus.
		for (const sel of [`${P} .acp-rs-check`, `${P} .acp-link`, "#sidebar-toggle"]) {
			const l = page.locator(sel).first();
			if (!(await l.isVisible())) continue;
			await page.keyboard.press("Shift");
			await l.focus();
			expect(await outline(page, sel), sel).toBe(ring);
		}
	});
});
