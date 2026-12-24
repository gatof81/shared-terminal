// The image viewer's zoom and its ‹ › outside a message (#185): opened from
// the Biblioteca it walks the list's images; double tap / double click and
// + − 0 zoom; zoomed, a swipe moves the image instead of changing it.
// A real two-finger pinch cannot be driven here: the pinch below is made of
// synthetic pointer events, which proves the viewer's handling, not a phone.

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { PROJECT_IDS } from "./mockBackend.js";

const LIB = `#/projects/${PROJECT_IDS.web}/shared`;
const viewer = (page: Page) => page.locator(".shared-viewer .modal-card");

/** The image's transform scale (1 when fitted). */
async function scale(img: Locator): Promise<number> {
	return img.evaluate((el) => {
		const t = getComputedStyle(el).transform;
		return t === "none" ? 1 : new DOMMatrixReadOnly(t).a;
	});
}

/** Synthetic touch pointers on the stage: `moves` are [id, x, y] in order. */
async function touch(
	stage: Locator,
	downs: Array<[number, number, number]>,
	moves: Array<[number, number, number]>,
): Promise<void> {
	await stage.evaluate(
		(el, { downs, moves }) => {
			const fire = (type: string, [id, x, y]: [number, number, number]) =>
				el.dispatchEvent(
					new PointerEvent(type, {
						pointerId: id,
						pointerType: "touch",
						clientX: x,
						clientY: y,
						isPrimary: id === downs[0]?.[0],
						bubbles: true,
					}),
				);
			for (const d of downs) fire("pointerdown", d);
			for (const m of moves) fire("pointermove", m);
			const last = new Map<number, [number, number, number]>();
			for (const p of [...downs, ...moves]) last.set(p[0], p);
			for (const p of last.values()) fire("pointerup", p);
		},
		{ downs, moves },
	);
}

