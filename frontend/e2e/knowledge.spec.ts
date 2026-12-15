// «Conocimiento» (Etapa 6, #527, ux-detalle §1): the rail's fourth page in
// a 2×2 grid, whole at 360 px and 125 %; the list with its fixed line, its
// rows of two lines (state, category, global, author and verification,
// external origin), its count, its states and the live frames.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, type MockKnowledge, PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;
const KN = `#/projects/${HZ}/knowledge`;
const rows = (page: Page) => page.locator(".kn-row");

let next = 1;
function entry(backend: MockBackend, k: Partial<MockKnowledge> & { title: string }): MockKnowledge {
	const at = k.updatedAt ?? "2026-12-12T10:14:00Z";
	const e: MockKnowledge = {
		id: next++,
		projectId: HZ,
		text: "Texto.",
		category: "decision",
		state: "current",
		author: "owner",
		verifiedBy: "owner",
		verifiedAt: at,
		external: false,
		supersededBy: null,
		createdAt: at,
		version: 1,
		...k,
		updatedAt: at,
	};
	backend.knowledge.push(e);
	return e;
}

function seed(backend: MockBackend): void {
	entry(backend, {
		title: "El deploy se verifica con «Este servidor»",
		updatedAt: "2026-12-12T10:14:00Z",
	});
	entry(backend, {
		title: "Los e2e corren en la imagen de Playwright, no en el host",
		projectId: null,
		category: "procedure",
		author: "qa",
		updatedAt: "2026-12-10T09:00:00Z",
	});
	entry(backend, {
		title: "El puerto 3001 lo usa el backend de desarrollo",
		category: "fact",
		author: "dev",
		verifiedBy: "qa",
		updatedAt: "2026-12-09T09:00:00Z",
	});
	entry(backend, {
		title: "El token de GitHub no lee Deployments en este repo",
		category: "known-issue",
		state: "unverified",
		author: "arq",
		verifiedBy: null,
		verifiedAt: null,
		external: true,
		updatedAt: "2026-12-08T09:00:00Z",
	});
	// Not in the default view (live: current and unverified).
	entry(backend, { title: "Una vieja", state: "invalidated", updatedAt: "2026-12-01T09:00:00Z" });
	// Another project's: never listed here.
	entry(backend, { title: "De otro proyecto", projectId: "otro" });
}

test.describe("Conocimiento", () => {
	test.beforeEach(({ backend }) => {
		backend.enableConversations();
		next = 1;
	});

	for (const size of ["normal", "xlarge"] as const)
		test(`the rail: four pages in 2×2, whole at 360 px (${size})`, async ({ app, page }) => {
			if (app.mobile) await page.setViewportSize({ width: 360, height: 760 });
			if (size === "xlarge")
				await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
			await app.login("alice", `#/projects/${HZ}`);
			const links = page.locator(".rail-pages .rail-page");
			await expect(links).toHaveText(["Tablero", "Biblioteca", "Guardados", "Conocimiento"]);
			const check = async () => {
				const boxes = await links.evaluateAll((as) =>
					as.map((a) => {
						const r = a.getBoundingClientRect();
						const label = a.querySelector<HTMLElement>(".rail-page-label")!;
						return {
							x: Math.round(r.x),
							y: Math.round(r.y),
							h: r.height,
							cut: label.scrollWidth > label.clientWidth,
						};
					}),
				);
				// Two rows of two: Tablero · Biblioteca / Guardados · Conocimiento.
				expect(boxes[0]!.y).toBe(boxes[1]!.y);
				expect(boxes[2]!.y).toBe(boxes[3]!.y);
				expect(boxes[2]!.y).toBeGreaterThan(boxes[0]!.y);
				expect(boxes[0]!.x).toBe(boxes[2]!.x);
				for (const b of boxes) {
					expect(b.cut).toBe(false);
					expect(b.h).toBeGreaterThanOrEqual(app.mobile ? 44 : 40);
				}
			};
			await check();
		});

	test("from the rail: the fixed line, rows of two lines, the count", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", `#/projects/${HZ}`);
		await page.locator(".rail-knowledge-row").click();
		await expect(page).toHaveURL(new RegExp(`${KN}$`));
		await expect(page.locator("#ps-knowledge-title")).toHaveText("Conocimiento");
		await expect(page.locator(".rail-knowledge-row")).toHaveAttribute("aria-current", "page");
		await expect(page.locator(".kn-informs")).toHaveText(
			"El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.",
		);
		await expect(page.locator(".kn-count")).toHaveText("4 entradas");
		await expect(rows(page).locator(".kn-title")).toHaveText([
			"El deploy se verifica con «Este servidor»",
			"Los e2e corren en la imagen de Playwright, no en el host",
			"El puerto 3001 lo usa el backend de desarrollo",
			"El token de GitHub no lee Deployments en este repo",
		]);
		await expect(rows(page).locator(".kn-line2")).toHaveText([
			"vigente · decisión · escrita por vos",
			"vigente · procedimiento · global · de @qa · verificada por vos",
			"vigente · hecho · de @dev · verificada por @qa",
			"por verificar · problema conocido · de @arq · origen externo",
		]);
		await expect(rows(page).first().locator(".kn-date")).toHaveText("12 dic");
		await expect(rows(page).last().locator(".chip")).toHaveClass(/tone-warn/);
		await expect(rows(page).first().locator(".kn-open")).toHaveAccessibleName(
			"El deploy se verifica con «Este servidor», vigente, decisión, escrita por vos, 12 de diciembre",
		);
	});

	test("empty, error with «Reintentar», and an entry written elsewhere enters live", async ({
		app,
		backend,
		page,
	}) => {
		backend.knowledgeFailure = 502;
		await app.login("alice", KN);
		await expect(page.locator(".state-card h3")).toHaveText("No se pudo leer el conocimiento");
		await expect(page.locator(".state-card p")).toHaveText(
			"El servidor respondió con un error (502). Reintentá en unos segundos.",
		);
		backend.knowledgeFailure = 0;
		await page.getByRole("button", { name: "Reintentar" }).click();
		await expect(page.locator(".files-state-empty")).toHaveText(
			"Todavía no hay conocimiento en este proyecto. Lo que se guarde acá lo consultan los agentes del proyecto; lo global, los de todos.",
		);
		const k = entry(backend, {
			title: "Los agentes leen esto",
			author: "dev",
			state: "unverified",
			verifiedBy: null,
		});
		backend.pushAcp({ type: "knowledge", knowledge: backend.knowledgeView(k) });
		await expect(rows(page).locator(".kn-title")).toHaveText(["Los agentes leen esto"]);
		await expect(page.locator(".kn-count")).toHaveText("1 entrada");
		backend.pushAcp({ type: "knowledge", purged: { id: k.id, projectId: HZ } });
		await expect(rows(page)).toHaveCount(0);
	});
});
