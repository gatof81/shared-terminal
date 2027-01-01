// The Manager's Perfil (#/manager/profile, 8B.1-b) and its Memoria with date, origin and
// «Borrar» (8B.1-a, task #1356; ux-8b1a-detalle §1, §3): saved per field
// (CMP-16, never on change), one text per refusal, «¿Lo llamamos …?», the
// time zone, and the deferred delete with «Deshacer» and its expiry.

import type { Page, Route } from "@playwright/test";
import { expect, FIXED_NOW, test } from "./fixtures.js";
import { MANAGER_IDS } from "./mockBackend.js";

const PAGE = ".mp-page";
const PROFILE = `${PAGE} .mp-profile`;

const field = (page: Page, label: string) =>
	page.locator(`${PROFILE} .mp-field`, { has: page.locator(".mp-label", { hasText: label }) });

test.describe("Manager · Perfil", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
	});

	test("each field saves with its own «Guardar», never on change; the first save carries the zone", async ({
		app,
		backend,
		page,
	}) => {
		// Never saved: the defaults, as if saved (§1.6).
		backend.managerProfile = null;
		await app.login("alice", "#/manager/profile");
		const name = page.getByRole("textbox", { name: "Nombre" });
		await expect(name).toHaveValue("Manager");
		const nameField = field(page, "Nombre");
		const save = nameField.getByRole("button", { name: "Guardar nombre" });
		await expect(save).toBeHidden();
		await name.fill("Ada");
		await expect(save).toBeVisible();
		// The avatar follows what is typed: a preview, nothing sent.
		await expect(nameField.locator(".mp-face")).toHaveText("A");
		expect(backend.managerProfileWrites).toEqual([]);
		await name.press("Enter");
		await expect(nameField.locator(".mp-said")).toHaveText(
			"Guardado · rige desde su próximo mensaje",
		);
		const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
		expect(backend.managerProfileWrites).toEqual([{ displayName: "Ada", timezone: zone }]);
		await expect(save).toBeHidden();
		// The page's head names it at once (wide its title, on a phone the line under it).
		await expect(page.locator(".mp-page-head")).toContainText("Ada");

		// Under Estilo, what the rules ask and what can still slip: no promise the
		// server cannot keep (#1423).
		await expect(field(page, "Estilo").locator(".mp-promise")).toHaveText(
			"Con cualquier estilo, sus reglas le piden separar lo que sabe de lo que deduce y decirte cuando algo no cierra. La primera línea de una respuesta puede ser una deducción sin marcar: el detalle y la procedencia están debajo.",
		);

		// Estilo: the arrows walk the radiogroup and only change the screen.
		const styles = page.getByRole("radiogroup", { name: "Estilo" });
		await styles.getByRole("radio", { name: /^Directo/ }).focus();
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowRight");
		await expect(styles.getByRole("radio", { name: /^Formal/ })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		await expect(styles.getByRole("radio", { name: /^Formal/ })).toBeFocused();
		expect(backend.managerProfileWrites).toHaveLength(1);
		await field(page, "Estilo").getByRole("button", { name: "Guardar estilo" }).click();
		await expect.poll(() => backend.managerProfileWrites.at(-1)).toEqual({ style: "formal" });

		// Color: Violeta, its name under the circles, saved by its button.
		const colors = page.getByRole("radiogroup", { name: "Color" });
		await colors.getByRole("radio", { name: "Violeta" }).click();
		await expect(field(page, "Color").locator(".mp-color-name")).toHaveText("Violeta");
		await field(page, "Color").getByRole("button", { name: "Guardar color" }).click();
		await expect.poll(() => backend.managerProfileWrites.at(-1)).toEqual({ hue: 265 });
		await expect(colors.getByRole("radio", { name: "Violeta" })).toHaveAttribute(
			"aria-checked",
			"true",
		);

		// Detalle: a segmented (aria-pressed), its help by the chosen one.
		const detail = field(page, "Detalle");
		await detail.getByRole("button", { name: "Completo" }).click();
		await expect(detail.getByRole("button", { name: "Completo" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(detail).toContainText("Todo lo que encontró, con sus fuentes.");
		await detail.getByRole("button", { name: "Guardar detalle" }).click();
		await expect.poll(() => backend.managerProfileWrites.at(-1)).toEqual({ detail: "completo" });
		expect(app.errors).toEqual([]);
	});

	test("a name the browser refuses is said and not sent; one the backend refuses goes back, said by its code", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/profile");
		const name = page.getByRole("textbox", { name: "Nombre" });
		const said = field(page, "Nombre").locator(".mp-said");
		await name.fill("Ada@casa");
		await name.press("Enter");
		await expect(said).toHaveText("Sin «@»: se confundiría con una mención.");
		await expect(name).toHaveAttribute("aria-invalid", "true");
		await expect(name).toHaveAccessibleDescription(/Sin «@»/);
		expect(backend.managerProfileWrites).toEqual([]);
		// The backend's own rule (another tab, a rule the browser does not know).
		backend.override = async (method: string, path: string, route: Route) => {
			if (method !== "PUT" || path !== "/acp/manager/profile") return false;
			await route.fulfill({
				status: 400,
				contentType: "application/json",
				body: '{"error":"bad-display-name"}',
			});
			return true;
		};
		await name.fill("Nora");
		await expect(said).toBeHidden();
		await name.press("Enter");
		await expect(said).toHaveText(
			"Ese nombre no se puede usar: una línea, hasta 32 caracteres y sin «@».",
		);
		await expect(said).toHaveAttribute("role", "alert");
		// The field is back to the saved name.
		await expect(name).toHaveValue("Ada");
	});

	test("instructions: the room left, and past the cap «Guardar» waits", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/profile");
		const box = page.getByRole("textbox", { name: "Instrucciones" });
		const f = field(page, "Instrucciones");
		await expect(box).toHaveAccessibleDescription("Queda el 100 % del espacio");
		await box.fill("Primero lo trabado.");
		await expect(f.locator(".mp-room")).toHaveText("Queda el 98 % del espacio");
		await box.fill("ñ".repeat(800));
		await expect(f.locator(".mp-room")).toHaveText(
			"No entra: sobra un 7 %. Acortalo para guardar.",
		);
		await expect(box).toHaveAttribute("aria-invalid", "true");
		await expect(f.getByRole("button", { name: "Guardar instrucciones" })).toBeHidden();
		await box.fill("Sin emojis.");
		await f.getByRole("button", { name: "Guardar instrucciones" }).click();
		await expect
			.poll(() => backend.managerProfileWrites.at(-1))
			.toEqual({
				instructions: "Sin emojis.",
			});
	});

	test("«¿Lo llamamos …?»: the name of its session, offered once", async ({
		app,
		backend,
		page,
	}) => {
		backend.managerProfile = null;
		backend.sessions.find((s) => s.sessionId === MANAGER_IDS.session)!.name = "Ada";
		await app.login("alice", "#/manager/profile");
		const offer = page.locator(`${PAGE} .mp-offer`);
		await expect(offer).toContainText(
			"¿Lo llamamos «Ada»? Es el nombre que le pusiste a su sesión al crearlo.",
		);
		await offer.getByRole("button", { name: "Usar este nombre" }).click();
		await expect(offer).toBeHidden();
		expect(backend.managerProfileWrites[0]).toMatchObject({ displayName: "Ada" });
		await expect(page.getByRole("textbox", { name: "Nombre" })).toHaveValue("Ada");
	});
});

