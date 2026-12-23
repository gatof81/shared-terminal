// A topic's thread (acpThread.ts, source "conversation"): what the specs of
// the retired chats (acp-chat, chat-scroll, acp-recipients — removed in F5)
// proved of the thread every topic still draws, with the topic's selectors.
// What acp-topic.spec.ts, project-rail.spec.ts, acp-composer.spec.ts and
// keyboard.spec.ts already prove is not repeated here.

import type { Locator, Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";
import {
	CONV_IDS,
	type MockBackend,
	PROJECT_IDS,
	PROJECT_SESSION_IDS,
	solidPng,
} from "./mockBackend.js";
import { expectMinPx } from "./px.js";

const WEB = PROJECT_IDS.web;
const topic = (id: string) => `#/projects/${WEB}/c/${id}`;
const ROOT = "#project-view .ps-topic";
const THREAD = `${ROOT} .acp-chat-thread`;
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

const field = (page: Page) => page.locator(`${ROOT} .acp-chat-input`);
const send = (page: Page) => page.locator(`${ROOT} .acp-chat-send`);
const endBtn = (page: Page) => page.locator(`${ROOT} .chat-end`);
const convRow = (page: Page, title: string) =>
	page
		.locator(".rail-body .rail-conv")
		.filter({ has: page.locator(".rail-row-title", { hasText: title }) });

const gap = (t: Locator) =>
	t.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));

/** Where the row holding `text` sits, relative to the thread's top edge. */
const rowTop = (t: Locator, text: string) =>
	t.evaluate((el, text) => {
		const row = [...el.children].find((c) => c.textContent?.includes(text));
		if (!row) return Number.NaN;
		return Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top);
	}, text);

const frame = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));

/** Reads further up: the row holding `text` at the top of the thread, `dy` px below its edge. */
async function readAt(page: Page, t: Locator, text: string, dy = 20): Promise<void> {
	await t.evaluate(
		(el, [text, dy]) => {
			const row = [...el.children].find((c) => c.textContent?.includes(text as string))!;
			el.style.scrollBehavior = "auto";
			el.scrollTop +=
				row.getBoundingClientRect().top - el.getBoundingClientRect().top - (dy as number);
			el.style.scrollBehavior = "";
		},
		[text, dy] as const,
	);
	await frame(page);
}

const scrollTo = (t: Locator, top: number) =>
	t.evaluate((el, top) => {
		el.style.scrollBehavior = "auto";
		el.scrollTop = top < 0 ? el.scrollHeight - el.clientHeight + top : top;
		el.style.scrollBehavior = "";
	}, top);

/** The row keeps its place: ±1 px of rounding. */
async function stays(t: Locator, text: string, top: number, what: string): Promise<void> {
	await expect.poll(() => rowTop(t, text), what).toBeGreaterThanOrEqual(top - 1);
	expect(await rowTop(t, text), what).toBeLessThanOrEqual(top + 1);
}

/** Opens every run between agents shown as one row (#442): the tests that read its messages. */
async function openRuns(t: Locator): Promise<void> {
	for (const btn of await t
		.locator(':scope > .acp-group .acp-group-btn[aria-expanded="false"]')
		.all())
		await btn.click();
}

/**
 * `n` asks of the person to @dev in «Mejoras del backend», each answered;
 * `answer(i)` overrides an answer's text. All read: the topic opens at its end.
 */
function fill(
	backend: MockBackend,
	n: number,
	answer: (i: number) => string | undefined = () => undefined,
	conv = CONV_IDS.backend,
	from = 1,
): void {
	for (let i = from; i < from + n; i++)
		backend.addAcpMessage({
			to_id: "dev",
			body: `@dev pregunta ${i}`,
			state: "done",
			result_text: answer(i) ?? `Respuesta ${i}.\n\nUna línea más para que ocupe lugar.\n\nY otra.`,
			project_id: WEB,
			conversation_id: conv,
			created_at: at(i),
			finished_at: at(i),
		});
	backend.acpConversations.find((c) => c.id === conv)!.readAt = at(1799);
}

function inTopic(backend: MockBackend, m: Parameters<MockBackend["addAcpMessage"]>[0]) {
	const row = backend.addAcpMessage({
		project_id: WEB,
		conversation_id: CONV_IDS.backend,
		created_at: at(1790),
		...m,
	});
	backend.pushAcp({ type: "message", message: row });
	return row;
}

const question = (messageId: number, options: string[]) => ({
	id: 1,
	agent: "dev",
	message_id: messageId,
	request: JSON.stringify({
		message: "¿Qué proveedor usamos?",
		requestedSchema: {
			type: "object",
			properties: { p: { type: "string", title: "Proveedor", enum: options } },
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

async function open(
	app: App,
	page: Page,
	conv = CONV_IDS.backend,
	last = "Respuesta",
): Promise<Locator> {
	await app.login("alice", topic(conv));
	const t = page.locator(THREAD);
	await expect(t).toContainText(last);
	return t;
}

test.beforeEach(({ backend }) => backend.enableConversations());

// ── 1 · Markdown and a live event ────────────────────────────────────────

test("1 · an answer reads as Markdown, and a live event keeps the reader's selection", async ({
	app,
	backend,
	page,
}) => {
	fill(
		backend,
		1,
		() => "## Resumen\n\nEl proyecto expone **dos** servicios:\n\n```ts\nconst x = 1;\n```",
	);
	await open(app, page, CONV_IDS.backend, "servicios");
	const result = page.locator(`${THREAD} .acp-msg-result`);
	await expect(result.locator("h2")).toHaveText("Resumen");
	await expect(result.locator("strong")).toHaveText("dos");
	await expect(result.locator(".chat-pre .chat-copy")).toHaveCount(1);
	await page.evaluate((sel) => {
		const r = document.createRange();
		r.selectNodeContents(document.querySelector(`${sel} .acp-msg-result h2`)!);
		getSelection()!.removeAllRanges();
		getSelection()!.addRange(r);
	}, THREAD);
	backend.pushAcp({
		type: "activity",
		agent: "dev",
		events: [{ seq: 1, at: "2026-10-31T10:29:59Z", messageId: null, kind: "turn" }],
	});
	inTopic(backend, { to_id: "dev", body: "@dev otra cosa" });
	await expect(page.locator(THREAD)).toContainText("otra cosa");
	expect(await page.evaluate(() => String(getSelection()))).toBe("Resumen");
	expect(app.errors).toEqual([]);
});

// ── 2 · Links in an answer ───────────────────────────────────────────────

test.describe("2 · a link in an answer", () => {
	// Another topic: the same thread object reads another source, and Back
	// must read this one again and put the reader back on its row.
	const LINK = topic(CONV_IDS.ci);
	const withLink = (i: number) =>
		i === 15
			? `Respuesta 15: mirá [el destino](${LINK}) o [afuera](https://example.com).`
			: undefined;

	test("an internal link navigates in the same tab; Back leaves the thread at the row being read", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 30, withLink);
		const t = await open(app, page, CONV_IDS.backend, "Respuesta 30.");
		const answer = t.locator(".acp-msg-result", { hasText: "Respuesta 15:" });
		const internal = answer.getByRole("link", { name: "el destino" });
		await expect(internal).toHaveAttribute("href", LINK);
		await expect(internal).not.toHaveAttribute("target", /.+/);
		const external = answer.getByRole("link", { name: "afuera" });
		await expect(external).toHaveAttribute("target", "_blank");
		await expect(external).toHaveAttribute("rel", "noopener noreferrer nofollow");
		await readAt(page, t, "Respuesta 15:", 40);
		const before = await rowTop(t, "Respuesta 15:");
		const pages = page.context().pages().length;
		await internal.click();
		await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		await expect(t).toContainText("el job de e2e tarda");
		expect(page.url()).toContain(LINK);
		expect(page.context().pages()).toHaveLength(pages);
		await page.goBack();
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		await expect(internal).toBeInViewport();
		await stays(t, "Respuesta 15:", before, "Back after a followed link");
		expect(app.errors).toEqual([]);
	});

	test("followed in the same instant as a scroll, Back still puts the thread at that row", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 30, withLink);
		const t = await open(app, page, CONV_IDS.backend, "Respuesta 30.");
		// Scrolled to the link's row and the link followed in ONE task: no
		// scroll event, no frame in between (a slow machine, a fast hand).
		const before = await t.evaluate((el) => {
			const row = [...el.children].find((c) =>
				c.textContent?.includes("Respuesta 15:"),
			) as HTMLElement;
			el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 30;
			const top = Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top);
			row.querySelector<HTMLAnchorElement>('a[href^="#"]')!.click();
			return top;
		});
		await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		await page.goBack();
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		await stays(t, "Respuesta 15:", before, "Back after a link followed at once");
		expect(app.errors).toEqual([]);
	});
});

// ── 3 · A failed re-read ─────────────────────────────────────────────────

test("3 · a re-read that fails keeps the history and says so in words, not the server's code", async ({
	app,
	backend,
	page,
}) => {
	fill(backend, 3);
	const t = await open(app, page, CONV_IDS.backend, "Respuesta 3.");
	backend.override = async (method, path, route) => {
		if (method !== "GET" || !path.startsWith(`/acp/conversations/${CONV_IDS.backend}/feed`))
			return false;
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: '{"error":"internal"}',
		});
		return true;
	};
	// The live socket drops; its reconnect re-reads the feed, which now fails.
	backend.dropAcpSockets();
	await expect(page.locator(`${ROOT} .acp-chat-error`)).toHaveText(
		"No se pudo actualizar el chat.",
	);
	await expect(t).toContainText("Respuesta 3.");
	await expect(t).toContainText("Respuesta 1.");
	await expect(page.locator(ROOT)).not.toContainText("internal");
});

// ── 4 · The composer on a phone ──────────────────────────────────────────

