// «Ajustes del proyecto» (#892 R-B, `#/projects/<pid>/settings`): the entry
// from the selector, its three tabs (#1746: an address each, the arrows,
// Back leaves the page), Rama de referencia (#1710), Instrucciones para los agentes (#1709), Secretos (add, the name's checks, replace, delete, the
// limit), its states, the archive confirmation's line about secrets — and
// that the page sends no resize to a terminal and keeps no secret value in
// the DOM after saving.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const SHOTS = process.env.PROJECT_SHOTS;
const WEB = PROJECT_IDS.web;
const SETTINGS = `#/projects/${WEB}/settings`;
const VALUE = "s3cr3t-valor-que-no-se-ve";

const resizes = (backend: MockBackend) =>
	backend.terminalSockets.flatMap((s) => s.sent).filter((f) => f.type === "resize").length;

/** No typed value anywhere in the document: text, attributes or a field's value. */
async function valueNowhere(page: Page, value: string): Promise<void> {
	const found = await page.evaluate((v) => {
		if (document.documentElement.outerHTML.includes(v)) return "html";
		for (const i of document.querySelectorAll("input, textarea"))
			if ((i as HTMLInputElement).value.includes(v)) return "field";
		return null;
	}, value);
	expect(found, "a secret value stayed in the page").toBeNull();
}

function seed(backend: MockBackend, names: string[]): void {
	backend.projectSecrets.set(
		WEB,
		names.map((name) => ({
			name,
			createdAt: "2026-12-01T10:00:00.000Z",
			updatedAt: "2026-12-02T10:00:00.000Z",
		})),
	);
}

const row = (page: Page, name: string) => page.locator(`.pset-row[data-name="${name}"]`);