test.describe("Manager · Perfil · another time zone", () => {
	test.use({ timezoneId: "Europe/Madrid" });

	test("a device in another zone: both said, and only its button changes it", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada" });
		await app.login("alice", "#/manager/profile");
		const line = page.locator(`${PROFILE} .mp-zone`);
		await expect(line).toContainText("Tu zona guardada es");
		const use = line.getByRole("button", { name: /^Usar / });
		await expect(use).toBeVisible();
		expect(backend.managerProfileWrites).toEqual([]);
		await use.click();
		await expect.poll(() => backend.managerProfileWrites).toEqual([{ timezone: "Europe/Madrid" }]);
		await expect(line).toContainText("Zona horaria:");
	});
});

test.describe("Manager · Memoria", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager({ displayName: "Ada" });
	});

	const row = (page: Page, text: string) => page.locator(`${PAGE} .mp-memline`, { hasText: text });

	test("each memory with its date, where it came from and the index, closed", async ({
		app,
		page,
	}) => {
		await app.login("alice", "#/manager/memory");
		await expect(page.locator(`${PAGE} .mp-lead`)).toHaveText(
			"Lo que recuerda entre conversaciones. Para corregirlo, pedíselo; para que lo olvide, borralo.",
		);
		await expect(row(page, "Prefiere listas cortas").locator(".mp-memline-sub")).toHaveText(
			"guardado el 30-10 · en «Cómo prefiero los resúmenes» ›",
		);
		await expect(row(page, "Trabaja de lunes").locator(".mp-memline-sub")).toHaveText(
			"guardado el 28-10 · sin origen · no está en el índice",
		);
		const toggle = page.getByRole("button", { name: /^Índice que lee al empezar · 1 línea/ });
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(page.locator("#mp-index-body")).toBeHidden();
		await toggle.click();
		await expect(page.locator("#mp-index-body")).toHaveText("Listas cortas — lo trabado arriba");
		// Its origin opens that conversation.
		await row(page, "Prefiere listas cortas").getByRole("link").click();
		await expect(page).toHaveURL(new RegExp(`#/manager/c/${MANAGER_IDS.prefs}$`));
	});

	test("«¿sigue valiendo?» past 90 days, after the date, with one help line (8B.1-b §2)", async ({
		app,
		backend,
		page,
	}) => {
		// FIXED_NOW is 31-10-2026: 91 days back is 01-08, 90 is 02-08. Noon UTC,
		// the same local day wherever the browser runs.
		const files = backend.agentMemory.get("manager") as unknown as Array<{
			file: string;
			frontmatter: { modified: string | null };
		}>;
		const at = (file: string, modified: string) => {
			files.find((f) => f.file === file)!.frontmatter.modified = modified;
		};
		at("listas-cortas.md", "2026-08-01T12:00:00.000Z");
		at("semana.md", "2026-08-02T12:00:00.000Z");
		await app.login("alice", "#/manager/memory");
		await expect(row(page, "Prefiere listas cortas").locator(".mp-memline-sub")).toHaveText(
			"guardado el 01-08 · ¿sigue valiendo? · en «Cómo prefiero los resúmenes» ›",
		);
		await expect(row(page, "Trabaja de lunes").locator(".mp-memline-sub")).toHaveText(
			"guardado el 02-08 · sin origen · no está en el índice",
		);
		const help = page.locator(`${PAGE} .mp-stale-help`);
		await expect(help).toHaveText(
			"«¿sigue valiendo?»: lleva más de 90 días sin cambios. Si ya no vale, corregilo o borralo.",
		);
		// The actions are today's, nothing new (spec §2).
		await expect(row(page, "Prefiere listas cortas").getByRole("button")).toHaveText([
			"Corregir…",
			"Borrar",
		]);
		// Marked, then waiting to be deleted: no date, no mark, no help.
		await row(page, "Prefiere listas cortas").getByRole("button", { name: "Borrar" }).click();
		await expect(page.locator(PAGE)).not.toContainText("¿sigue valiendo?");
		await expect(help).toHaveCount(0);
	});

	test("no mark and no help line within 90 days", async ({ app, page }) => {
		await app.login("alice", "#/manager/memory");
		await expect(row(page, "Prefiere listas cortas")).toBeVisible();
		await expect(page.locator(PAGE)).not.toContainText("¿sigue valiendo?");
		await expect(page.locator(`${PAGE} .mp-stale-help`)).toHaveCount(0);
	});

	test("«Borrar» then «Deshacer»: nothing is sent, the row comes back", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/memory");
		await row(page, "Trabaja de lunes").getByRole("button", { name: "Borrar" }).click();
		const waiting = page.getByRole("group", {
			name: /^Se va a borrar en unos segundos: «Trabaja de lunes/,
		});
		await expect(waiting).toContainText(/Se borra en \d+ s: «Trabaja de lunes/);
		const undo = waiting.getByRole("button", { name: "Deshacer" });
		await expect(undo).toBeFocused();
		await undo.click();
		await expect(
			row(page, "Trabaja de lunes").getByRole("button", { name: "Borrar" }),
		).toBeFocused();
		await page.waitForTimeout(300);
		expect(backend.managerMemoryDeletes).toEqual([]);
	});

	test("«Borrar» left alone: sent at 10 s, said once confirmed, with «Reiniciar contexto…»", async ({
		app,
		backend,
		page,
	}) => {
		await page.clock.install({ time: new Date(FIXED_NOW) });
		await app.login("alice", "#/manager/memory");
		await row(page, "Trabaja de lunes").getByRole("button", { name: "Borrar" }).click();
		await expect(page.locator(`${PAGE} .is-pending`)).toBeVisible();
		await page.clock.fastForward(9_000);
		expect(backend.managerMemoryDeletes).toEqual([]);
		await page.clock.fastForward(1_500);
		const note = page.locator(`${PAGE} .is-deleted`);
		await expect(note).toContainText(
			"Borraste «Trabaja de lunes a viernes; los fines de semana no espera respuestas».",
		);
		await expect(note).toContainText(
			"Una conversación abierta puede seguir recordándolo hasta que reinicies el contexto.",
		);
		expect(backend.managerMemoryDeletes).toEqual(["semana.md"]);
		await note.getByRole("button", { name: "Reiniciar contexto…" }).click();
		await expect(page.getByRole("dialog", { name: "Reiniciar contexto" })).toBeVisible();
	});

	test("a refusal brings the row back with why; leaving Memoria sends what waits", async ({
		app,
		backend,
		page,
	}) => {
		backend.managerMemoryDeleteFailure = "busy";
		await page.clock.install({ time: new Date(FIXED_NOW) });
		await app.login("alice", "#/manager/memory");
		await row(page, "Trabaja de lunes").getByRole("button", { name: "Borrar" }).click();
		await page.clock.fastForward(10_500);
		const back = row(page, "Trabaja de lunes");
		await expect(back.locator(".mp-memline-error")).toHaveText(
			"No se borró: Ada está respondiendo. Probá cuando termine.",
		);
		await expect(back.locator(".mp-memline-error")).toHaveAttribute("role", "alert");
		await expect(back.getByRole("button", { name: "Borrar" })).toBeVisible();
		// Again, and away to Perfil before 10 s: sent on leaving; told by a toast there.
		await back.getByRole("button", { name: "Borrar" }).click();
		await page.evaluate(() => {
			location.hash = "#/manager/profile";
		});
		await expect.poll(() => backend.managerMemoryDeletes).toEqual(["semana.md", "semana.md"]);
		const toast = page.locator("#toast");
		await expect(toast).toContainText("No se borró: Ada está respondiendo. Probá cuando termine.");
		await expect(toast.getByRole("button", { name: "Ir a Memoria" })).toBeVisible();
	});
});