test("4 · phone: one row at rest, grows with the text up to its cap, back to one row after sending", async ({
	app,
	backend,
	page,
}) => {
	test.skip(!app.mobile, "phone layout");
	fill(backend, 14);
	backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.recipients = { agents: ["dev"] };
	await open(app, page, CONV_IDS.backend, "Respuesta 14.");
	const input = field(page);
	const height = async (l: Locator) => Math.round((await l.boundingBox())!.height);
	// One row at rest (44 px and the arrow's whole-height target are acp-composer.spec.ts's).
	expect(await height(input)).toBeLessThanOrEqual(44);
	await expect(page.locator(`${ROOT} .acp-chat-hint`)).toBeHidden();

	await input.fill("uno\ndos\ntres");
	expect(await height(input)).toBeGreaterThan(70);
	await input.fill(Array.from({ length: 20 }, (_, i) => `línea ${i}`).join("\n"));
	const capped = await height(input);
	// A phone: up to 30 % of the visible height, never past 8 lines of 22 px plus padding.
	expect(capped).toBeLessThanOrEqual(Math.round(page.viewportSize()!.height * 0.3) + 1);
	expect(capped).toBeLessThanOrEqual(8 * 22 + 20);
	expect(await input.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

	// A tap on the arrow keeps the focus in the field (no blur closing the keyboard).
	await send(page).tap();
	await expect(input).toHaveValue("");
	await expect(input).toBeFocused();
	await expect.poll(() => height(input)).toBeLessThanOrEqual(46);
	expect(app.errors).toEqual([]);
});

// ── 5 · First taps with the keyboard up ──────────────────────────────────

test.describe("5 · phone, the field focused: the first tap does what it says", () => {
	test.skip(({ isMobile }) => !isMobile, "phone");

	test("«Recuperar el texto no enviado»", async ({ app, backend, page }) => {
		fill(backend, 14);
		let fail = true;
		backend.override = async (method, path, route) => {
			if (method !== "POST" || path !== "/acp/messages" || !fail) return false;
			await new Promise((r) => setTimeout(r, 400));
			await route.fulfill({
				status: 500,
				contentType: "application/json",
				body: '{"error":"caído"}',
			});
			return true;
		};
		await open(app, page, CONV_IDS.backend, "Respuesta 14.");
		const input = field(page);
		await input.fill("@dev el primero");
		await send(page).tap();
		// Typed while the send was out: the failed text is offered, not written over this.
		await input.fill("otro borrador");
		const recover = page.locator(`${ROOT} .acp-recover`);
		await expect(recover).toBeVisible();
		fail = false;
		await input.focus();
		await recover.tap();
		await expect(input).toHaveValue("otro borrador\n\n@dev el primero");
	});

	test("an option of a question at the end of a long thread", async ({ app, backend, page }) => {
		fill(backend, 14);
		const asking = backend.addAcpMessage({
			to_id: "dev",
			body: "@dev elegí el proveedor",
			state: "running",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(100),
		});
		backend.acpQuestions = [question(asking.id, ["GitHub", "Google"])];
		await open(app, page, CONV_IDS.backend, "elegí el proveedor");
		const option = page.locator(`${ROOT} .acp-question-open .acp-option`, { hasText: "Google" });
		await expect(option).toBeVisible();
		await field(page).focus();
		await option.tap();
		await expect(option.locator("input")).toBeChecked();
	});
});

// ── 6 · Scroll ───────────────────────────────────────────────────────────

test.describe("6 · scroll", () => {
	// A topic keeps its reading place across visits in the same page
	// (project-rail.spec.ts «leaving a topic and coming back keeps the reading
	// place»), so the end is what an opening WITHOUT a place shows: a reload,
	// a topic not read yet in this page, a reader who left it at its end.
	test("an opening shows the end: a reload, the rail, a link; a reader at the end comes back to it", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 30, (i) =>
			i === 30 ? `Respuesta 30: seguí en [CI](${topic(CONV_IDS.ci)}).` : undefined,
		);
		fill(
			backend,
			30,
			(i) => `CI ${i} resuelto.\n\nCon una segunda línea.\n\nY otra.`,
			CONV_IDS.ci,
			100,
		);
		const t = await open(app, page, CONV_IDS.backend, "Respuesta 30");
		await expect.poll(() => gap(t), "direct URL").toBeLessThan(4);

		// Read further up, then a reload: the end.
		await readAt(page, t, "pregunta 12");
		await page.reload();
		await expect(t).toContainText("Respuesta 30");
		await expect.poll(() => gap(t), "a reload").toBeLessThan(4);

		// A link to a topic not opened yet in this page: its end.
		await t.getByRole("link", { name: "CI" }).click();
		await expect(t).toContainText("CI 129 resuelto.");
		await expect.poll(() => gap(t), "a link").toBeLessThan(4);

		// Left at its end, back from the rail: the end again.
		if (app.mobile) await page.locator(".ps-back").click();
		await convRow(page, "Mejoras del backend").click();
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		await expect.poll(() => gap(t), "the rail, a reader left at the end").toBeLessThan(4);
		// Another topic opened from the rail for the first time: its end.
		if (app.mobile) await page.locator(".ps-back").click();
		await convRow(page, "Rediseño de UI/UX").click();
		await expect(t).toContainText("¿qué falta del prototipo?");
		await expect.poll(() => gap(t), "the rail, a topic not read yet").toBeLessThan(4);
		expect(app.errors).toEqual([]);
	});

	test("a reader further up is not moved: a message, live activity, a state change, a taller field, a shorter screen, an earlier page", async ({
		app,
		backend,
		page,
	}) => {
		// Enough for an earlier page (the feed's page is 100 messages).
		fill(backend, 110, (i) => `Respuesta ${i}.\n\nUna línea más para que ocupe lugar.`);
		const above = backend.acpMessages.find((m) => m.body === "@dev pregunta 95")!;
		const running = backend.addAcpMessage({
			to_id: "dev",
			body: "@dev pregunta en curso",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(200),
		});
		const t = await open(app, page, CONV_IDS.backend, "pregunta en curso");
		await expect.poll(() => gap(t)).toBeLessThan(4);

		await readAt(page, t, "pregunta 100");
		const top = await rowTop(t, "pregunta 100");

		inTopic(backend, { from_id: "arq", to_id: "dev", body: "Llegó mientras leías" });
		await expect(t).toContainText("Llegó mientras leías");
		await stays(t, "pregunta 100", top, "a new message below");

		backend.updateAcpMessage(running.id, { state: "running", started_at: at(1795) });
		backend.pushAcp({
			type: "activity",
			agent: "dev",
			events: [
				{
					seq: 1,
					at: "2026-10-31T10:29:59Z",
					messageId: running.id,
					kind: "tool",
					toolCallId: "t1",
					title: "Read",
					detail:
						"una ruta larga que crece/con/muchos/segmentos/para/que/ocupe/más/de/una/línea.ts",
					status: "in_progress",
				},
			],
		});
		await expect(t).toContainText("que crece");
		await stays(t, "pregunta 100", top, "live activity below (a topic shows no partial text)");

		// A row ABOVE the one being read changes height: the row read does not move.
		backend.updateAcpMessage(above.id, {
			state: "failed",
			note: "Falló.\n\nCon una nota\n\nde varias líneas.",
		});
		await expect(t).toContainText("de varias líneas.");
		await stays(t, "pregunta 100", top, "a state change above");

		await field(page).fill(Array.from({ length: 6 }, (_, i) => `línea ${i}`).join("\n"));
		await stays(t, "pregunta 100", top, "the field grew");
		await field(page).fill("");

		const vp = page.viewportSize()!;
		await page.setViewportSize({ width: vp.width, height: Math.round(vp.height * 0.7) });
		await stays(t, "pregunta 100", top, "a shorter screen");
		await page.setViewportSize(vp);

		// At the top, the earlier page: the first row read stays where it is.
		await scrollTo(t, 0);
		await frame(page);
		const first = await rowTop(t, "pregunta 12");
		// By keyboard: a click may land under a transient toast, and Playwright
		// then scrolls the thread to retry — moving the reader before the page lands.
		await t.getByRole("button", { name: "Cargar anteriores" }).focus();
		await page.keyboard.press("Enter");
		await expect(t).toContainText("Respuesta 10.");
		await stays(t, "pregunta 12", first, "an earlier page");
		expect(app.errors).toEqual([]);
	});

	test("live activity does not move a reader at the end: each recipient at work is one line, its last actions open at a fixed height (#404)", async ({
		app,
		backend,
		page,
	}) => {
		await page.addInitScript(() => localStorage.setItem("st:text-size", "large"));
		fill(backend, 8);
		const ms = ["dev", "arq"].map((to_id) =>
			backend.addAcpMessage({
				to_id,
				body: "@dev @arq revisen el plan",
				client_id: "k-404",
				state: "running",
				started_at: at(1795),
				project_id: WEB,
				conversation_id: CONV_IDS.backend,
				created_at: at(200),
			}),
		);
		const t = await open(app, page, CONV_IDS.backend, "revisen el plan");
		await expect.poll(() => gap(t)).toBeLessThan(4);
		const post = t.locator(".acp-post", { hasText: "revisen el plan" });
		const rows = post.locator(".acp-rs");
		await expect(rows).toHaveCount(2);

		let seq = 0;
		const details = [
			"a.ts",
			"una/ruta/larga/que/crece/con/muchos/segmentos/para/que/ocupe/más/de/una/línea/en/un/teléfono.ts",
			"npm test -- --run src/acpThread.test.ts src/acpModel.test.ts src/projectRail.test.ts",
			"x",
		];
		const burst = async (n: number) => {
			for (let i = 0; i < n; i++) {
				const m = ms[i % 2]!;
				seq++;
				backend.pushAcp({
					type: "activity",
					agent: m.to_id,
					events: [
						{
							seq,
							at: "2026-10-31T10:29:59Z",
							messageId: m.id,
							kind: "tool",
							toolCallId: `t${seq}`,
							title: i % 3 ? "Read" : "Bash",
							detail: details[seq % details.length],
							status: "in_progress",
						},
					],
				});
				await page.waitForTimeout(120);
				await frame(page);
				samples.push(await geometry());
			}
		};
		const geometry = () =>
			t.evaluate((el) => {
				const last = el.querySelector(".acp-post:last-of-type .acp-rs:last-child")!;
				const bubble = el
					.querySelector(".acp-post:last-of-type > .acp-out")!
					.getBoundingClientRect();
				return {
					height: el.scrollHeight,
					left: Math.round(bubble.left),
					width: Math.round(bubble.width),
					last: Math.round(last.getBoundingClientRect().top),
					head: Math.round(
						document.querySelector("#project-view .ps-topic-head")?.getBoundingClientRect()
							.height ?? 0,
					),
				};
			});
		const samples: Awaited<ReturnType<typeof geometry>>[] = [];
		const steady = (what: string) => {
			const [first, ...rest] = samples;
			for (const s of rest) {
				expect(
					Math.abs(s.height - first!.height),
					`${what}: the thread's height`,
				).toBeLessThanOrEqual(1);
				expect(Math.abs(s.last - first!.last), `${what}: the last row`).toBeLessThanOrEqual(1);
				expect(s.head, `${what}: the header`).toBe(first!.head);
				expect(Math.abs(s.width - first!.width), `${what}: the bubble's width`).toBeLessThanOrEqual(
					1,
				);
				expect(
					Math.abs(s.left - first!.left),
					`${what}: the bubble's left edge`,
				).toBeLessThanOrEqual(1);
			}
			samples.length = 0;
		};

		await burst(2);
		await expect(rows.first()).toContainText("trabajando ·");
		samples.length = 0;
		samples.push(await geometry());
		await burst(12);
		steady("closed");
		for (const r of await rows.all())
			expect(await r.evaluate((e) => Math.round(e.getBoundingClientRect().height))).toBe(20);

		// Open: the last 3 actions, the 3 lines reserved; the full line in its name.
		const toggle = rows.first().getByRole("button", { name: /^@dev: trabajando · / });
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await toggle.focus();
		await page.keyboard.press("Enter");
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
		const acts = post.getByRole("list", { name: "Últimas acciones de @dev" });
		await expect(acts.locator("li")).toHaveCount(3);
		await expect
			.poll(() => gap(t), "it opens at the end: the reader still follows")
			.toBeLessThan(4);
		samples.push(await geometry());
		await burst(12);
		steady("open");
		await expect(toggle).toBeFocused();
		expect(await acts.evaluate((e) => Math.round(e.getBoundingClientRect().height))).toBe(60);

		await page.keyboard.press("Enter");
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(acts).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("a scroll right after the topic opens is the reader's: it stays, and the button shows", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 30);
		// Scrolls to the top in the same task the rows land in — before the
		// thread's ResizeObserver has had a frame to look at its box.
		await page.addInitScript((sel) => {
			new MutationObserver((_, obs) => {
				const t = document.querySelector<HTMLElement>(sel);
				if (!t?.textContent?.includes("Respuesta 30.")) return;
				obs.disconnect();
				queueMicrotask(() => {
					t.scrollTop = 0;
				});
			}).observe(document, { subtree: true, childList: true });
		}, THREAD);
		const t = await open(app, page, CONV_IDS.backend, "Respuesta 30.");
		await page.waitForTimeout(300);
		expect(await t.evaluate((e) => e.scrollTop)).toBeLessThan(50);
		await expect(endBtn(page)).toBeVisible();
	});

	test("the end button counts news, not live activity; a tap goes to the end and keeps the field", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 30);
		// Between agents: news, not «Para vos» (that one takes the button over, #442).
		const asked = backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			body: "@dev ¿Cómo seguimos?",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(200),
		});
		const t = await open(app, page, CONV_IDS.backend, "¿Cómo seguimos?");
		const btn = endBtn(page);
		await expect.poll(() => gap(t)).toBeLessThan(4);
		await expect(btn).toBeHidden();
		// Far up: the arrow alone (its geometry and thresholds are the shared
		// chatScroll.ts button's; acp-topic/project-rail check its «N nuevos»).
		await scrollTo(t, 0);
		await expect(btn).toBeVisible();
		await expect(btn.locator(".chat-end-count")).toBeHidden();

		// Live activity and streamed text are not news.
		backend.updateAcpMessage(asked.id, { state: "running", started_at: at(1795) });
		backend.pushAcp({
			type: "activity",
			agent: "dev",
			events: [
				{
					seq: 1,
					at: "2026-10-31T10:29:59Z",
					messageId: asked.id,
					kind: "tool",
					toolCallId: "t1",
					title: "Read",
					detail: "pensando.ts",
					status: "in_progress",
				},
			],
		});
		await expect(t).toContainText("pensando.ts");
		await page.waitForTimeout(200);
		await expect(btn.locator(".chat-end-count")).toBeHidden();
		// Its answer is: one; a new message, two.
		backend.updateAcpMessage(asked.id, {
			state: "done",
			result_text: "Seguimos así.",
			finished_at: at(1796),
		});
		await expect(btn.locator(".chat-end-count")).toHaveText("1 nuevo");
		inTopic(backend, { from_id: "arq", to_id: "dev", body: "Otro" });
		await expect(btn.locator(".chat-end-count")).toHaveText("2 nuevos");
		expect(await t.evaluate((el) => el.scrollTop)).toBe(0);
		await field(page).focus();
		await btn.click();
		await expect(btn).toBeHidden();
		await expect.poll(() => gap(t)).toBeLessThan(4);
		await expect(field(page)).toBeFocused();
		await page.waitForTimeout(300);
		await expect(btn).toBeHidden();
	});

	test("phone, short screen, field focused: news never puts the button over a question's options", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "phone");
		fill(backend, 8, (i) => `Respuesta ${i}.`);
		const asking = backend.addAcpMessage({
			to_id: "dev",
			body: "@dev elegí",
			state: "running",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(100),
		});
		backend.acpQuestions = [question(asking.id, ["GitHub", "Google", "GitLab"])];
		await page.setViewportSize({ width: 390, height: 450 });
		const t = await open(app, page, CONV_IDS.backend, "elegí");
		const card = page.locator(`${ROOT} .acp-question-open`);
		await expect(card).toBeVisible();
		await field(page).focus();
		await scrollTo(t, -90);
		await frame(page);
		inTopic(backend, { from_id: "arq", to_id: "dev", body: "Llegó" });
		const btn = endBtn(page);
		await expect(t).toContainText("Llegó");
		await page.waitForTimeout(300);
		if (await btn.isVisible()) {
			await btn.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
			const b = (await btn.boundingBox())!;
			// The button with its 44-px touch target (7 px past the pill).
			const hit = {
				top: b.y - 7,
				bottom: b.y + b.height + 7,
				left: b.x - 7,
				right: b.x + b.width + 7,
			};
			for (const o of await card.locator(".acp-option").all()) {
				const r = (await o.boundingBox())!;
				const overlaps =
					r.y < hit.bottom &&
					r.y + r.height > hit.top &&
					r.x < hit.right &&
					r.x + r.width > hit.left;
				expect(overlaps, `the button over "${await o.textContent()}"`).toBe(false);
			}
		}
	});
});