test.describe("project settings", () => {
	test("from the selector into the page, its sections, and Back; no resize", async ({
		page,
		app,
		backend,
	}, info) => {
		seed(backend, ["API_TOKEN"]);
		await app.login("alice", `#/projects/${WEB}`);
		const r0 = resizes(backend);
		// The rail's foot is the account's: never a second «Ajustes».
		await expect(page.locator(".rail-foot-btn")).toHaveText("Cuenta");
		await page.locator(".rail-project").click();
		const items = page.getByRole("menuitem");
		await expect(items.filter({ hasText: /Renombrar|Ajustes del proyecto|Archivar/ })).toHaveText([
			"Renombrar…",
			"Ajustes del proyecto",
			"Archivar proyecto…",
		]);
		await page.getByRole("menuitem", { name: "Ajustes del proyecto" }).click();
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}$`));
		await expect(page.locator("#ps-settings-title")).toHaveText("Ajustes del proyecto");
		await expect(page).toHaveTitle(/Ajustes del proyecto/);
		// General (#1746): what is touched most, first.
		await expect(page.getByRole("tab", { name: "General" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.locator("#pset-panel-general .pset-h")).toHaveText([
			"Instrucciones para los agentes",
			"Secretos",
			"Rama de referencia",
			"Responsable",
			"Biblioteca",
			"Notificaciones",
		]);
		const secretsRegion = page.getByRole("region", { name: "Secretos" });
		await expect(secretsRegion.locator(".pset-help").first()).toContainText(
			"st secret run -- <comando>",
		);
		await expect(row(page, "API_TOKEN")).toContainText("API_TOKEN");
		await expect(row(page, "API_TOKEN")).toContainText("actualizado 2 dic");
		await expect(page.locator(".pset-note").first()).toContainText("[secreto:NOMBRE]");
		await expect(page.locator(".pset-note").first()).toContainText("Eso no lo protege del agente");
		await expect(page.locator(".pset-note").last()).toHaveText(
			"Si archivás el proyecto, sus secretos se borran.",
		);
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-settings.png` });
		if (app.mobile) {
			await page.getByRole("link", { name: "Volver al proyecto" }).click();
			await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}$`));
		} else {
			await page.goBack();
			await expect(page).not.toHaveURL(/settings/);
		}
		expect(resizes(backend) - r0, "no resize reached a terminal").toBe(0);
		expect(app.errors).toEqual([]);
	});

	test("tabs (#1746): an address each, ←→ Inicio Fin, Tab enters the chosen one, Back leaves the page; no resize", async ({
		page,
		app,
		backend,
	}) => {
		await app.login("alice", `#/projects/${WEB}`);
		const r0 = resizes(backend);
		await page.locator(".rail-project").click();
		await page.getByRole("menuitem", { name: "Ajustes del proyecto" }).click();
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}$`));
		const tab = (name: string) => page.getByRole("tab", { name, exact: true });
		const panel = (name: string) => page.getByRole("tabpanel", { name, exact: true });
		await expect(page.getByRole("tablist", { name: "Ajustes del proyecto" })).toBeVisible();
		await expect(page.getByRole("tab")).toHaveText(["General", "Automatización", "Esperas"]);
		await expect(panel("General")).toBeVisible();
		await expect(panel("Automatización")).toBeHidden();
		// Only the chosen tab is in the Tab order.
		await expect(tab("General")).toHaveAttribute("tabindex", "0");
		await expect(tab("Esperas")).toHaveAttribute("tabindex", "-1");
		await tab("General").focus();
		await page.keyboard.press("ArrowRight");
		await expect(tab("Automatización")).toBeFocused();
		await expect(tab("Automatización")).toHaveAttribute("aria-selected", "true");
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}/automatizacion$`));
		await expect(panel("Automatización").getByRole("group", { name: "Estado" })).toBeVisible();
		await expect(panel("General")).toBeHidden();
		await page.keyboard.press("End");
		await expect(tab("Esperas")).toBeFocused();
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}/esperas$`));
		await expect(panel("Esperas")).toContainText("Esperas abiertas (0)");
		await page.keyboard.press("ArrowRight");
		await expect(tab("General")).toBeFocused();
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}$`));
		await page.keyboard.press("ArrowLeft");
		await expect(tab("Esperas")).toBeFocused();
		await page.keyboard.press("Home");
		await expect(tab("General")).toBeFocused();
		await tab("Esperas").click();
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}/esperas$`));
		// A reload opens the same tab.
		await page.reload();
		await expect(tab("Esperas")).toHaveAttribute("aria-selected", "true");
		await expect(panel("Esperas")).toBeVisible();
		// The tabs replace the address (NAV-1): Back leaves the page.
		if (!app.mobile) {
			await page.goBack();
			await expect(page).not.toHaveURL(/settings/);
		}
		expect(resizes(backend) - r0, "no resize reached a terminal").toBe(0);
		expect(app.errors).toEqual([]);
	});

	test("instructions: the saved text, the count and its limit, save and empty; no resize", async ({
		page,
		app,
		backend,
	}, info) => {
		const web = backend.projects.find((p) => p.projectId === WEB)!;
		web.instructions = "Usá pnpm.";
		await app.login("alice", SETTINGS);
		const r0 = resizes(backend);
		const region = page.getByRole("region", { name: "Instrucciones para los agentes" });
		const field = region.getByLabel("Texto");
		const save = region.getByRole("button", { name: "Guardar instrucciones" });
		await expect(field).toHaveValue("Usá pnpm.");
		await expect(region.locator(".pset-help")).toContainText("st instructions");
		await expect(region.locator(".pset-count")).toHaveText("9 de 4.000 caracteres");
		// Nothing to save until it changes.
		await expect(save).toBeHidden();
		await field.fill("x".repeat(4001));
		await expect(region.locator(".pset-count")).toHaveText(
			"Sobra 1 carácter: acortalo para guardar.",
		);
		await expect(field).toHaveAttribute("aria-invalid", "true");
		await expect(save).toBeDisabled();
		if (SHOTS)
			await region.screenshot({ path: `${SHOTS}/${info.project.name}-instructions-over.png` });
		await field.fill("# Reglas\n- Usá pnpm\n- Tests primero\n\n");
		await expect(field).not.toHaveAttribute("aria-invalid", "true");
		if (SHOTS) {
			await page.screenshot({ path: `${SHOTS}/${info.project.name}-instructions.png` });
			if (app.mobile) {
				const size = page.viewportSize()!;
				await page.setViewportSize({ width: 360, height: size.height });
				await page.screenshot({ path: `${SHOTS}/${info.project.name}-360-instructions.png` });
				await page.setViewportSize(size);
			}
		}
		await save.click();
		await expect(
			page.locator(".toast-item", { hasText: "Se guardaron las instrucciones" }),
		).toBeVisible();
		expect(backend.projectInstructionWrites).toEqual(["# Reglas\n- Usá pnpm\n- Tests primero"]);
		await expect(field).toHaveValue("# Reglas\n- Usá pnpm\n- Tests primero");
		await expect(save).toBeHidden();
		// Emptied: a write of '', and its own words.
		await field.fill("");
		await save.click();
		await expect(
			page.locator(".toast-item", { hasText: "Se quitaron las instrucciones" }),
		).toBeVisible();
		expect(backend.projectInstructionWrites.at(-1)).toBe("");
		expect(web.instructions).toBe("");
		expect(resizes(backend) - r0, "no resize reached a terminal").toBe(0);
		expect(app.errors).toEqual([]);
	});

	test("reference branch: the remote's default, change it, a refusal in the field's words, back to empty; no resize", async ({
		page,
		app,
		backend,
	}, info) => {
		const web = backend.projects.find((p) => p.projectId === WEB)!;
		await app.login("alice", SETTINGS);
		const r0 = resizes(backend);
		const region = page.getByRole("region", { name: "Rama de referencia" });
		await expect(region.locator("p.pset-help")).toContainText("no se cambia solo");
		await expect(region.locator(".pset-auto-repo-line")).toContainText(
			"La rama por defecto del remoto",
		);
		const change = region.getByRole("button", { name: "Cambiar la rama de referencia" });
		await change.click();
		const field = region.getByLabel("Rama (vacía: la por defecto del remoto)");
		await expect(field).toBeFocused();
		await field.fill("a..b");
		await field.press("Enter");
		await expect(region.locator(".pset-err")).toContainText("sin «origin/»");
		await expect(field).toHaveAttribute("aria-invalid", "true");
		await field.fill(" develop ");
		await expect(field).not.toHaveAttribute("aria-invalid", "true");
		if (SHOTS)
			await region.screenshot({ path: `${SHOTS}/${info.project.name}-reference-form.png` });
		await region.getByRole("button", { name: "Guardar" }).click();
		await expect(
			page.locator(".toast-item", { hasText: "Rama de referencia: develop" }),
		).toBeVisible();
		expect(backend.projectReferenceWrites).toEqual(["a..b", "develop"]);
		expect(web.referenceBranch).toBe("develop");
		await expect(region.locator(".pset-name")).toHaveText("develop");
		await expect(change).toBeFocused();
		if (SHOTS) await region.screenshot({ path: `${SHOTS}/${info.project.name}-reference.png` });
		// Escape closes without a write; emptied: the remote's default again.
		await change.click();
		await field.press("Escape");
		await expect(field).toBeHidden();
		expect(backend.projectReferenceWrites).toHaveLength(2);
		await change.click();
		await field.fill("");
		await region.getByRole("button", { name: "Guardar" }).click();
		await expect(
			page.locator(".toast-item", {
				hasText:
					"Rama de referencia: la por defecto del remoto · rige desde el próximo mensaje de cada agente y para los trabajos nuevos.",
			}),
		).toBeVisible();
		expect(web.referenceBranch).toBe("");
		await expect(region.locator(".pset-auto-repo-line")).toContainText(
			"La rama por defecto del remoto",
		);
		expect(resizes(backend) - r0, "no resize reached a terminal").toBe(0);
		expect(app.errors).toEqual([]);
	});

	test("add: the name's checks by the field, the server's words, and no value left in the DOM", async ({
		page,
		app,
		backend,
	}, info) => {
		seed(backend, ["API_TOKEN"]);
		await app.login("alice", SETTINGS);
		await expect(row(page, "API_TOKEN")).toBeVisible();
		const r0 = resizes(backend);
		await page.getByRole("button", { name: "+ Agregar secreto" }).click();
		const form = page.locator(".pset-form");
		const name = form.getByLabel("Nombre");
		const value = form.getByLabel("Valor", { exact: true });
		const save = form.getByRole("button", { name: "Guardar" });
		const nameErr = page.locator(".pset-form .pset-err").first();

		// The client's own checks: format and ST_, nothing sent.
		await name.fill("1abc");
		await value.fill(VALUE);
		await save.click();
		await expect(nameErr).toHaveText(
			"Usá mayúsculas, números y _; empezá con una letra (hasta 64).",
		);
		await expect(name).toHaveAttribute("aria-invalid", "true");
		await name.fill("st_url");
		await expect(name).toHaveValue("ST_URL");
		await save.click();
		await expect(nameErr).toHaveText(
			"Los nombres que empiezan con ST_ son de Shared Terminal. Elegí otro.",
		);
		expect(backend.secretWrites).toEqual([]);
		// The server's: a system variable, an existing name.
		await name.fill("PATH");
		await save.click();
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-settings-add.png` });
		await expect(nameErr).toHaveText(
			"PATH es una variable del sistema y no se puede usar. Elegí otro nombre.",
		);
		await name.fill("API_TOKEN");
		await save.click();
		await expect(nameErr).toHaveText(
			"Ya existe API_TOKEN. Para cambiar su valor, usá «Reemplazar valor» en su fila.",
		);
		// A value over 4096 is said on save, never cut.
		await name.fill("DB_PASSWORD");
		await value.fill("x".repeat(4097));
		await save.click();
		await expect(page.locator(".pset-form .pset-err").last()).toHaveText(
			"El valor admite hasta 4096 caracteres de texto.",
		);
		await value.fill(VALUE);
		await save.click();
		await expect(row(page, "DB_PASSWORD")).toBeVisible();
		await expect(page.locator(".pset-form")).toHaveCount(0);
		expect(backend.secretWrites.at(-1)).toEqual({
			method: "POST",
			name: "DB_PASSWORD",
			value: VALUE,
		});
		await valueNowhere(page, VALUE);
		expect(resizes(backend) - r0, "no resize reached a terminal").toBe(0);
		expect(app.errors).toEqual([]);
	});

	test("replace and delete from the row's ⋯; a secret deleted elsewhere", async ({
		page,
		app,
		backend,
	}) => {
		seed(backend, ["API_TOKEN", "DB_PASSWORD"]);
		await app.login("alice", SETTINGS);
		await row(page, "API_TOKEN").getByRole("button", { name: "Acciones de API_TOKEN" }).click();
		await page.getByRole("menuitem", { name: "Reemplazar valor…" }).click();
		await page.getByLabel("Valor nuevo").fill(VALUE);
		await page.getByRole("button", { name: "Reemplazar" }).click();
		await expect(page.locator(".pset-form")).toHaveCount(0);
		expect(backend.secretWrites.at(-1)).toEqual({ method: "PUT", name: "API_TOKEN", value: VALUE });
		await valueNowhere(page, VALUE);

		// Deleted on another device: the toast, and the list read again.
		await row(page, "DB_PASSWORD").getByRole("button", { name: "Acciones de DB_PASSWORD" }).click();
		await page.getByRole("menuitem", { name: "Reemplazar valor…" }).click();
		backend.projectSecrets.set(
			WEB,
			backend.projectSecrets.get(WEB)!.filter((s) => s.name !== "DB_PASSWORD"),
		);
		await page.getByLabel("Valor nuevo").fill("otro-valor");
		await page.getByRole("button", { name: "Reemplazar" }).click();
		await expect(
			page.locator(".toast-item", { hasText: "DB_PASSWORD ya no existe" }),
		).toBeVisible();
		await expect(row(page, "DB_PASSWORD")).toHaveCount(0);
		await valueNowhere(page, "otro-valor");

		await row(page, "API_TOKEN").getByRole("button", { name: "Acciones de API_TOKEN" }).click();
		await page.getByRole("menuitem", { name: "Eliminar…" }).click();
		await expect(page.locator(".dialog-card .dialog-body")).toContainText("no se puede recuperar");
		await page.locator(".dialog-card .modal-primary-action").click();
		await expect(row(page, "API_TOKEN")).toHaveCount(0);
		await expect(page.getByRole("region", { name: "Secretos" }).locator(".pset-empty")).toHaveText(
			"Sin secretos todavía.",
		);
		expect(app.errors).toEqual([]);
	});

	test("states: an error with Reintentar, the limit of 64, an archived project", async ({
		page,
		app,
		backend,
	}) => {
		backend.secretsReadFails = 1;
		seed(
			backend,
			Array.from({ length: 64 }, (_, i) => `S_${String(i).padStart(2, "0")}`),
		);
		await app.login("alice", SETTINGS);
		await expect(page.locator(".pset .state-card-error")).toContainText(
			"No se pudieron cargar los secretos",
		);
		await page.getByRole("button", { name: "Reintentar" }).click();
		await expect(page.getByRole("region", { name: "Secretos" }).locator(".pset-row")).toHaveCount(
			64,
		);
		await expect(page.getByRole("button", { name: "+ Agregar secreto" })).toBeDisabled();
		await expect(page.getByRole("region", { name: "Secretos" }).locator(".pset-why")).toHaveText(
			"Llegaste al máximo de 64 secretos.",
		);
		// Archived meanwhile: the page's state, no error per secret.
		backend.projects[0]!.archivedAt = "2026-12-02T00:00:00Z";
		await row(page, "S_00").getByRole("button", { name: "Acciones de S_00" }).click();
		await page.getByRole("menuitem", { name: "Eliminar…" }).click();
		await page.locator(".dialog-card .modal-primary-action").click();
		await expect(page.locator(".pset .state-card h3")).toHaveText("Proyecto no encontrado");
		await expect(page.locator(".pset-h")).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("archiving the project says how many secrets go with it", async ({ page, app, backend }) => {
		seed(backend, ["A_TOKEN", "B_TOKEN"]);
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator(".rail-project").click();
		await page.getByRole("menuitem", { name: "Archivar proyecto…" }).click();
		await expect(page.locator(".dialog-card .dialog-body")).toContainText(
			"Se borran sus 2 secretos: los agentes dejan de recibirlos y no se pueden recuperar.",
		);
		await page.locator(".dialog-card .dialog-cancel").click();
		// None: no line.
		backend.projectSecrets.set(WEB, []);
		await page.locator(".rail-project").click();
		await page.getByRole("menuitem", { name: "Archivar proyecto…" }).click();
		await expect(page.locator(".dialog-card .dialog-body")).not.toContainText("secreto");
		await page.locator(".dialog-card .dialog-cancel").click();
	});
});
