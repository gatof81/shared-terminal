// Batch 1 of the UX audit (#120, #907 comment 7354102530), on the phone:
// M1 a recipient row's «Revisar interrupción» stays on screen with a
// 32-character @agent; M2 the native floor (no tap flash, no document
// overscroll, no hover left behind by a tap) without touching the inner
// scroll of the thread or the terminal; M3 Pendientes' tab counts whole.
// What emulation cannot prove (the feel on a real iPhone / Android) is
// not claimed here.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";
import { expectMinPx } from "./px.js";

const WEB = PROJECT_IDS.web;
const THREAD = "#project-view .ps-topic .acp-chat-thread";
const LONG = "seguridad-cumplimiento-normas-ok"; // 32 characters, the limit

function seedLong(backend: MockBackend): void {
	backend.enableConversations();
	const arq = backend.acpAgents.find((a) => a.name === "arq")!;
	backend.acpAgents.push({ ...arq, name: LONG, sessionId: `${arq.sessionId}-long` });
	backend.addAcpMessage({
		to_id: LONG,
		body: `@${LONG} revisá los permisos`,
		state: "uncertain",
		project_id: WEB,
		conversation_id: CONV_IDS.backend,
		finished_at: "2026-10-31T10:20:00Z",
	});
}

const question = (id: number, messageId: number) => ({
	id,
	agent: "arq",
	message_id: messageId,
	request: JSON.stringify({
		message: `Pregunta ${id}`,
		requestedSchema: {
			type: "object",
			properties: { p: { type: "string", title: "Elegí", enum: ["a", "b"] } },
			required: ["p"],
		},
	}),
	state: "open",
	answer: null,
	created_at: "2026-10-31T10:29:30Z",
	answered_at: null,
	delivered_at: null,
	note: null,
});

/** The element is wholly inside its own box (nothing clipped by an ellipsis or overflow). */
const whole = (page: Page, sel: string) =>
	page.locator(sel).evaluate((e) => e.scrollWidth <= e.clientWidth + 1);

test.describe("native floor on the phone (#120)", () => {
	test.beforeEach(({ app }) => {
		test.skip(!app.mobile, "a phone");
	});

	for (const width of [360, 390]) {
		test(`M1: a 32-character @agent keeps «Revisar interrupción» on screen at ${width} px`, async ({
			app,
			backend,
			page,
		}) => {
			seedLong(backend);
			await page.setViewportSize({ width, height: 800 });
			await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.backend}`);
			const row = page.locator(`${THREAD} .acp-rs`, { hasText: `@${LONG}` });
			await expect(row).toBeVisible();
			const vw = await page.evaluate(() => window.innerWidth);
			for (const box of await row
				.locator(":scope > *")
				.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right)))
				expect(box).toBeLessThanOrEqual(vw);
			const btn = row.getByRole("button", { name: "Revisar interrupción" });
			await expect(btn).toBeInViewport({ ratio: 1 });
			expectMinPx((await btn.boundingBox())?.height, 44);
			// The name gives way with «…».
			const name = row.locator(".acp-rs-name");
			expect(await name.evaluate((e) => getComputedStyle(e).textOverflow)).toBe("ellipsis");
			expect(await name.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
			await expect(name).toHaveAttribute("title", `@${LONG}`);
			expect(app.errors).toEqual([]);
		});
	}

	test("M2: no tap flash, no document overscroll; the thread still scrolls inside", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		for (let i = 0; i < 30; i++)
			backend.addAcpMessage({
				to_id: "arq",
				body: `@arq mensaje ${i}\nsegunda línea\ntercera línea`,
				state: "done",
				result_text: `respuesta ${i}`,
				project_id: WEB,
				conversation_id: CONV_IDS.ui,
				finished_at: "2026-10-31T10:00:00Z",
			});
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.ui}`);
		const css = await page.evaluate(() => ({
			tap: getComputedStyle(document.documentElement).getPropertyValue(
				"-webkit-tap-highlight-color",
			),
			html: getComputedStyle(document.documentElement).overscrollBehaviorY,
			body: getComputedStyle(document.body).overscrollBehaviorY,
			button: getComputedStyle(document.querySelector("button")!).touchAction,
		}));
		expect(css.tap).toBe("rgba(0, 0, 0, 0)");
		expect(css.html).toBe("none");
		expect(css.body).toBe("none");
		expect(css.button).toBe("manipulation");
		// The thread keeps its own scroll.
		const thread = page.locator(THREAD);
		await expect(thread).toContainText("respuesta 29");
		const before = await thread.evaluate((e) => e.scrollTop);
		await thread.hover();
		await page.mouse.wheel(0, -600);
		await expect.poll(() => thread.evaluate((e) => e.scrollTop)).toBeLessThan(before);
		expect(await thread.evaluate((e) => getComputedStyle(e).overscrollBehaviorY)).not.toBe("none");
	});

	test("M2: a tapped row keeps no hover background; the terminal still scrolls, no resize", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${WEB}`);
		// «Conversaciones archivadas»: a row that toggles in place (its text changes).
		await page.getByRole("button", { name: /^Desplegar Archivo/ }).tap();
		const toggle = page.locator(".rail-body .rail-archived-toggle");
		const bg = () => toggle.evaluate((e) => getComputedStyle(e).backgroundColor);
		const rest = await bg();
		await toggle.tap();
		await page.waitForTimeout(200);
		expect(await bg()).toBe(rest);

		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sock = backend.terminalSockets.at(-1)!;
		backend.pushTerminalOutput(
			sock.sessionId,
			Array.from({ length: 200 }, (_, i) => `línea ${i}`).join("\r\n"),
		);
		// xterm draws its own scroll: what shows is the proof it scrolled.
		const rows = page.locator(".tab-pane.active .xterm-rows");
		await expect(rows).toContainText("línea 199");
		const resizes = () => sock.sent.filter((f) => f.type === "resize").length;
		const r0 = resizes();
		const box = (await page.locator(".tab-pane.active .xterm").boundingBox())!;
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.wheel(0, -1200);
		await expect(rows).not.toContainText("línea 199");
		expect(resizes()).toBe(r0);
	});

	test("M3: at 360 px with 120 questions, both tab counts read whole", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		const asking = backend.addAcpMessage({
			to_id: "arq",
			body: "@arq muchas preguntas",
			state: "running",
			project_id: WEB,
			conversation_id: CONV_IDS.ui,
		});
		backend.acpQuestions = Array.from({ length: 120 }, (_, i) => question(i + 1, asking.id));
		await page.setViewportSize({ width: 360, height: 800 });
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator("#inbox-btn").click();
		const decide = page.locator(".acp-inbox-card #acp-inbox-tab-decide");
		await expect(decide).toHaveText("Decidir · 120");
		const activity = page.locator(".acp-inbox-card #acp-inbox-tab-activity");
		await expect(activity).toHaveText(/^Actividad · \d+ temas?$/);
		for (const tab of [decide, activity]) {
			const t = (await tab.boundingBox())!;
			const n = (await tab.locator(".acp-inbox-tab-n").boundingBox())!;
			expect(n.x + n.width).toBeLessThanOrEqual(t.x + t.width + 0.5);
			expectMinPx(t.height, 44);
		}
		expect(await whole(page, ".acp-inbox-card #acp-inbox-tab-decide .acp-inbox-tab-n")).toBe(true);
	});
});