// ── 7 · «Para:»'s menu ───────────────────────────────────────────────────

// ── 6b · «↑ Tu último mensaje» (DEC-34) ──────────────────────────────────

test("6b · «↑ Tu último mensaje»: only while it is 1.5 views above; a tap puts it 8 px under the top, focused, and says each recipient's state", async ({
	app,
	backend,
	page,
}) => {
	const mine = backend.addAcpMessage({
		to_id: "dev",
		body: "@dev ¿Cerramos la migración hoy?",
		state: "done",
		result_text: "Sí, esta tarde.",
		project_id: WEB,
		conversation_id: CONV_IDS.backend,
		created_at: at(100),
		finished_at: at(101),
	});
	// After it, only agents talk: long enough to push it out of view.
	// Delegations of a message of the person's not loaded (read whole, never
	// in a run between agents, #442): they keep their height.
	for (let i = 0; i < 14; i++)
		backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			depth: 1,
			root_id: 99_999,
			body: `Consulta ${i}.\n\nCon una segunda línea.\n\nY otra.`,
			state: "done",
			result_text: `Hecho ${i}.`,
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(200 + i),
			finished_at: at(200 + i),
		});
	backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.readAt = at(1799);
	const t = await open(app, page, CONV_IDS.backend, "Hecho 13.");
	await expect.poll(() => gap(t)).toBeLessThan(4);
	const own = page.getByRole("button", { name: /^Ir a tu último mensaje, \d\d:\d\d$/ });
	// At the end with the message far above: shown, «↓» not (nothing below).
	await expect(own).toBeVisible();
	await expect(endBtn(page)).toBeHidden();
	await expect(own).toContainText("Tu último mensaje");
	// The thread reserves the pills' room: the last row ends above the pill, not under it.
	const lastBottom = () =>
		t.evaluate((el) => {
			const rows = [...el.children].filter((c) => (c as HTMLElement).dataset.anchor);
			return Math.round(rows.at(-1)!.getBoundingClientRect().bottom);
		});
	await expect
		.poll(async () => (await own.boundingBox())!.y - (await lastBottom()))
		.toBeGreaterThanOrEqual(0);
	// The pill's geometry: 40 px high, its text 14 px, 12 px from the right.
	const box = (await own.boundingBox())!;
	expect(Math.round(box.height)).toBe(40);
	expect(await own.evaluate((b) => getComputedStyle(b).fontSize)).toBe("14px");

	// Before «↓» in the Tab order, «↓» to its right when both show.
	await scrollTo(t, -900);
	await expect(endBtn(page)).toBeVisible();
	await expect(own).toBeVisible();
	// Measured once both faded in (160 ms, 8 px up).
	const pair = async () => {
		const [a, b] = [(await own.boundingBox())!, (await endBtn(page).boundingBox())!];
		return {
			gap: Math.round(b.x - (a.x + a.width)),
			dy: Math.round(a.y + a.height - (b.y + b.height)),
		};
	};
	await expect.poll(pair).toEqual({ gap: 8, dy: 0 });
	expect(
		await own.evaluate(
			(o, sel) =>
				!!(
					o.compareDocumentPosition(document.querySelector(sel)!) & Node.DOCUMENT_POSITION_FOLLOWING
				),
			`${ROOT} .chat-end`,
		),
	).toBe(true);

	// The tap: the post's top 8 px under the thread's, the focus on it, the
	// flash, each recipient's state said; the pill goes (it is in view now).
	await scrollTo(t, -1);
	await own.click();
	const post = t.locator(`:scope > [data-ids~="${mine.id}"]`).first();
	await expect.poll(() => rowTop(t, "¿Cerramos la migración hoy?")).toBe(8);
	await expect(post).toBeFocused();
	// The flash is the bubble's, never the whole row's.
	await expect(post.locator(":scope > .acp-bubble")).toHaveClass(/acp-msg-flash/);
	await expect(post).not.toHaveClass(/acp-msg-flash/);
	await expect(page.locator(`${ROOT} .acp-thread-wrap [role="status"]`)).toHaveText(
		/^Tu mensaje de las \d\d:\d\d\. @dev: respondió$/,
	);
	await expect(own).toBeHidden();
	// In view (partly or whole): never; above again: back.
	await scrollTo(t, 0);
	await expect(own).toBeHidden();
	await scrollTo(t, -1);
	await expect(own).toBeVisible();

	// The distance (owner, #6014): its bottom `views` thread heights (+ `px`)
	// over the thread's top. Wholly above but a short scroll away: no pill.
	const farBy = (views: number, px = 0) =>
		t.evaluate(
			(el, [id, views, px]) => {
				const row = el.querySelector<HTMLElement>(`:scope > [data-ids~="${id}"]`)!;
				el.style.scrollBehavior = "auto";
				const v = el.getBoundingClientRect();
				const target = v.top - views * v.height - px;
				el.scrollTop += row.getBoundingClientRect().bottom - target;
				el.style.scrollBehavior = "";
			},
			[mine.id, views, px] as const,
		);
	await farBy(0, 1);
	await expect(own).toBeHidden();
	await farBy(1.5, -2);
	await expect(own).toBeHidden();
	await farBy(1.5, 2);
	await expect(own).toBeVisible();
	await farBy(1.5, -2);
	await expect(own).toBeHidden();
	// Crossing the threshold one way, a px per frame (an inertial scroll):
	// it turns on once and stays — no flicker.
	const flips = await t.evaluate(async (el, sel) => {
		const b = document.querySelector<HTMLElement>(sel)!;
		el.style.scrollBehavior = "auto";
		const seen: boolean[] = [];
		for (let i = 0; i < 12; i++) {
			el.scrollTop += 1;
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			if (seen.at(-1) !== !b.hidden) seen.push(!b.hidden);
		}
		el.style.scrollBehavior = "";
		return seen;
	}, `${ROOT} .chat-own`);
	expect(flips).toEqual([false, true]);
	expect(app.errors).toEqual([]);
});

test("6b · no «↑» in a topic where the person wrote nothing loaded", async ({
	app,
	backend,
	page,
}) => {
	// Delegations of a message of the person's not loaded (read whole, never
	// in a run between agents, #442): they keep their height.
	for (let i = 0; i < 14; i++)
		backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			depth: 1,
			root_id: 99_999,
			body: `Consulta ${i}.\n\nCon una segunda línea.\n\nY otra.`,
			state: "done",
			result_text: `Hecho ${i}.`,
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(200 + i),
			finished_at: at(200 + i),
		});
	backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.readAt = at(1799);
	const t = await open(app, page, CONV_IDS.backend, "Hecho 13.");
	await scrollTo(t, -900);
	await expect(endBtn(page)).toBeVisible();
	await expect(page.locator(`${ROOT} .chat-own`)).toBeHidden();
});

