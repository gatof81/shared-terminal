// The Manager's «Avisos» and what its topics draw from 8D's data (task #1411;
// ux-8d.md, ux-8d-adenda.md, spec-8d §6 and §12): the switch, «Hoy»,
// «Programado» with its in-place «Deshacer», the digest's form, the quiet
// window; the «Programado» line under an answer, a reminder that arrived
// with «Listo» and «Posponer», and «Resúmenes» with its quiet line and «No
// corrió». And the rule of 8B.1-a: over a backend without 8D (R49), none of
// it appears, and its 404 is asked once and never shown.

import { expect, test } from "./fixtures.js";
import { MANAGER_IDS } from "./mockBackend.js";

const PAGE = ".mp-page";

test.describe("Manager · Avisos (8D)", () => {
	test("over a backend without 8D: no Avisos, no lines, the 404 asked once and never said", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		await app.login("alice", `#/manager/c/${MANAGER_IDS.prefs}`);
		await expect(page.locator(".acp-result").first()).toBeVisible();
		const digestReads = () =>
			backend.requests.filter((r) => r.path === "/acp/manager/digest").length;
		await expect.poll(digestReads).toBe(1);
		await page.goto(`/#/manager/settings`);
		await expect(page.locator(`${PAGE} .mp-profile`)).toBeVisible();
		await page.goto(`/#/manager/c/${MANAGER_IDS.changes}`);
		await expect(page.locator(".acp-result").first()).toBeVisible();
		// The rail keeps its two pages; nothing of 8D in the thread.
		if (!app.mobile) {
			const pages = page.locator(".rail-pages");
			await expect(pages.locator(".rail-page")).toHaveText(["Memoria", "Ajustes"]);
		}
		await expect(page.locator(".mgr-sysline, .acp-kind-word, .mgr-held")).toHaveCount(0);
		expect(backend.requests.some((r) => r.path === "/acp/manager/reminders")).toBe(false);
		// Its address leads to its conversations, no error said.
		await page.goto("/#/manager/notices");
		// (Wide, its conversations open the last one: either way not «Avisos».)
		await expect(page).toHaveURL(/#\/manager(\/c\/[^/]+)?$/);
		await expect(page.locator("[role=alert]:visible, .state-box:visible")).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("Avisos: the switch, Hoy, Programado by its next time, «Deshacer» in place", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", "#/manager/notices");
		const root = page.locator(PAGE);
		await expect(
			root.getByRole("checkbox", { name: "Puede escribirte por su cuenta" }),
		).toBeChecked();
		await expect(root).toContainText("Usó 2 de 6 activaciones propias. Se renuevan a las 00:00.");
		// The digest (next Monday) before the reminder (Friday 6-11).
		const rows = root.locator(".mn-list:not(.mn-past-body) > .mn-row");
		await expect(rows).toHaveCount(2);
		await expect(rows.nth(0)).toContainText("08:00");
		await expect(rows.nth(0)).toContainText("lun a vie");
		await expect(rows.nth(0)).toContainText(
			"Resumen · «Lo que me espera y lo que pasó a la noche»",
		);
		await expect(rows.nth(0)).toContainText(
			"Último: hoy 08:00 · no corrió: la sesión de Ada estaba detenida",
		);
		await expect(rows.nth(1)).toContainText("vie 06-11, 09:00");
		await expect(rows.nth(1)).toContainText("Recordatorio · «Decidir lo del proveedor»");
		await expect(rows.nth(1)).toContainText("Lo pediste el 31-10 en «Proveedores» ›");
		await expect(root.getByRole("button", { name: "Configurar el resumen" })).toHaveCount(0);
		await expect(root).toContainText(
			"Este dispositivo no recibe avisos · Activar en Notificaciones ›",
		);

		// «Cancelar»: no confirmation, «Deshacer» in the row; «Deshacer» opens it again at its hour.
		await root.getByRole("button", { name: "Cancelar «Decidir lo del proveedor»" }).click();
		await expect(root).toContainText("Cancelaste el recordatorio «Decidir lo del proveedor»");
		await expect(root.getByRole("button", { name: "Deshacer" })).toBeFocused();
		await root.getByRole("button", { name: "Deshacer" }).click();
		await expect(rows.nth(1)).toContainText("Recordatorio · «Decidir lo del proveedor»");
		expect(backend.noticeWrites.map((w) => [w.path, w.body])).toEqual([
			["/acp/manager/reminders/501/cancel", {}],
			["/acp/manager/reminders/501/snooze", { at: "2026-11-06T08:00Z" }],
		]);

		// «Quitar» the digest: the switch off in the profile, «Deshacer» puts it back.
		await root.getByRole("button", { name: "Quitar el resumen" }).click();
		await expect(root).toContainText("Quitaste el resumen");
		await expect.poll(() => backend.managerProfileWrites.at(-1)).toEqual({ digestOn: false });
		await root.getByRole("button", { name: "Deshacer" }).click();
		await expect.poll(() => backend.managerProfileWrites.at(-1)).toEqual({ digestOn: true });
		await expect(root.getByRole("button", { name: "Editar el resumen" })).toBeVisible();

		// «Anteriores» folded; open, the delivered and the cancelled.
		const past = root.getByRole("button", { name: /^Anteriores · 2/ });
		await expect(past).toHaveAttribute("aria-expanded", "false");
		await past.click();
		await expect(root.locator(".mn-past-body")).toContainText("Recordatorio · «Llamar a Marta»");
		await expect(root.locator(".mn-past-body")).toContainText("cancelado");

		// Off: «En pausa desde …», «Programado · en pausa», no «Hoy».
		await root.getByRole("checkbox", { name: "Puede escribirte por su cuenta" }).uncheck();
		await expect.poll(() => backend.managerProfileWrites.at(-1)).toEqual({ proactive: false });
		await expect(root.locator(".mn-paused")).toContainText("En pausa desde el sábado 31-10, 11:30");
		await expect(root.getByRole("heading", { name: "Programado · en pausa" })).toBeVisible();
		await expect(root.getByRole("heading", { name: "Hoy" })).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("never turned on: what it would do, everything editable, no «Hoy»", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices({ proactive: false, proactiveAt: null, digestOn: false });
		backend.managerReminders = [];
		await app.login("alice", "#/manager/notices");
		const root = page.locator(PAGE);
		await expect(root).toContainText("Apagado: Ada solo te contesta cuando le escribís.");
		await expect(root.getByRole("note")).toContainText(
			"Si lo encendés, Ada también puede escribirte primero:",
		);
		await expect(root.getByRole("heading", { name: "Hoy" })).toHaveCount(0);
		await expect(root).toContainText("Nada programado.");
		await expect(root.getByRole("button", { name: "Configurar el resumen" })).toBeVisible();
		await root.getByRole("checkbox", { name: "Puede escribirte por su cuenta" }).check();
		await expect.poll(() => backend.managerProfileWrites.at(-1)).toEqual({ proactive: true });
		await expect(root.getByRole("note")).toHaveCount(0);
		await expect(root.getByRole("heading", { name: "Hoy" })).toBeVisible();
	});

	test("the digest's form: its days, the quiet window and the cap say why «Guardar» waits", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices({ digestOn: false });
		await app.login("alice", "#/manager/notices");
		const root = page.locator(PAGE);
		await root.getByRole("button", { name: "Configurar el resumen" }).click();
		const form = root.getByRole("group", { name: "Resumen" });
		const save = form.getByRole("button", { name: "Guardar" });
		const time = form.getByLabel(/^Hora · hora de/);
		await expect(time).toBeFocused();
		await time.fill("07:30");
		await expect(form.getByRole("alert")).toHaveText(
			"Las 07:30 caen en tu horario de silencio (22:00–08:00): elegí otra hora o cambiá el horario.",
		);
		await expect(save).toBeDisabled();
		await time.fill("08:30");
		await expect(save).toBeEnabled();
		// «Elegir»: the seven days, none chosen → its reason.
		await form.getByRole("button", { name: "Elegir" }).click();
		for (const d of ["lunes", "martes", "miércoles", "jueves", "viernes"])
			await form.getByRole("button", { name: d, exact: true }).click();
		await expect(form.getByRole("alert")).toHaveText("Elegí al menos un día.");
		await expect(save).toBeDisabled();
		await form.getByRole("button", { name: "lunes", exact: true }).click();
		await form.getByRole("button", { name: "viernes", exact: true }).click();
		await expect(form).toContainText("Lunes y viernes a las 08:30.");
		await form.getByLabel("Qué cubrir").fill("ñ".repeat(251));
		await expect(form.getByRole("alert")).toHaveText("Es demasiado largo: acortalo un poco.");
		await expect(save).toBeDisabled();
		await form.getByLabel("Qué cubrir").fill("Lo trabado primero");
		await save.click();
		await expect
			.poll(() => backend.managerProfileWrites.at(-1))
			.toEqual({
				digestOn: true,
				digestTime: "08:30",
				digestDays: [1, 5],
				digestCover: "Lo trabado primero",
			});
		await expect(root.locator(".mn-row").first()).toContainText("Resumen · «Lo trabado primero»");
		await expect(root.locator(".mn-row").first()).toContainText("lun y vie");
	});

	test("the quiet window may not cover the digest", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", "#/manager/notices");
		const quiet = page
			.locator(PAGE)
			.locator("section", { has: page.getByRole("heading", { name: "Horario de silencio" }) });
		await quiet.getByLabel("a", { exact: true }).fill("09:00");
		await expect(quiet.getByRole("alert")).toHaveText(
			"Tu resumen corre a las 08:00: el horario de silencio no puede incluirlo. Cambiá primero la hora del resumen.",
		);
		await expect(
			quiet.getByRole("button", { name: "Guardar el horario de silencio" }),
		).toBeDisabled();
		await quiet.getByLabel("a", { exact: true }).fill("07:00");
		await quiet.getByRole("button", { name: "Guardar el horario de silencio" }).click();
		await expect
			.poll(() => backend.managerProfileWrites.at(-1))
			.toEqual({
				quietFrom: "22:00",
				quietTo: "07:00",
			});
		await expect(quiet).toContainText("Guardado");
	});

	test("in its topic: «Programado» under the answer, a reminder with «Listo» and «Posponer»", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.suppliers}`);
		// The line comes from the reminder's row, not the answer's text.
		const line = page.locator(".mgr-sysline");
		await expect(line).toHaveCount(2);
		await expect(line.nth(1)).toContainText(
			"Programado · Recordatorio · vie 06-11, 09:00 · «Decidir lo del proveedor»",
		);
		await expect(line.nth(0)).toContainText("ya llegó");
		// The reminder that arrived: the kind word, the text, the foot — no Shared Terminal note.
		const rem = page.locator(".acp-result", {
			has: page.locator(".acp-kind-word", { hasText: "Recordatorio" }),
		});
		await expect(rem).toContainText("Llamar a Marta");
		await expect(rem.locator(".mgr-foot")).toHaveText(
			"Te escribo porque me lo pediste el viernes 30-10 · Ir a ese mensaje ↑",
		);
		await expect(page.locator(".acp-topic-note")).toHaveCount(0);
		await rem.getByRole("button", { name: "Listo" }).click();
		await expect(rem).toContainText("Hecho · Deshacer");
		await rem.getByRole("button", { name: "Deshacer" }).click();
		await expect(rem.getByRole("button", { name: "Listo" })).toBeVisible();
		// «Posponer»: each option with its hour; picked, the reminder is open again.
		await rem.getByRole("button", { name: "Posponer ▾" }).click();
		const menu = page.getByRole("menu");
		await expect(menu.getByRole("menuitem", { name: "Mañana, dom 09:00" })).toBeVisible();
		await expect(menu.getByRole("menuitem", { name: "El lunes, 02-11, 09:00" })).toBeVisible();
		await menu.getByRole("menuitem", { name: "Mañana, dom 09:00" }).click();
		await expect(rem).toContainText("Pospuesto al dom 01-11, 09:00");
		expect(backend.noticeWrites.map((w) => [w.path, w.body])).toEqual([
			["/acp/manager/reminders/502/done", { done: true }],
			["/acp/manager/reminders/502/done", { done: false }],
			["/acp/manager/reminders/502/snooze", { at: "2026-11-01T09:00" }],
		]);
		// «Deshacer» on the line cancels the one still to come.
		await line
			.nth(1)
			.getByRole("button", { name: "Deshacer el recordatorio «Decidir lo del proveedor»" })
			.click();
		await expect(line.nth(1)).toContainText(
			"Cancelado · Recordatorio · «Decidir lo del proveedor»",
		);
		expect(app.errors).toEqual([]);
	});

	test("«Resúmenes»: the quiet line, the report's foot, «No corrió» and «Correrlo ahora»", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.digests}`);
		await expect(page.locator(".mgr-quiet-line").first()).toHaveText(
			"08:00 · Resumen · sin novedades desde mié 28-10, 08:00.",
		);
		const report = page.locator(".acp-result", {
			has: page.locator(".acp-kind-word", { hasText: "Resumen" }),
		});
		await expect(report).toContainText("Te espera 1 decisión");
		await expect(report.locator(".mgr-foot")).toHaveText(
			"Te escribo por tu resumen de las 08:00 · Cambiar ›",
		);
		// The request the Manager got is not shown once its report is in.
		await expect(page.getByText("[Resumen programado]")).toHaveCount(0);
		const held = page.locator(".mgr-held");
		await expect(held.getByRole("status")).toContainText(
			"No corrió — El resumen de las 08:00 no corrió: la sesión de Ada estaba detenida.",
		);
		await held.getByRole("button", { name: "Correrlo ahora" }).click();
		await expect(held.getByRole("button", { name: /^Pedido/ })).toBeDisabled();
		const run = backend.noticeWrites.find((w) => w.path === "/acp/manager/digest/run");
		expect(run?.body).toMatchObject({ messageId: expect.any(Number) });
		await report.getByRole("link", { name: "Cambiar ›" }).click();
		await expect(page).toHaveURL(/#\/manager\/notices$/);
		expect(app.errors).toEqual([]);
	});
});