test.describe("the image viewer's zoom, and ‹ › outside a message", () => {
	test("‹ › walk the list's images; another image starts fitted", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", LIB);
		// The list's images, in its order (non-images are skipped by the viewer).
		const names = await page.locator(".sl-list .sl-row .sl-open").evaluateAll((els) =>
			els
				.map((e) => e.getAttribute("data-label") ?? "")
				.filter((l) => l.startsWith("Ver imagen: "))
				.map((l) => l.slice("Ver imagen: ".length)),
		);
		expect(names).toHaveLength(6);
		await page.getByRole("button", { name: `Ver imagen: ${names[1]}` }).click();
		const v = viewer(page);
		await expect(v.locator(".sv-count")).toHaveText("2 de 6");
		await expect(v.locator(".sv-caption")).toHaveText(names[1] as string);
		await v.getByRole("button", { name: "Imagen anterior" }).click();
		await expect(v.locator(".sv-caption")).toHaveText(names[0] as string);
		await expect(v.getByRole("button", { name: "Imagen anterior" })).toBeDisabled();
		await expect(v.getByRole("button", { name: "Imagen siguiente" })).toBeFocused();
		const img = v.locator(".sv-img");
		await expect(img).toBeVisible();
		await page.keyboard.press("+");
		await expect.poll(() => scale(img)).toBeCloseTo(1.5);
		await page.keyboard.press("ArrowRight");
		await expect(v.locator(".sv-caption")).toHaveText(names[1] as string);
		await expect.poll(() => scale(img)).toBe(1);
		await expect(v.getByRole("button", { name: "Ampliar" })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(v).toBeHidden();
	});

	test("double tap / double click and + − 0 zoom; the button toggles", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Ver imagen: paso-3.png" }).click();
		const v = viewer(page);
		const img = v.locator(".sv-img");
		await expect(img).toBeVisible();
		const box = (await v.locator(".sv-stage").boundingBox())!;
		const at = { x: box.x + box.width / 2 + 20, y: box.y + box.height / 2 + 20 };
		if (app.mobile) {
			await page.touchscreen.tap(at.x, at.y);
			await page.touchscreen.tap(at.x, at.y);
		} else await page.mouse.dblclick(at.x, at.y);
		// A 64 px image: the toggle goes to 2×.
		await expect.poll(() => scale(img)).toBe(2);
		await expect(v.getByRole("button", { name: "Ajustar" })).toBeVisible();
		// A double tap is not a tap: the bar stays.
		await expect(v.locator(".sv-bar")).toBeVisible();
		await v.getByRole("button", { name: "Ajustar" }).click();
		await expect.poll(() => scale(img)).toBe(1);
		await v.getByRole("button", { name: "Ampliar" }).focus();
		await page.keyboard.press("+");
		await page.keyboard.press("+");
		await expect.poll(() => scale(img)).toBeCloseTo(2.25);
		await page.keyboard.press("-");
		await expect.poll(() => scale(img)).toBeCloseTo(1.5);
		await page.keyboard.press("0");
		await expect.poll(() => scale(img)).toBe(1);
		// Never past 4× for a small image.
		for (let k = 0; k < 6; k++) await page.keyboard.press("+");
		await expect.poll(() => scale(img)).toBe(4);
	});

	test("a pinch zooms; zoomed, a swipe moves the image instead of changing it", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Ver imagen: paso-3.png" }).click();
		const v = viewer(page);
		const img = v.locator(".sv-img");
		await expect(img).toBeVisible();
		const count = await v.locator(".sv-count").textContent();
		const stage = v.locator(".sv-stage");
		const b = (await stage.boundingBox())!;
		const cx = b.x + b.width / 2;
		const cy = b.y + b.height / 2;
		// Two fingers 100 px apart moving to 300 px apart: 3×.
		await touch(
			stage,
			[
				[1, cx - 50, cy],
				[2, cx + 50, cy],
			],
			[
				[1, cx - 150, cy],
				[2, cx + 150, cy],
			],
		);
		await expect.poll(() => scale(img)).toBeCloseTo(3);
		// A horizontal swipe now pans: same image, still zoomed, the viewer open.
		await touch(stage, [[3, cx, cy]], [[3, cx - 120, cy]]);
		await expect(v.locator(".sv-count")).toHaveText(count ?? "");
		await expect.poll(() => scale(img)).toBeCloseTo(3);
		await touch(stage, [[4, cx, cy]], [[4, cx, cy + 200]]);
		await expect(v).toBeVisible();
		// Fitted again, the same swipe changes the image.
		await page.keyboard.press("0");
		await touch(stage, [[5, cx, cy]], [[5, cx - 120, cy]]);
		await expect(v.locator(".sv-count")).not.toHaveText(count ?? "");
	});

	test("a pinch that starts on ‹ zooms and does not change the image", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Ver imagen: paso-3.png" }).click();
		const v = viewer(page);
		const img = v.locator(".sv-img");
		await expect(img).toBeVisible();
		const count = (await v.locator(".sv-count").textContent()) ?? "";
		const prev = v.locator(".sv-prev");
		await expect(prev).toBeEnabled();
		const p = (await prev.boundingBox())!;
		const s = (await v.locator(".sv-stage").boundingBox())!;
		const px = p.x + p.width / 2;
		const y = p.y + p.height / 2;
		const sx = s.x + s.width / 2;
		// Finger 1 on ‹, finger 2 on the stage, spreading apart; finger 1 lifts
		// first, on ‹: a browser then clicks it (detail 1).
		await v.evaluate(
			(card, { px, sx, y }) => {
				const prevEl = card.querySelector(".sv-prev")!;
				const stageEl = card.querySelector(".sv-stage")!;
				const fire = (el: Element, type: string, id: number, x: number) =>
					el.dispatchEvent(
						new PointerEvent(type, {
							pointerId: id,
							pointerType: "touch",
							clientX: x,
							clientY: y,
							isPrimary: id === 1,
							bubbles: true,
						}),
					);
				fire(prevEl, "pointerdown", 1, px);
				fire(stageEl, "pointerdown", 2, sx);
				fire(stageEl, "pointermove", 2, sx + (sx - px));
				fire(prevEl, "pointerup", 1, px);
				prevEl.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
				fire(stageEl, "pointerup", 2, sx + (sx - px));
			},
			{ px, sx, y },
		);
		await expect.poll(() => scale(img)).toBeGreaterThan(1.5);
		await expect(v.locator(".sv-count")).toHaveText(count);
		// One finger's tap on ‹ is still a step.
		await page.keyboard.press("0");
		await v.evaluate(
			(card, { px, y }) => {
				const prevEl = card.querySelector(".sv-prev")!;
				for (const type of ["pointerdown", "pointerup"])
					prevEl.dispatchEvent(
						new PointerEvent(type, {
							pointerId: 3,
							pointerType: "touch",
							clientX: px,
							clientY: y,
							isPrimary: true,
							bubbles: true,
						}),
					);
				prevEl.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
			},
			{ px, y },
		);
		await expect(v.locator(".sv-count")).not.toHaveText(count);
	});

	test("from the search: ‹ › walk the found images that are loaded", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", LIB);
		await page.getByRole("button", { name: /^Buscar \((Ctrl\+K|⌘K)\)$/ }).click();
		await page.getByRole("combobox", { name: "Buscar" }).fill("paso");
		const files = page.getByRole("group", { name: "Archivos" }).getByRole("option");
		// Four found, three on the first page (+ «Ver 1 más»): the viewer walks those three.
		await expect(files).toHaveCount(4);
		await expect(files.last()).toContainText("Ver 1 más");
		await files.first().click();
		const v = viewer(page);
		await expect(v.locator(".sv-count")).toHaveText("1 de 3");
		await page.keyboard.press("ArrowRight");
		await expect(v.locator(".sv-count")).toHaveText("2 de 3");
	});
});