test.describe("7 · «Para:»'s menu", () => {
	const menu = (page: Page) => page.getByRole("menu", { name: "Destinatarios" });
	const chipNames = (page: Page) => page.locator(`${ROOT} .acp-to-chips .acp-chip-name`);

	test("from the keyboard: arrows, Space, Escape back to the field", async ({ app, page }) => {
		await app.login("alice", topic(CONV_IDS.backend));
		const input = field(page);
		await input.fill("hola");
		const plus = page.locator(`${ROOT} .acp-pick-btn`);
		await plus.focus();
		await page.keyboard.press("Enter");
		const rows = page.getByRole("menuitemcheckbox");
		await expect(rows.first()).toBeFocused();
		// «Todo el equipo» first, then each agent.
		await page.keyboard.press("ArrowDown");
		await expect(rows.nth(1)).toBeFocused();
		await page.keyboard.press("Space");
		await expect(rows.nth(1)).toHaveAttribute("aria-checked", "true");
		await expect(rows.nth(1)).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Space");
		await expect(rows.nth(2)).toHaveAttribute("aria-checked", "true");
		await page.keyboard.press("ArrowUp");
		await expect(rows.nth(1)).toBeFocused();
		await expect(chipNames(page)).toHaveText(["@arq", "@dev"]);
		// The chips are the recipients: the text stays as it was typed.
		await expect(input).toHaveValue("hola");
		await page.keyboard.press("Escape");
		await expect(menu(page)).toBeHidden();
		await expect(input).toBeFocused();
		await expect(plus).toHaveAttribute("aria-expanded", "false");
	});

	test("phone: a tap on + and on a row leaves the focus (and keyboard) in the field", async ({
		app,
		page,
	}) => {
		test.skip(!app.mobile, "touch");
		await app.login("alice", topic(CONV_IDS.backend));
		const input = field(page);
		await input.tap();
		await input.fill("hola");
		await expect(input).toBeFocused();
		// A touch tap whose click arrives with detail 0, like a keyboard
		// activation's (measured on Chromium touch; this harness's taps say 1):
		// a pointer went down first, so it is not the keyboard.
		const plus = page.locator(`${ROOT} .acp-pick-btn`);
		await plus.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true });
		await plus.dispatchEvent("click", { detail: 0 });
		await expect(menu(page)).toBeVisible();
		await expect(input).toBeFocused();
		await page.getByRole("menuitemcheckbox", { name: /@arq/ }).tap();
		await expect(input).toBeFocused();
		await expect(chipNames(page)).toHaveText(["@arq"]);
		await expect(input).toHaveValue("hola");
		// A tap outside closes it.
		await page.locator(THREAD).tap();
		await expect(menu(page)).toBeHidden();
	});
});

// ── The visible band with the keyboard up (new, @qa) ─────────────────────

test.describe("a phone's visible band with the keyboard up", () => {
	test.skip(({ isMobile }) => !isMobile, "phone");

	// The keyboard as keyboard.spec.ts makes it: `visualViewport` replaced by
	// one whose height the test sets (Chromium cannot raise a real keyboard).
	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => {
			const target = new EventTarget() as EventTarget & Record<string, number>;
			Object.assign(target, { offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 });
			// The size follows the window until the test raises a keyboard: a
			// copy taken here goes stale in mobile WebKit, which reports a
			// 980×2120 layout viewport at document start, before the meta
			// viewport applies (the app then sized itself 2120 px tall).
			let kb: number | null = null;
			Object.defineProperty(target, "width", { get: () => window.innerWidth });
			Object.defineProperty(target, "height", { get: () => kb ?? window.innerHeight });
			Object.defineProperty(window, "visualViewport", { configurable: true, value: target });
			(window as unknown as { __kb: (h: number) => void }).__kb = (h) => {
				kb = h;
				target.dispatchEvent(new Event("resize"));
				target.dispatchEvent(new Event("scroll"));
			};
		});
	});
	const keyboard = (page: Page, h: number) =>
		page.evaluate((h) => (window as unknown as { __kb: (h: number) => void }).__kb(h), h);

	/** @qa and @ux in the project, busy in «Optimización de CI» like @dev. */
	function busyTeam(backend: MockBackend): void {
		const dev = backend.acpAgents.find((a) => a.name === "dev")!;
		for (const [name, sid] of [
			["qa", PROJECT_SESSION_IDS.designer],
			["ux", PROJECT_SESSION_IDS.developer2],
		] as const)
			backend.acpAgents.push({ ...dev, name, sessionId: sid });
	}
	const visibleNotes = (page: Page) => page.locator(`${ROOT} .acp-to-notes .acp-to-note:visible`);
	/** A touch screen: the notes' folded line, which unfolds them on a tap. */
	const foldedNotes = (page: Page) => page.locator(`${ROOT} .acp-to-notes .acp-to-sum`);

	test("360 × 390 with the box's notes and a long draft: the thread keeps room, and the row being read", async ({
		app,
		backend,
		page,
	}, info) => {
		fill(backend, 30);
		busyTeam(backend);
		// The whole team: the box carries its note (who it reaches).
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.recipients = { team: true };
		await page.setViewportSize({ width: 390, height: 844 });
		const t = await open(app, page, CONV_IDS.backend, "Respuesta 30.");
		// The topic's own recipients: the chip says it, no note under the box.
		await expect(page.locator(`${ROOT} .acp-to-notes`)).toBeHidden();
		// Changed by the person (off and on again): the note comes.
		await page.getByRole("button", { name: "Quitar a todo el equipo" }).click();
		await page.locator(`${ROOT} .acp-pick-btn`).click();
		await page.getByRole("menuitemcheckbox", { name: /Todo el equipo · 4/ }).click();
		await page.keyboard.press("Escape");
		// Folded: one line with the same facts; unfolded, the full notes.
		await expect(visibleNotes(page)).toHaveCount(0);
		await expect(foldedNotes(page)).toHaveText("A cada uno por separado");
		await foldedNotes(page).click();
		await expect(foldedNotes(page)).toHaveAttribute("aria-expanded", "true");
		await expect(visibleNotes(page)).toHaveText([
			"Llega a @arq, @dev, @qa, @ux, a cada uno por separado.",
		]);
		await readAt(page, t, "pregunta 20");
		const top = await rowTop(t, "pregunta 20");
		const resizes = () =>
			backend.terminalSockets.flatMap((s) => s.sent).filter((f) => f.type === "resize").length;
		const r0 = resizes();

		const input = field(page);
		await input.focus();
		await keyboard(page, 360);
		await expect(page.locator("html")).toHaveAttribute("data-kb", "open");
		// Keyboard up: no notes.
		await expect(visibleNotes(page)).toHaveCount(0);
		await stays(t, "pregunta 20", top, "the keyboard opened");
		await input.fill(
			Array.from({ length: 12 }, (_, i) => `línea ${i} del borrador largo`).join("\n"),
		);
		await frame(page);
		const room = await t.evaluate((el) => el.clientHeight);
		const composer = (await page.locator(`${ROOT} .acp-chat-composer`).boundingBox())!;
		info.annotations.push({
			type: "thread-room",
			description: `${room} px of thread (composer ${Math.round(composer.height)} px) in a 360-px band`,
		});
		console.log(`[band 360×390] thread ${room} px, composer ${Math.round(composer.height)} px`);
		expect(composer.y + composer.height, "the box is inside the band").toBeLessThanOrEqual(361);
		// Useful room: at least ~3 lines of reading (a row's two lines and a bit).
		expect(room, "the thread keeps useful room").toBeGreaterThanOrEqual(80);
		await stays(t, "pregunta 20", top, "a long draft with the keyboard up");

		await keyboard(page, 844);
		await expect(page.locator("html")).not.toHaveAttribute("data-kb", "open");
		// Closed: the note again.
		await expect(visibleNotes(page)).toHaveCount(1);
		await expect(visibleNotes(page).first()).toHaveText(
			"Llega a @arq, @dev, @qa, @ux, a cada uno por separado.",
		);
		await input.fill("");
		await stays(t, "pregunta 20", top, "the keyboard closed");
		expect(resizes() - r0, "no resize reached a terminal").toBe(0);
		expect(app.errors).toEqual([]);
	});
});

// ── 8 · Chat natural (#406) ──────────────────────────────────────────────

/** Three new «Para vos» among traffic between agents, all past the news line (#442). */
function forYouAmongTraffic(backend: MockBackend): void {
	const add = (m: Parameters<MockBackend["addAcpMessage"]>[0], sec: number) =>
		backend.addAcpMessage({
			state: "done",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(sec),
			finished_at: at(sec + 1),
			...m,
		});
	// Traffic between agents: never «Para vos». In pairs, each closed by a
	// message of the person's still unanswered (neither news nor «Para vos»),
	// so no run of 3 folds it into one row (#442) and the thread keeps its height.
	const traffic = (from: number, n: number) => {
		for (let i = from; i < from + n; i++) {
			add(
				{
					from_id: "arq",
					to_id: "dev",
					body: `Tráfico ${i}: le pido a @dev un detalle.\n\nMás detalle técnico.`,
					result_text: `Hecho ${i}.\n\nCon su detalle.`,
				},
				i,
			);
			if ((i - from) % 2 === 1)
				add(
					{
						to_id: "qa",
						body: `@qa mirá ${i}`,
						state: "pending",
						result_text: null,
						finished_at: null,
					},
					i,
				);
		}
	};
	traffic(1, 8);
	const root = add({ to_id: "dev", body: "@dev ¿cómo va?", result_text: "Primero para vos." }, 10);
	traffic(11, 6);
	add(
		{
			from_id: "dev",
			to_id: "qa",
			notice: 1,
			body: "Te aviso que quedó en verde.\n\nDetalle del CI.\n\nPara @owner: segundo para vos.",
		},
		20,
	);
	traffic(21, 6);
	add(
		{
			from_id: "dev",
			to_id: "arq",
			depth: 1,
			root_id: root.id,
			body: "Le pido a @arq la revisión.",
			result_text: "Tercero para vos.",
		},
		30,
	);
	traffic(31, 14);
	// All new: the line goes before the first row; the three are below the first screen.
	backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.readAt = at(0);
}

test.describe("8 · an agent's message shows its first paragraph; the rest folds", () => {
	const ANSWER =
		"Listo: los menús ya se ven enteros.\n\nCambié actionMenu.\n\nY el router no se toca.\n\n```ts\nconst x = 1;\n```";
	const LONG_ONE = `Un solo párrafo largo: ${"el menú se cortaba con el texto grande y ahora entra entero ".repeat(16)}fin.`;

	// The owner reads with «Grande» (#6789): the fold is measured with it.
	test.beforeEach(({ page }) =>
		page.addInitScript(() => localStorage.setItem("st:text-size", "large")),
	);

	/**
	 * 20 asks of the person, each answered (an answer to the person never
	 * folds, #418), then @dev's message to @arq carrying `text`: between
	 * agents, the one that folds.
	 */
	function agentSays(backend: MockBackend, text: string) {
		fill(backend, 20);
		backend.addAcpMessage({
			from_id: "dev",
			to_id: "arq",
			body: text,
			state: "done",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(25),
			finished_at: at(26),
		});
	}

	test("the answer to the person and what is addressed to them never fold; only what agents say to each other", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 20, (i) => (i === 20 ? ANSWER : undefined));
		const toMe = backend.addAcpMessage({
			from_id: "dev",
			to_id: "owner",
			body: "Te aviso: quedó listo.\n\nEl PR es el #1135.\n\nNo necesito respuesta.",
			state: "done",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(25),
			finished_at: at(25),
		});
		const between = backend.addAcpMessage({
			from_id: "dev",
			to_id: "arq",
			body: "Le pido a @arq que revise.\n\nEl diff es chico.",
			state: "done",
			result_text: "Está bien.\n\nNo toca el router.",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(27),
			finished_at: at(28),
		});
		const t = await open(app, page, CONV_IDS.backend, "Está bien.");
		// @dev's answer to the person's message: whole, every paragraph and the code.
		const answer = t.locator(".acp-result", { hasText: "Listo: los menús" });
		await expect(answer.getByText("Y el router no se toca.")).toBeVisible();
		await expect(answer.locator(".chat-pre")).toBeVisible();
		await expect(answer.locator(".acp-fold-btn")).toHaveCount(0);
		// What @dev addressed to the person: whole too.
		const mine = t.locator(`[data-ids~="${toMe.id}"]`);
		await expect(mine.getByText("No necesito respuesta.")).toBeVisible();
		await expect(mine.locator(".acp-fold-btn")).toHaveCount(0);
		// Between agents: the request and its answer fold.
		const row = t.locator(`[data-ids~="${between.id}"]`);
		await expect(row.locator(".acp-fold-btn")).toHaveCount(2);
		await expect(row.getByText("El diff es chico.")).toBeHidden();
		await expect(row.getByText("No toca el router.")).toBeHidden();
		expect(app.errors).toEqual([]);
	});

	test("between agents: a secondary card, the verb, and the tasks and numbers in view folded", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableTasks();
		fill(backend, 20, (i) =>
			i === 20
				? "Uno.\n\nDos.\n\nTres.\n\nCuatro.\n\nCinco: la respuesta a la persona, entera, con la tarea #21."
				: undefined,
		);
		const add = (m: Parameters<MockBackend["addAcpMessage"]>[0], sec: number) =>
			backend.addAcpMessage({
				from_id: "dev",
				state: "done",
				project_id: WEB,
				conversation_id: CONV_IDS.backend,
				created_at: at(sec),
				finished_at: at(sec),
				...m,
			});
		const ask = add(
			{
				to_id: "arq",
				body: "Le pido a @arq que revise el arreglo.\n\nEstá en el PR #21, de la tarea #21; commit b93e7862.\n\nLo de #999 no es nuestro.",
			},
			25,
		);
		const many = add(
			{
				to_id: "qa",
				body: "Le pido a @qa la matriz.\n\nTareas #20, #21, #22 y #23; PRs #1155 y #1067.",
			},
			26,
		);
		const tell = add(
			{ to_id: "qa", notice: 1, body: "Te aviso que quedó mergeado.\n\nNo necesito respuesta." },
			27,
		);
		// What its first paragraph already names is not said again in chips (#442).
		const said = add(
			{
				to_id: "qa",
				body: "Validá el PR #1135 (tarea #21).\n\nEl detalle técnico, sin números.\n\nY otra vez el PR #1135.",
			},
			28,
		);
		const half = add(
			{ to_id: "qa", body: "Validá el PR #1135 (tarea #21).\n\nDespués seguí con #22." },
			29,
		);
		const t = await open(app, page, CONV_IDS.backend, "Te aviso");
		await openRuns(t);
		// The answer to the person: 5 paragraphs, whole, no «Ver detalle», no row.
		const answer = t.locator(".acp-result", { hasText: "Cinco: la respuesta" });
		await expect(answer.getByText("Tres.")).toBeVisible();
		await expect(answer.locator(".acp-fold-btn, .acp-refs")).toHaveCount(0);
		// The verb, by data: a request, a notice.
		const askRow = t.locator(`[data-ids~="${ask.id}"]`);
		await expect(askRow.locator(".acp-msg-to").first()).toHaveText("pedido a @arq");
		await expect(t.locator(`[data-ids~="${tell.id}"] .acp-msg-to`).first()).toHaveText(
			"aviso a @qa",
		);
		// Folded, what the hidden paragraphs name is in view: «PR #21» is
		// GitHub's even though the board has a #21; «#21» alone is the task;
		// «#999» is GitHub's too (no repo in the mock: text); no commit.
		await expect(askRow.getByText("Está en el PR #21")).toBeHidden();
		const refs = askRow.locator(".acp-refs > *");
		await expect(refs).toHaveCount(3);
		await expect(refs.nth(0)).toHaveText("#21");
		await expect(refs.nth(0)).not.toHaveAttribute("data-task", /.*/);
		await expect(refs.nth(1)).toHaveAttribute("data-task", "21");
		await expect(refs.nth(2)).toHaveText("#999");
		await expect(askRow.locator(".acp-refs")).not.toContainText("PR");
		await expect(askRow.locator(".acp-refs")).not.toContainText("b93e78");
		const saidRow = t.locator(`[data-ids~="${said.id}"]`);
		await expect(saidRow.locator(".acp-fold-btn")).toBeAttached();
		await expect(saidRow.locator(".acp-refs")).toHaveCount(0);
		const halfRefs = t.locator(`[data-ids~="${half.id}"] .acp-refs > *`);
		await expect(halfRefs).toHaveCount(1);
		await expect(halfRefs.first()).toHaveAttribute("data-task", "22");
		// Past 4: «+2» shows the rest in the row; the message stays folded.
		const manyRow = t.locator(`[data-ids~="${many.id}"]`);
		const shown = manyRow.locator(".acp-refs > :visible");
		await expect(shown).toHaveCount(5);
		const more = manyRow.getByRole("button", { name: "Ver 2 referencias más" });
		await expect(more).toHaveText("+2");
		if (app.mobile) expectMinPx((await more.boundingBox())?.height, 44, "«+k», a 44-px target");
		await more.click();
		await expect(shown).toHaveCount(6);
		await expect(manyRow.locator(".acp-fold-btn")).toHaveAttribute("aria-expanded", "false");
		// A secondary card: not the answer bubble's fill.
		const bg = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
		const between = askRow.locator(".acp-bubble").first();
		await expect(between).toHaveClass(/acp-between/);
		expect(await bg(between)).not.toBe(await bg(answer.locator(".acp-bubble").first()));
		expect(await bg(between)).toBe("rgba(0, 0, 0, 0)");
		expect(app.errors).toEqual([]);
	});

	test("between agents, what is the person's stays in view: a first-level delegation's answer, and «Para @owner:»", async ({
		app,
		backend,
		page,
	}) => {
		const add = (m: Parameters<MockBackend["addAcpMessage"]>[0], sec: number) =>
			backend.addAcpMessage({
				state: "done",
				project_id: WEB,
				conversation_id: CONV_IDS.backend,
				created_at: at(sec),
				finished_at: at(sec + 1),
				...m,
			});
		const root = add(
			{ to_id: "arq", body: "@arq pedile a @dev que mire los menús", result_text: "Hecho." },
			1,
		);
		// @arq, handling the person's message, asks @dev: its answer is the person's.
		const first = add(
			{
				from_id: "arq",
				to_id: "dev",
				depth: 1,
				root_id: root.id,
				body: "Le pido a @dev que mire los menús.\n\nEl owner lo pidió.",
				result_text: "Lo arreglo hoy: el menú toma el ancho del contenido.\n\nQueda en un PR.",
			},
			5,
		);
		// One step further down: work between agents, folded.
		const deeper = add(
			{
				from_id: "dev",
				to_id: "qa",
				depth: 2,
				root_id: root.id,
				body: "Le pido a @qa que pruebe.\n\nEn 360 px.",
				result_text: "Probado.\n\nSin desborde.",
			},
			10,
		);
		const marked = add(
			{
				from_id: "dev",
				to_id: "arq",
				depth: 2,
				root_id: root.id,
				notice: 1,
				body: "Te aviso que quedó en verde.\n\nDetalle del CI.\n\nPara @owner: se publica hoy con tu OK.\n\nMás detalle. Para @owner: esto no es una marca.",
			},
			15,
		);
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.readAt = at(1799);
		const t = await open(app, page, CONV_IDS.backend, "Te aviso");
		const firstRow = t.locator(`[data-ids~="${first.id}"]`);
		// The request itself folds; the answer to it is read whole.
		await expect(firstRow.getByText("El owner lo pidió.")).toBeHidden();
		const answer = firstRow.locator(`[data-answer="${first.id}"]`);
		await expect(answer.getByText("Queda en un PR.")).toBeVisible();
		await expect(answer.locator(".acp-fold-btn")).toHaveCount(0);
		await expect(answer).toHaveClass(/acp-for-you/);
		// Whole and in the main text colour, header too (#418), with «Para vos»
		// and the accent stripe (#419).
		const color = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color);
		const main = "rgb(230, 237, 243)";
		expect(await color(answer.locator(".acp-msg-body"))).toBe(main);
		expect(await color(answer.locator(".acp-msg-to"))).toBe(main);
		await expect(answer.locator(".acp-for-you-tag")).toHaveText("Para vos");
		const deeperBody = t.locator(`[data-answer="${deeper.id}"] .acp-msg-body`);
		expect(await color(deeperBody)).not.toBe(main);
		const deeperAnswer = t.locator(`[data-answer="${deeper.id}"]`);
		await expect(deeperAnswer.getByText("Sin desborde.")).toBeHidden();
		await expect(deeperAnswer.locator(".acp-fold-btn")).toHaveAttribute("aria-expanded", "false");
		// «Para @owner:» in view, set apart, while the rest of its message folds.
		const markedRow = t.locator(`[data-ids~="${marked.id}"]`);
		const para = markedRow.locator(".acp-for-owner");
		await expect(para).toHaveCount(1);
		await expect(para).toBeVisible();
		// «Para vos» in place of the literal prefix, on its own line, then the
		// author's words; a 3-px accent stripe on the accent fill (#419).
		await expect(para).toHaveText("Para vos se publica hoy con tu OK.");
		await expect(para).not.toContainText("@owner");
		const tag = para.locator(".acp-for-you-tag");
		await expect(tag).toHaveText("Para vos");
		expect(await tag.evaluate((e) => getComputedStyle(e).display)).toBe("block");
		expect(
			await para.evaluate((e) => {
				const c = getComputedStyle(e);
				return [c.borderLeftWidth, c.borderLeftColor, c.backgroundColor];
			}),
		).toEqual(["3px", "rgb(88, 166, 255)", "rgba(88, 166, 255, 0.12)"]);
		// The card's own edge carries the stripe too (#442), the same box: only
		// the colour of its 3-px rule changes; nothing else of the card does.
		const card = markedRow.locator(".acp-bubble").first();
		await expect(card).toHaveClass(/acp-between/);
		const edge = () =>
			card.evaluate((e) => {
				const c = getComputedStyle(e);
				return {
					w: c.borderLeftWidth,
					color: c.borderLeftColor,
					bg: c.backgroundColor,
					h: e.getBoundingClientRect().height,
				};
			});
		const on = await edge();
		expect([on.w, on.color, on.bg]).toEqual(["3px", "rgb(88, 166, 255)", "rgba(0, 0, 0, 0)"]);
		await card.evaluate((e) => e.classList.remove("acp-between"));
		const off = await edge();
		await card.evaluate((e) => e.classList.add("acp-between"));
		expect(off.color).not.toBe(on.color);
		expect(Math.abs(off.h - on.h)).toBeLessThanOrEqual(1);
		// A card between agents without «Para @owner:» keeps its soft rule.
		const plain = t
			.locator(".acp-between")
			.filter({ hasNot: page.locator(".acp-for-owner") })
			.first();
		expect(await plain.evaluate((e) => getComputedStyle(e).borderLeftColor)).not.toBe(
			"rgb(88, 166, 255)",
		);
		// Right under the first paragraph, before «Ver detalle».
		expect(
			await markedRow
				.locator(".chat-md")
				.first()
				.evaluate((md) =>
					[...md.children].slice(0, 3).map((c) => c.className.split(" ")[0] || c.tagName),
				),
		).toEqual(["acp-fold-head", "acp-for-owner", "acp-link"]);
		await expect(markedRow.getByText("Detalle del CI.")).toBeHidden();
		await expect(markedRow.getByText("Más detalle.")).toBeHidden();
		// Unfolded: it stays where it is, the rest opens under it.
		const y0 = (await para.boundingBox())!.y;
		await markedRow.locator(".acp-fold-btn").click();
		await expect(markedRow.getByText("Detalle del CI.")).toBeVisible();
		expect(Math.abs((await para.boundingBox())!.y - y0)).toBeLessThanOrEqual(1);
		await expect(markedRow.locator(".acp-for-owner")).toHaveCount(1);
		expect(app.errors).toEqual([]);
	});

	// #419: what the person should read carries «Para vos» and a 3-px accent
	// stripe — the answer to their message and a first-level delegation's
	// answer; a consult between agents does not.
	test("«Para vos»: the answer to the person and a first-level delegation's; never a consult between agents; «· nuevo» past the news line", async ({
		app,
		backend,
		page,
	}) => {
		const add = (m: Parameters<MockBackend["addAcpMessage"]>[0], sec: number) =>
			backend.addAcpMessage({
				state: "done",
				project_id: WEB,
				conversation_id: CONV_IDS.backend,
				created_at: at(sec),
				finished_at: at(sec + 1),
				...m,
			});
		// An answer as wide as the bubble's cap: its size is the text's, not the header's.
		const root = add(
			{
				to_id: "arq",
				body: "@arq revisá los menús",
				result_text: `Hecho: ${"los menús toman el ancho del contenido y el alto de la pantalla; ".repeat(3)}listo.`,
			},
			1,
		);
		const first = add(
			{
				from_id: "arq",
				to_id: "dev",
				depth: 1,
				root_id: root.id,
				body: "Le pido a @dev que mire los menús.",
				result_text: "Lo arreglo hoy.",
			},
			5,
		);
		const deeper = add(
			{
				from_id: "dev",
				to_id: "qa",
				depth: 2,
				root_id: root.id,
				body: "Le pido a @qa que pruebe.\n\nEn 360 px.",
				result_text: "Probado.",
			},
			10,
		);
		const later = add({ to_id: "dev", body: "@dev ¿y el router?", result_text: "No se toca." }, 20);
		// Read up to before the last answer: «Nuevos desde…» goes before it.
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.readAt = at(15);
		const t = await open(app, page, CONV_IDS.backend, "No se toca.");
		const accent = "rgb(88, 166, 255)";
		const answerOf = (id: number) => t.locator(`.acp-result [data-mid="${id}"]`);
		const old = answerOf(root.id);
		// 1 · the answer to the person's message, before the line.
		await expect(old.locator(".acp-for-you-tag")).toHaveText("Para vos");
		expect(await old.evaluate((e) => getComputedStyle(e).borderLeftColor)).toBe(accent);
		expect(await old.evaluate((e) => getComputedStyle(e).borderLeftWidth)).toBe("3px");
		// … and past it: «· nuevo».
		await expect(t.locator(".acp-divider").first()).toBeVisible();
		await expect(answerOf(later.id).locator(".acp-for-you-tag")).toHaveText("Para vos · nuevo");
		// 2 · a first-level delegation's answer: label and stripe (2-px rule + 1 inside).
		const nested = t.locator(`[data-answer="${first.id}"]`);
		await expect(nested.locator(".acp-for-you-tag")).toHaveText("Para vos");
		expect(
			await nested.evaluate((e) => {
				const c = getComputedStyle(e);
				return [c.borderLeftColor, c.boxShadow];
			}),
		).toEqual([accent, `${accent} 1px 0px 0px 0px inset`]);
		// A consult between agents (no «Para @owner:»): neither, on the card nor its answer.
		const between = t.locator(`[data-ids~="${deeper.id}"]`);
		await expect(between.locator(".acp-for-you-tag")).toHaveCount(0);
		await expect(between.locator(".acp-for-you")).toHaveCount(0);
		// The label is read with the message (real text, not aria-hidden).
		await expect(old).toContainText("@arqPara vos");
		await expect(old.locator(".acp-for-you-tag")).not.toHaveAttribute("aria-hidden", /.*/);
		// The time and the ⋯ stay on the name's line: the label never pushes them.
		const box = async (l: Locator) => (await l.boundingBox())!;
		const name = await box(old.locator(".acp-agent-id"));
		for (const sel of [".acp-msg-time", ".acp-msg-menu, .acp-menu-btn"]) {
			const l = old.locator(".acp-msg-head").first().locator(sel).first();
			if (!(await l.count())) continue;
			const b = await box(l);
			expect(Math.abs(b.y + b.height / 2 - (name.y + name.height / 2)), sel).toBeLessThanOrEqual(2);
		}
		// Same size as the same bubble without the highlight (±1 px). A very
		// short answer is as wide as its header, label included (desktop).
		const sizes = await old.evaluate((e) => {
			const r1 = e.getBoundingClientRect();
			const plain = e.cloneNode(true) as HTMLElement;
			plain.classList.remove("acp-for-you", "is-for-you");
			plain.querySelector(".acp-for-you-tag")?.remove();
			const who = plain.querySelector(".acp-for-you-who");
			who?.replaceWith(...(who ? [...who.childNodes] : []));
			e.after(plain);
			const r2 = plain.getBoundingClientRect();
			plain.remove();
			return [r1.width, r1.height, r2.width, r2.height];
		});
		expect(Math.abs(sizes[0]! - sizes[2]!)).toBeLessThanOrEqual(1);
		expect(Math.abs(sizes[1]! - sizes[3]!)).toBeLessThanOrEqual(1);
		expect(app.errors).toEqual([]);
	});

	test("«Para vos» at 360 px with «Muy grande»: the label wraps under the name, the time and ⋯ keep their place, nothing overflows", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "the phone's width");
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		await page.setViewportSize({ width: 360, height: 780 });
		const root = backend.addAcpMessage({
			to_id: "arq",
			body: "@arq revisá",
			state: "done",
			result_text: "Hecho.",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(1),
			finished_at: at(2),
		});
		backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			depth: 2,
			root_id: root.id,
			notice: 1,
			body: "Te aviso.\n\nDetalle.\n\nPara @owner: se publica hoy con tu OK.",
			state: "done",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(5),
			finished_at: at(6),
		});
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.readAt = at(1799);
		const t = await open(app, page, CONV_IDS.backend, "Te aviso.");
		const answer = t.locator(`.acp-result [data-mid="${root.id}"]`);
		await expect(answer.locator(".acp-for-you-tag")).toBeVisible();
		await expect(t.locator(".acp-for-owner .acp-for-you-tag")).toBeVisible();
		const box = async (l: Locator) => (await l.boundingBox())!;
		const head = answer.locator(".acp-msg-head").first();
		const [name, time, tag] = await Promise.all([
			box(head.locator(".acp-agent-id")),
			box(head.locator(".acp-msg-time")),
			box(head.locator(".acp-for-you-tag")),
		]);
		expect(Math.abs(time.y + time.height / 2 - (name.y + name.height / 2))).toBeLessThanOrEqual(2);
		expect(tag.x + tag.width).toBeLessThanOrEqual(time.x);
		const vw = 360;
		for (const b of [name, time, tag]) expect(b.x + b.width).toBeLessThanOrEqual(vw);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
			),
		).toBeLessThanOrEqual(0);
		expect(await t.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
		expect(app.errors).toEqual([]);
	});

	/** 20 answers (the last one folds), the person's long post, a short and a long one-block answer, a consult, a failed one. */
	function natural(backend: MockBackend) {
		agentSays(backend, ANSWER);
		const add = (m: Parameters<MockBackend["addAcpMessage"]>[0], sec: number) =>
			backend.addAcpMessage({
				state: "done",
				project_id: WEB,
				conversation_id: CONV_IDS.backend,
				created_at: at(sec),
				finished_at: at(sec + 1),
				...m,
			});
		add(
			{
				to_id: "dev",
				body: "@dev primero esto.\n\nDespués aquello.\n\nY por último lo otro.",
				result_text: "Hecho, un solo párrafo.",
			},
			30,
		);
		add({ from_id: "dev", to_id: "qa", body: LONG_ONE, result_text: null }, 32);
		const failed = add(
			{
				from_id: "dev",
				to_id: "qa",
				body: "Le pido a @qa la matriz.\n\nCon los tres proyectos.",
				state: "failed",
				note: "el agente no respondió",
				result_text: null,
			},
			34,
		);
		const consult = add(
			{
				from_id: "dev",
				to_id: "arq",
				body: "Le pido a @arq que revise el arreglo.\n\nEl diff es chico.\n\nTres archivos.",
				result_text: "Está bien: el cambio es local.\n\nNo toca el router.",
			},
			36,
		);
		return { consult, failed };
	}

	test("«↓ N para vos»: the end button names what is the person's below and goes to the next one, one tap each (#442)", async ({
		app,
		backend,
		page,
	}) => {
		forYouAmongTraffic(backend);
		const t = await open(app, page, CONV_IDS.backend, "Hecho 44.");
		const btn = endBtn(page);
		const count = btn.locator(".chat-end-count");
		// It opens at the news line, and the button already says it.
		await expect(t.locator(".acp-divider")).toBeInViewport();
		await expect(count).toHaveText("3 para vos");
		await expect(btn).toHaveAttribute("aria-label", "Ir al siguiente para vos, quedan 3");
		const edge = (text: string) =>
			t.evaluate((el, text) => {
				const hit = [...el.querySelectorAll<HTMLElement>(".acp-bubble, .acp-nested")].find(
					(b) => b.querySelector(":scope > .acp-msg-head") && b.textContent?.includes(text),
				);
				return hit
					? Math.round(hit.getBoundingClientRect().top - el.getBoundingClientRect().top)
					: Number.NaN;
			}, text);
		const lands = async (text: string, left: string) => {
			await btn.click();
			await expect.poll(() => edge(text), text).toBeLessThanOrEqual(32);
			expect(await edge(text), text).toBeGreaterThanOrEqual(0);
			await expect(t.getByText(text)).toBeInViewport();
			await expect(count).toHaveText(left);
		};
		await lands("Primero para vos.", "2 para vos");
		// The focus is on it, without a ring after a tap.
		const focused = page.locator(`${THREAD} :focus`);
		await expect(focused).toContainText("Primero para vos.");
		expect(await focused.evaluate((e) => getComputedStyle(e).outlineStyle)).toBe("none");
		await lands("segundo para vos.", "1 para vos");
		await btn.click();
		await expect.poll(() => edge("Tercero para vos.")).toBeLessThanOrEqual(32);
		// None left: the end button it was, with the news still below.
		await expect(count).toHaveText(/^\d+ nuevos$/);
		await expect(btn).toHaveAttribute("aria-label", /^Ir al final, /);
		// An answer to the person arriving below: new and «Para vos», it takes
		// the button over (never both numbers).
		inTopic(backend, {
			to_id: "dev",
			body: "@dev ¿y ahora?",
			state: "done",
			result_text: "Cuarto para vos.",
			finished_at: at(1791),
		});
		await expect(count).toHaveText("1 para vos");
		await btn.click();
		// The last row of the thread: as near the top as the end allows.
		await expect(t.getByText("Cuarto para vos.")).toBeInViewport();
		// That reached the end: everything below is seen, the button goes.
		await expect(btn).toBeHidden();
		expect(app.errors).toEqual([]);
	});

	test("«↓ N para vos» at 360 px with «Muy grande»: the button fits, nothing overflows (#442)", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "phone");
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		await page.setViewportSize({ width: 360, height: 740 });
		forYouAmongTraffic(backend);
		const t = await open(app, page, CONV_IDS.backend, "Hecho 44.");
		await expect(t.locator(".acp-divider")).toBeInViewport();
		const btn = endBtn(page);
		await expect(btn.locator(".chat-end-count")).toHaveText("3 para vos");
		const box = (await btn.boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(360);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360,
		);
		expect(await t.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
		expect(app.errors).toEqual([]);
	});

	test("only the agents fold; «Ver detalle» says what it hides and opens in place, by keyboard and by touch", async ({
		app,
		backend,
		page,
	}) => {
		const { consult, failed } = natural(backend);
		const t = await open(app, page, CONV_IDS.backend, "Está bien");
		await openRuns(t);
		// The person's text, a short answer and a failed request with its note: whole.
		const post = t.locator(".acp-post", { hasText: "primero esto" });
		await expect(post).toContainText("Y por último lo otro.");
		await expect(post.locator(".acp-fold-btn")).toHaveCount(0);
		await expect(
			t.locator(".acp-result", { hasText: "Hecho, un solo párrafo" }).locator(".acp-fold-btn"),
		).toBeHidden();
		const stopped = t.locator(`[data-ids~="${failed.id}"]`);
		await expect(stopped.getByText("Con los tres proyectos.")).toBeVisible();
		await expect(stopped.locator(".acp-fold-btn")).toHaveCount(0);
		// One block past 4 lines: cut, with «Ver detalle».
		const long = t.locator(".acp-consult", { hasText: "Un solo párrafo largo" });
		const longBtn = long.locator(".acp-fold-btn");
		await expect(longBtn).toBeVisible();
		await expect(longBtn).toHaveAccessibleName("Ver detalle");
		const head = long.locator(".acp-fold-head");
		const lines = () =>
			head.evaluate((el) =>
				Math.round(el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight)),
			);
		// 4 lines on a phone, 6 on a wide screen (#418).
		expect(await lines()).toBe(app.mobile ? 4 : 6);
		await longBtn.click();
		await expect.poll(lines).toBeGreaterThan(app.mobile ? 4 : 6);
		// The consult and its nested answer fold, each on its own.
		const row = t.locator(`[data-ids~="${consult.id}"]`);
		const ask = row.locator(`[data-fold="b${consult.id}"]`);
		const said = row.locator(`[data-fold="r${consult.id}"]`);
		await expect(ask.locator(":scope > .chat-md > .acp-fold-btn")).toHaveText(
			"Ver detalle (2 párrafos) ▾",
		);
		await expect(said.locator(":scope > .chat-md > .acp-fold-btn")).toHaveText(
			"Ver detalle (1 párrafo) ▾",
		);
		await expect(ask.getByText("El diff es chico.")).toBeHidden();
		await expect(ask.getByText("Le pido a @arq")).toBeVisible();

		const last = t.locator(".acp-consult", { hasText: "Listo: los menús" });
		const btn = last.locator(".acp-fold-btn");
		await expect(btn).toHaveAccessibleName("Ver detalle (2 párrafos, código)");
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		await expect(last.getByText("Cambié actionMenu.")).toBeHidden();
		if (app.mobile) expectMinPx((await btn.boundingBox())?.height, 44, "a 44-px target");
		// Opened from the keyboard: the text above stays where it was.
		await readAt(page, t, "Listo: los menús", 60);
		const top = await rowTop(t, "Listo: los menús");
		await btn.focus();
		const y0 = (await btn.boundingBox())!.y;
		await page.keyboard.press("Enter");
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		// The control sits under the first block, open or folded: it does not jump.
		expect(Math.abs((await btn.boundingBox())!.y - y0)).toBeLessThanOrEqual(1);
		await expect(btn).toHaveText("Ocultar detalle ▴");
		await expect(last.getByText("Cambié actionMenu.")).toBeVisible();
		await expect(last.locator(".chat-pre .chat-copy")).toBeVisible();
		await stays(t, "Listo: los menús", top, "opening «Ver detalle»");
		await expect(btn).toBeFocused();
		// Closed: nothing above it moves either, nor the control.
		await page.keyboard.press("Space");
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		expect(Math.abs((await btn.boundingBox())!.y - y0)).toBeLessThanOrEqual(1);
		await stays(t, "Listo: los menús", top, "closing «Ocultar detalle»");
		// By touch on the phone; a re-render (live news) keeps it as the reader left it.
		if (app.mobile) await btn.tap();
		else await btn.click();
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		await stays(t, "Listo: los menús", top, "opening by touch");
		inTopic(backend, { to_id: "dev", body: "@dev otra cosa" });
		await expect(t).toContainText("otra cosa");
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		// Never stored: a reload folds it again.
		await page.reload();
		await expect(t).toContainText("Listo: los menús");
		await expect(
			t.locator(".acp-consult", { hasText: "Listo: los menús" }).locator(".acp-fold-btn"),
		).toHaveAttribute("aria-expanded", "false");
		expect(app.errors).toEqual([]);
	});

	test("an image between paragraphs never folds; the control is right after the 1st and does not move", async ({
		app,
		backend,
		page,
	}) => {
		const img = backend.addShared({
			name: "menu.png",
			mime: "image/png",
			content: solidPng(64, 40, [60, 120, 200]),
			author: "dev",
			conversationId: CONV_IDS.backend,
		});
		agentSays(
			backend,
			`Uno: el resumen.\n\nDos: el porqué.\n\n![la pantalla](shared:${img.id})\n\nTres: el cambio.\n\n\`\`\`ts\nconst x = 1;\n\`\`\``,
		);
		const t = await open(app, page, CONV_IDS.backend, "Uno: el resumen.");
		const last = t.locator(".acp-consult", { hasText: "Uno: el resumen." });
		const order = () =>
			last
				.locator(".chat-md")
				.evaluate((md) =>
					[...md.children]
						.filter((c) => !(c as HTMLElement).hidden)
						.map((c) =>
							c.classList.contains("acp-fold-btn")
								? "control"
								: c.querySelector(".md-media, .md-strip")
									? "imagen"
									: c.classList.contains("chat-pre")
										? "código"
										: (c.textContent ?? "").split(":")[0],
						),
				);
		const btn = last.locator(".acp-fold-btn");
		await expect(btn).toHaveAccessibleName("Ver detalle (2 párrafos, código)");
		expect(await order()).toEqual(["Uno", "control", "imagen"]);
		await expect(last.locator(".md-media")).toBeVisible();
		await readAt(page, t, "Uno: el resumen.", 40);
		const y0 = (await btn.boundingBox())!.y;
		await btn.click();
		await expect(btn).toHaveText("Ocultar detalle ▴");
		expect(await order()).toEqual(["Uno", "control", "Dos", "imagen", "Tres", "código"]);
		expect(Math.abs((await btn.boundingBox())!.y - y0), "the control's top").toBeLessThanOrEqual(1);
		expect(app.errors).toEqual([]);
	});

	test("closed from far down a long body, the control comes back into view", async ({
		app,
		backend,
		page,
	}) => {
		const tall = `Resumen.\n\n${Array.from({ length: 30 }, (_, i) => `Párrafo ${i + 1} del detalle.`).join("\n\n")}`;
		agentSays(backend, tall);
		const t = await open(app, page, CONV_IDS.backend, "Resumen.");
		const last = t.locator(".acp-consult", { hasText: "Párrafo 30" });
		const btn = last.locator(".acp-fold-btn");
		// From the keyboard: open, read down with the wheel, close with Space.
		await btn.focus();
		await page.keyboard.press("Enter");
		await expect(btn).toHaveText("Ocultar detalle ▴");
		await last.getByText("Párrafo 30 del detalle.").scrollIntoViewIfNeeded();
		await expect(btn).not.toBeInViewport();
		await expect(btn).toBeFocused();
		await page.keyboard.press("Space");
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		await expect(btn).toBeInViewport();
		expect(app.errors).toEqual([]);
	});

	test("folded text is `until-found`: the browser's find opens it, and the control says so", async ({
		app,
		backend,
		page,
	}, info) => {
		test.skip(
			info.project.name === "webkit",
			"WebKit has no `hidden=until-found` (plain hidden there)",
		);
		agentSays(backend, ANSWER);
		const t = await open(app, page, CONV_IDS.backend, "Listo: los menús");
		const last = t.locator(".acp-consult", { hasText: "Listo: los menús" });
		const hidden = last.locator(".acp-fold-rest", { hasText: "Cambié actionMenu." });
		await expect(hidden).toHaveAttribute("hidden", "until-found");
		await expect(hidden).toBeHidden();
		// What Ctrl+F does on a match (Playwright cannot drive the find bar):
		// the browser shows the block and fires `beforematch` on it.
		await hidden.evaluate((el) => {
			el.removeAttribute("hidden");
			el.dispatchEvent(new Event("beforematch"));
		});
		const btn = last.locator(".acp-fold-btn");
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		await expect(last.getByText("Y el router no se toca.")).toBeVisible();
		expect(app.errors).toEqual([]);
	});

	test("a reader at the end who opens the last answer is not moved, nor pulled by the next one", async ({
		app,
		backend,
		page,
	}) => {
		agentSays(backend, ANSWER);
		const t = await open(app, page, CONV_IDS.backend, "Listo: los menús");
		await expect.poll(() => gap(t)).toBeLessThan(2);
		const top = await rowTop(t, "Listo: los menús");
		await t
			.locator(".acp-consult", { hasText: "Listo: los menús" })
			.locator(".acp-fold-btn")
			.click();
		await expect(t.getByText("Cambié actionMenu.")).toBeVisible();
		await stays(t, "Listo: los menús", top, "opened at the end");
		inTopic(backend, { to_id: "dev", body: "@dev una más" });
		await expect(t).toContainText("una más");
		await frame(page);
		await stays(t, "Listo: los menús", top, "news below while reading it");
		expect(app.errors).toEqual([]);
	});

	test("a link to the message and a search open it unfolded", async ({ app, backend, page }) => {
		const { consult } = natural(backend);
		await app.login("alice", `${topic(CONV_IDS.backend)}/m/${consult.id}`);
		const row = page.locator(`${THREAD} > [data-ids~="${consult.id}"]`);
		await expect(row).toBeInViewport();
		await expect(row.getByText("El diff es chico.")).toBeVisible();
		await expect(row.getByText("No toca el router.")).toBeVisible();
		await expect(
			row.locator(`[data-fold="b${consult.id}"] > .chat-md > .acp-fold-btn`),
		).toHaveAttribute("aria-expanded", "true");
		// What is searched for is seen: in the answer to the person's message.
		const last = page.locator(`${THREAD} .acp-consult`, { hasText: "Listo: los menús" });
		await expect(last.getByText("Cambié actionMenu.")).toBeHidden();
		if (app.mobile) {
			await page.getByRole("button", { name: "Acciones de la conversación" }).click();
			await page.getByRole("menuitem", { name: "Buscar en el tema" }).click();
		} else await page.getByRole("button", { name: "Buscar en este tema" }).click();
		const bar = page.getByRole("search");
		await bar.getByRole("searchbox").fill("Cambié actionMenu");
		await expect(bar.getByRole("status")).toHaveText("1 de 1");
		await expect(last.getByText("Cambié actionMenu.")).toBeVisible();
		await expect(last.getByText("Cambié actionMenu.")).toBeInViewport();
		expect(app.errors).toEqual([]);
	});

	test("«Copiar texto» copies the whole message, folded or not; the person's too", async ({
		app,
		backend,
		page,
		context,
	}) => {
		test.skip(app.mobile, "the clipboard permission is the desktop project's");
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		agentSays(backend, ANSWER);
		const t = await open(app, page, CONV_IDS.backend, "Listo: los menús");
		const copyOf = async (row: Locator) => {
			await row.hover();
			await row.getByRole("button", { name: "Acciones del mensaje" }).click();
			const items = page.getByRole("menuitem");
			await expect(items.nth(0)).toHaveText("Copiar texto");
			await expect(items.nth(1)).toHaveText("Copiar enlace");
			await items.nth(0).click();
			await expect(page.locator("#toast")).toContainText("Texto copiado.");
			return page.evaluate(() => navigator.clipboard.readText());
		};
		const last = t.locator(".acp-consult", { hasText: "Listo: los menús" });
		expect(await copyOf(last)).toBe(ANSWER);
		await expect(last.getByText("Cambié actionMenu.")).toBeHidden();
		expect(await copyOf(t.locator(".acp-post", { hasText: "@dev pregunta 20" }))).toBe(
			"@dev pregunta 20",
		);
		// A consult: its body and its answer, each whole.
		const consult = inTopic(backend, {
			from_id: "dev",
			to_id: "arq",
			state: "done",
			body: "Le pido a @arq que revise.\n\nEl diff es chico.",
			result_text: "Está bien.\n\nNo toca el router.",
		});
		const row = t.locator(`[data-ids~="${consult.id}"]`);
		await expect(row).toContainText("Está bien.");
		await row.hover();
		await row.getByRole("button", { name: "Acciones del mensaje" }).click();
		await expect(page.getByRole("menuitem")).toHaveText([
			"Copiar texto",
			"Copiar respuesta",
			"Copiar enlace",
			"Guardar",
			"Guardar como conocimiento…",
		]);
		await page.getByRole("menuitem", { name: "Copiar respuesta" }).click();
		await expect(page.locator("#toast")).toContainText("Texto copiado.");
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			"Está bien.\n\nNo toca el router.",
		);
		expect(app.errors).toEqual([]);
	});
});

// ── 9 · runs between agents (#442) ───────────────────────────────────────

test.describe("9 · a run of messages between agents reads as one row", () => {
	test.beforeEach(({ page }) =>
		page.addInitScript(() => localStorage.setItem("st:text-size", "large")),
	);

	const add = (backend: MockBackend, m: Parameters<MockBackend["addAcpMessage"]>[0], sec: number) =>
		backend.addAcpMessage({
			state: "done",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			created_at: at(sec),
			finished_at: at(sec),
			...m,
		});
	/** `n` finished requests between agents from `sec` on, each answered; `who` cycles. */
	const traffic = (backend: MockBackend, sec: number, n: number) =>
		Array.from({ length: n }, (_, i) => {
			const [from, to] = [
				["arq", "dev"],
				["dev", "qa"],
				["qa", "arq"],
			][(sec + i) % 3]!;
			return add(
				backend,
				{
					from_id: from,
					to_id: to,
					body: `Pedido ${sec + i}: revisá el PR #${1100 + ((sec + i) % 4)}.\n\nEl detalle técnico.`,
					result_text: `Hecho ${sec + i}.`,
				},
				sec + i,
			);
		});
	const group = (t: Locator) => t.locator(":scope > .acp-group");

	test("a run of 6 is one row: the count, who spoke, the union of what they name; 2 are not grouped", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 3);
		traffic(backend, 10, 6);
		fill(backend, 1, undefined, CONV_IDS.backend, 20);
		traffic(backend, 30, 2);
		fill(backend, 2, undefined, CONV_IDS.backend, 40);
		const t = await open(app, page);
		await expect(group(t)).toHaveCount(1);
		const row = group(t).first();
		await expect(row.locator(".acp-group-count")).toHaveText("6 mensajes entre agentes");
		await expect(row.locator(".acp-group-who")).toHaveText("@dev, @qa, @arq");
		await expect(row.locator(".acp-refs > *")).toHaveText(["#1102", "#1103", "#1100", "#1101"]);
		await expect(row.locator(".acp-group-card")).toHaveAttribute(
			"aria-label",
			"6 mensajes entre agentes, de @dev, @qa, @arq, referencias #1102, #1103, #1100, #1101",
		);
		const btn = row.getByRole("button", { name: "Ver los 6" });
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		// Its rows are in the thread, hidden; the run of 2 is not grouped.
		await expect(t.locator(":scope > [data-group]")).toHaveCount(6);
		await expect(t.getByText("Pedido 10:")).toBeHidden();
		await expect(t.getByText("Pedido 30:")).toBeVisible();
		await expect(t.getByText("Pedido 31:")).toBeVisible();
		// The run takes one row's height: no gap left by its hidden rows.
		const next = t.locator(":scope > *", { hasText: "@dev pregunta 20" }).first();
		const gapPx = await next.evaluate((n, rowSel) => {
			const r = n.parentElement!.querySelector(rowSel)!;
			return Math.round(n.getBoundingClientRect().top - r.getBoundingClientRect().bottom);
		}, ":scope > .acp-group");
		expect(gapPx).toBe(18);
		expect(app.errors).toEqual([]);
	});

	test("what is the person's breaks a run and stays out: «Para @owner:», a question, an interruption, one at work, the news line", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 2);
		traffic(backend, 10, 3);
		const owner = add(
			backend,
			{ from_id: "dev", to_id: "qa", notice: 1, body: "Te aviso.\n\nPara @owner: va hoy." },
			13,
		);
		traffic(backend, 14, 3);
		const [asking] = traffic(backend, 17, 1);
		backend.acpQuestions = [
			{ ...question(asking!.id, ["Sí", "No"]), agent: "dev", state: "answered" },
		];
		traffic(backend, 18, 3);
		const lost = add(
			backend,
			{ from_id: "arq", to_id: "dev", body: "Se cortó.", state: "uncertain" },
			21,
		);
		traffic(backend, 22, 3);
		const busy = add(
			backend,
			{ from_id: "arq", to_id: "dev", body: "Trabajando.", state: "running", finished_at: null },
			25,
		);
		traffic(backend, 26, 3);
		traffic(backend, 1600, 3);
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.readAt = at(1000);
		const t = await open(app, page, CONV_IDS.backend, "Hecho 1602.");
		await expect(group(t)).toHaveCount(6);
		for (const m of [owner, asking!, lost, busy])
			await expect(t.locator(`:scope > [data-ids~="${m.id}"]`)).not.toHaveAttribute(
				"data-group",
				/.*/,
			);
		// The news line is between two runs, never inside one.
		const order = await t.evaluate((el) =>
			[...el.children]
				.filter((c) => !(c as HTMLElement).hidden)
				.map((c) =>
					c.classList.contains("acp-divider")
						? "line"
						: c.classList.contains("acp-group")
							? "run"
							: "row",
				),
		);
		const line = order.indexOf("line");
		expect(order.slice(line - 1, line + 2)).toEqual(["run", "line", "run"]);
		expect(app.errors).toEqual([]);
	});

	test("opening and closing keeps the row in place; from the keyboard, Enter and Space; a link opens it", async ({
		app,
		backend,
		page,
	}) => {
		fill(backend, 3);
		const [first] = traffic(backend, 10, 6);
		fill(backend, 12, undefined, CONV_IDS.backend, 20);
		const t = await open(app, page);
		const row = group(t).first();
		await readAt(page, t, "6 mensajes entre agentes", 120);
		const top = await rowTop(t, "6 mensajes entre agentes");
		const btn = row.locator(".acp-group-btn");
		await btn.click();
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		await expect(btn).toHaveText("Ocultar ▴");
		await expect(t.getByText("Pedido 10:")).toBeVisible();
		// Each one as today: its first paragraph, the rest behind «Ver detalle».
		await expect(t.getByText("El detalle técnico.").first()).toBeHidden();
		await stays(t, "6 mensajes entre agentes", top, "opened");
		await btn.click();
		await expect(t.getByText("Pedido 10:")).toBeHidden();
		await stays(t, "6 mensajes entre agentes", top, "closed");
		// The keyboard reaches it; Enter and Space.
		await btn.focus();
		await page.keyboard.press("Enter");
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		await page.keyboard.press("Space");
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		await expect(btn).toBeFocused();
		// A link to a message inside a closed run opens the run and goes there.
		await page.goto(`/${topic(CONV_IDS.backend)}/m/${first!.id}`);
		const target = t.locator(`:scope > [data-ids~="${first!.id}"]`);
		await expect(target).toBeVisible();
		await expect(target).toBeInViewport();
		await expect(group(t).first().locator(".acp-group-btn")).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		expect(app.errors).toEqual([]);
	});

	test("phone, 360 px with «Muy grande»: the whole row is the control, 44 px at least, nothing overflows", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "phone");
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		await page.setViewportSize({ width: 360, height: 740 });
		fill(backend, 3);
		traffic(backend, 10, 6);
		fill(backend, 2, undefined, CONV_IDS.backend, 20);
		const t = await open(app, page);
		const card = group(t).first().locator(".acp-group-card");
		await card.scrollIntoViewIfNeeded();
		expectMinPx((await card.boundingBox())?.height, 44, "the run's row, a 44-px target");
		await card.locator(".acp-group-count").tap();
		await expect(card.locator(".acp-group-btn")).toHaveAttribute("aria-expanded", "true");
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360,
		);
		expect(await t.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
		expect(app.errors).toEqual([]);
	});
});
