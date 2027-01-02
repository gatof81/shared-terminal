// The Manager's pages (Etapa 8B, PR 9: task #1087; 8B.1-b §2: Perfil ·
// Memoria · Avisos · Acceso · Técnico) against the mock's Manager
// (`enableManager()`): its strip and routes, the projects it may read (saved
// per box, «Deshacer») and what it can and cannot do, its model and session,
// its memory with «Corregir…» and «¿sigue valiendo?», the two resets with
// their confirmations, and the account's start screen. Case ids:
// docs/design/etapa-8/plan-pruebas-8b.md (F5, F6, F6c, I-17, RV10, M4, M6, M7).

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { MANAGER_IDS, PROJECT_IDS } from "./mockBackend.js";

const B = "6b1f2c3d-0000-4000-8000-0000000000b2";
const PAGE = ".mp-page";

const WORDS = {
	profile: "Perfil",
	memory: "Memoria",
	notices: "Avisos",
	access: "Acceso",
	technical: "Técnico",
} as const;

/** Its pages, from the strip of its list (a phone: its screen; wide: beside). */
async function openPage(page: Page, to: keyof typeof WORDS): Promise<void> {
	await page.locator(".rail-pages a.rail-page", { hasText: WORDS[to] }).click();
	await expect(page).toHaveURL(new RegExp(`#/manager/${to}$`));
}

test.describe("Manager · its pages (8B.1-b §2)", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
		// A second project of alice's, not authorised; an archived one the read still names.
		backend.projects.push({
			projectId: B,
			ownerUserId: "u-alice",
			name: "Proyecto B",
			createdAt: "2026-10-31T09:00:00.000Z",
		});
		backend.managerProjects = [PROJECT_IDS.web, MANAGER_IDS.archived];
	});

	test("I-17 · its strip is its five pages, in order; each opens by its route, titled by its word", async ({
		app,
		page,
	}) => {
		await app.login("alice", "#/manager");
		const strip = page.locator(".rail-pages");
		await expect(strip).toHaveAttribute("aria-label", "Páginas de Manager");
		await expect(strip.locator("a.rail-page:visible")).toHaveText(Object.values(WORDS));
		// No icons: three over two only fit with the label alone (ux-8b1b-detalle §1.1).
		await expect(strip.locator(".rail-page-icon")).toHaveCount(0);
		for (const to of Object.keys(WORDS) as Array<keyof typeof WORDS>) {
			if (app.mobile && to !== "profile") await page.locator(".mp-page-head .ps-back").click();
			await openPage(page, to);
			await expect(strip.locator('[aria-current="page"]')).toHaveText(WORDS[to]);
			// One form at every width: the word, the name under it (§1.3).
			const head = page.locator(".mp-page-head");
			if (to !== "notices") await expect(head.locator(".pv-title")).toHaveText(WORDS[to]);
			await expect(head.locator(".ps-topic-sub")).toBeVisible();
			await expect(page).toHaveTitle(
				to === "notices" ? /Manager/ : new RegExp(`^${WORDS[to]} · Manager`),
			);
		}
		expect(app.errors).toEqual([]);
	});

	test("Ajustes is gone: its old address opens none of its pages", async ({ app, page }) => {
		await app.login("alice", "#/manager/settings");
		// An unknown address: what any other one does (no redirect, spec §2).
		await expect(page).not.toHaveURL(/#\/manager\/settings$/);
		await expect(page.locator(PAGE)).toHaveCount(0);
	});

	test("Perfil: its profile, and nothing of Acceso or Técnico", async ({ app, page }) => {
		await app.login("alice", "#/manager/profile");
		await expect(page.locator(`${PAGE} .mp-profile`)).toBeVisible();
		await expect(page.getByRole("textbox", { name: "Nombre" })).toHaveValue("Manager");
		await expect(page.locator(`${PAGE} .mp-project`)).toHaveCount(0);
		await expect(page.locator(`${PAGE} .acp-chat-model`)).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("Acceso: a box per live project, no archived row; what it can and cannot do, fixed", async ({
		app,
		page,
	}) => {
		await app.login("alice", "#/manager/access");
		const boxes = page.locator(`${PAGE} .mp-project`);
		await expect(boxes).toHaveText(["Plataforma web", "Proyecto B"]);
		await expect(boxes.locator("input")).toHaveCount(2);
		await expect(page.getByRole("checkbox", { name: "Plataforma web" })).toBeChecked();
		await expect(page.getByRole("checkbox", { name: "Proyecto B" })).not.toBeChecked();
		// Never the space, nor its own name as a project.
		await expect(page.locator(PAGE)).not.toContainText("Espacio personal");
		// An archived project is not shown, even if the read still names it (@architect, #10419).
		await expect(page.locator(PAGE)).not.toContainText("Proyecto viejo");
		await expect(page.locator(PAGE)).not.toContainText("Archivado");
		// The two lists, under their headings (ux-8b1b-detalle §5.2).
		const can = page.getByRole("region", { name: "Qué puede hacer" });
		await expect(can.getByRole("listitem")).toHaveText([
			"Leer los proyectos que marcaste arriba: sus tareas, temas, conocimiento e historial.",
			"Anotar en su propio espacio lo que te sirve recordar.",
			"Recordar lo que le decís sobre cómo preferís las cosas.",
			"Encargarle consultas y pedidos de propuesta a un proyecto que habilitaste, solo cuando vos se lo pedís: ves el texto exacto que manda.",
			"Pedirle que haga algo, solo en un proyecto con «También encarga ejecución» y después de que lo autorices.",
			"Avisarte por su cuenta, solo si lo encendiste en Avisos ›",
		]);
		const cannot = page.getByRole("region", { name: "Qué no puede hacer" });
		await expect(cannot.getByRole("listitem")).toHaveText([
			"Escribir en un proyecto, salvo el encargo que le pediste.",
			"Encargar algo por su cuenta, ni darle a un agente una tarea, un trabajo o un archivo.",
			"Mandar un pedido de ejecución sin tu autorización.",
			"Leer secretos.",
			"Leer un proyecto que no marcaste.",
			"Cambiar sus propios permisos, su nombre o su personalidad.",
		]);
		await expect(page.locator(`${PAGE} .mp-access-foot`)).toHaveText(
			"Lo impone Shared Terminal en el servidor, no su personalidad: ni sus instrucciones ni lo que recuerda lo cambian.",
		);
		// Nothing of Técnico here.
		await expect(page.locator(`${PAGE} .acp-chat-model`)).toHaveCount(0);
		await can.getByRole("link", { name: "Avisos ›" }).click();
		await expect(page).toHaveURL(/#\/manager\/notices$/);
		expect(app.errors).toEqual([]);
	});

	test("Técnico: model and effort, its session, its internal name and the start screen", async ({
		app,
		page,
	}) => {
		await app.login("alice", "#/manager/technical");
		// Modelo y Esfuerzo (the rows of an agent's settings), its session, the start screen.
		await expect(page.locator(`${PAGE} .acp-chat-model select`)).toHaveValue("claude-sonnet-5-5");
		await expect(page.locator(`${PAGE} .acp-chat-effort select`)).toBeVisible();
		// It speaks of «el Manager», with one help line for both, no id nor adapter (#1087 review).
		await expect(page.locator(PAGE)).toContainText("Se aplica desde su próximo mensaje.");
		await expect(page.locator(PAGE)).not.toContainText("Se aplica cuando");
		// Its id shows in one place only: «Nombre interno», in «Su sesión» (8B.1-a).
		await expect(page.locator(`${PAGE} .mp-id`)).toHaveText("@manager");
		await expect(page.locator(PAGE).getByText("@manager")).toHaveCount(1);
		await expect(page.locator(PAGE)).not.toContainText("adaptador");
		await expect(page.locator(PAGE)).not.toContainText("el agente");
		await expect(page.locator(PAGE)).toContainText("Cuenta del modelo: conectada");
		await expect(page.locator(PAGE)).toContainText("Sesión: en marcha");
		await expect(page.getByRole("link", { name: "Abrir su sesión ›" })).toHaveAttribute(
			"href",
			`#/sessions/${MANAGER_IDS.session}/terminal`,
		);
		await expect(page.locator(".mp-home-line")).toContainText("Pantalla inicial: Resumen");
		await expect(page.locator(`${PAGE} .mp-profile, ${PAGE} .mp-project`)).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("RV10 · taking a project away saves at once, says what it means, and «Deshacer» puts it back", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/access");
		const web = page.getByRole("checkbox", { name: "Plataforma web" });
		await web.uncheck();
		// No dialog: saved in the act, only live projects sent (never the archived).
		await expect(page.getByRole("dialog").or(page.getByRole("alertdialog"))).toHaveCount(0);
		await expect.poll(() => backend.managerProjectWrites).toEqual([[]]);
		const said = page.locator(".mp-removed[role=status]");
		await expect(said).toContainText(
			"Quitaste Plataforma web. Desde ahora Manager no puede leerlo. No olvida lo que ya leyó: puede seguir en sus conversaciones y en su memoria, y aparecer en una respuesta.",
		);
		await expect(web).not.toBeChecked();
		await said.getByRole("button", { name: "Deshacer" }).click();
		await expect.poll(() => backend.managerProjectWrites).toEqual([[], [PROJECT_IDS.web]]);
		await expect(web).toBeChecked();
		await expect(said).toHaveCount(0);
		// Authorising another one is one tap as well.
		await page.getByRole("checkbox", { name: "Proyecto B" }).check();
		await expect.poll(() => backend.managerProjectWrites.at(-1)).toEqual([PROJECT_IDS.web, B]);
		// «Ir a Memoria ›» from the note.
		await web.uncheck();
		await page.getByRole("link", { name: "Ir a Memoria ›" }).click();
		await expect(page).toHaveURL(/#\/manager\/memory$/);
		expect(app.errors).toEqual([]);
	});

	test("a refused write puts the box back and says so", async ({ app, backend, page }) => {
		await app.login("alice", "#/manager/access");
		await expect(page.getByRole("checkbox", { name: "Proyecto B" })).toBeVisible();
		// Archived elsewhere meanwhile: the server refuses the whole list.
		backend.projects.find((p) => p.projectId === B)!.archivedAt = "2026-10-31T10:00:00.000Z";
		await page.getByRole("checkbox", { name: "Proyecto B" }).click();
		await expect(page.locator(`${PAGE} .acp-set-error[role=alert]`)).toHaveText(
			"Un proyecto de la lista ya no está: se volvió a leer. No se guardó nada.",
		);
		await expect(page.getByRole("checkbox", { name: "Plataforma web" })).toBeChecked();
		expect(backend.managerProjectWrites).toEqual([]);
	});

	test("«Cambiar en Cuenta ›» opens the account menu at «Pantalla inicial»", async ({
		app,
		page,
	}) => {
		await app.login("alice", "#/manager/technical");
		await page.getByRole("button", { name: "Cambiar en Cuenta ›" }).click();
		const menu = page.locator('[role="menu"].action-menu');
		await expect(menu.getByRole("group", { name: "Pantalla inicial" })).toBeVisible();
	});
});

test.describe("Manager · Memoria", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
	});

	test("F6 · M7 · its preferences and what it noted — only the live entries", async ({
		app,
		page,
	}) => {
		await app.login("alice", "#/manager");
		await openPage(page, "memory");
		// Native memory: one line per file by its kind (8B.1-a), the index left out.
		await expect(page.locator(`${PAGE} .mp-subtitle`)).toHaveText(["Quién sos", "Cómo trabajás"]);
		await expect(page.locator(`${PAGE} .mp-memline-text`)).toHaveText([
			"Trabaja de lunes a viernes; los fines de semana no espera respuestas.",
			"Prefiere listas cortas, primero lo trabado.",
		]);
		// What it noted: the archived note is not listed (spec-8b-ajustes §6.3).
		await expect(page.locator(`${PAGE} .mp-note-title`)).toHaveText([
			"El exportador va primero que la importación",
			"Los informes de Plataforma web se revisan los jueves",
		]);
		await expect(page.locator(`${PAGE} .mp-note-row .mp-note-sub`).first()).toContainText(
			"vigente · escrita por Manager · verificada por vos",
		);
		await expect(page.locator(PAGE)).not.toContainText("Una idea que ya no vale");
		expect(app.errors).toEqual([]);
	});

	test("F6 · «Corregir…» opens the draft with the request written, not sent", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/memory");
		const sent = backend.acpMessages.length;
		const topics = backend.acpConversations.length;
		await page
			.getByRole("button", { name: "Corregir «Prefiere listas cortas, primero lo trabado.»" })
			.click();
		// No title asked, nothing created (8B.1-b §3): the draft, its field written.
		await expect(page).toHaveURL(/#\/manager\/new$/);
		expect(backend.acpConversations.length).toBe(topics);
		await expect(page.locator(".ps-topic textarea")).toHaveValue(
			"Corregí en tu memoria: «Prefiere listas cortas, primero lo trabado.» → ",
		);
		expect(backend.acpMessages.length).toBe(sent);
	});

	test("M6 · «Reiniciar contexto»: a simple confirmation with what stays", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/memory");
		await page.getByRole("button", { name: "Reiniciar contexto…" }).click();
		const dialog = page.getByRole("dialog", { name: "Reiniciar contexto" });
		await expect(dialog).toContainText(
			"Manager empieza cada conversación sin recordar lo conversado.",
		);
		await expect(dialog).toContainText(
			"Se conserva: tus conversaciones, su memoria y lo que anotó.",
		);
		await dialog.getByRole("button", { name: "Reiniciar contexto" }).click();
		await expect(dialog).toHaveCount(0);
		expect(backend.managerResets).toEqual(["context"]);
		await expect(page.locator(".mp-reset-said")).toHaveText(
			"Listo: cada conversación empieza de nuevo desde su próximo mensaje.",
		);
		// Nothing of its memory went.
		await expect(page.locator(`${PAGE} .mp-memline`)).toHaveCount(2);
	});

	test("M6 · M7 · «Reiniciar memoria completa» asks for «reiniciar», then both blocks are empty", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/memory");
		await page.getByRole("button", { name: "Reiniciar memoria completa…" }).click();
		const dialog = page.getByRole("alertdialog", { name: "Reiniciar memoria completa" });
		// What goes, with the number on screen, and what stays (ux-8b1a-detalle §3.4).
		await expect(dialog).toContainText(
			"Se borra su memoria: los 2 recuerdos y su índice, y las transcripciones y registros de su sesión. Lo que anotó se archiva, con tus ideas y decisiones.",
		);
		await expect(dialog).toContainText(
			"Quedan tus conversaciones y lo escrito en ellas, lo archivado, los proyectos que puede leer, su perfil y las copias de seguridad. Lo que se borra acá puede seguir en esas conversaciones y copias, y en lo que ya recibió el proveedor del modelo.",
		);
		const go = dialog.getByRole("button", { name: "Reiniciar memoria" });
		await expect(go).toBeDisabled();
		await dialog.getByRole("textbox").fill("reinicia");
		await expect(go).toBeDisabled();
		await dialog.getByRole("textbox").fill("reiniciar");
		await go.click();
		await expect(dialog).toHaveCount(0);
		expect(backend.managerResets).toEqual(["memory"]);
		await expect(page.locator(".mp-reset-said")).toHaveText(
			"Listo: se borraron 3 archivos de su memoria y 5 de las transcripciones y registros de su sesión, y se archivaron 2 entradas de lo que anotó.",
		);
		await expect(page.locator(PAGE)).toContainText("Todavía no guardó nada en su memoria.");
		await expect(page.locator(PAGE)).toContainText("Todavía no anotó nada.");
	});

	test("M4 · a refused reset is said in the dialog, which stays; nothing was sent twice", async ({
		app,
		backend,
		page,
	}) => {
		backend.managerResetFailure = "busy";
		await app.login("alice", "#/manager/memory");
		await page.getByRole("button", { name: "Reiniciar contexto…" }).click();
		const dialog = page.getByRole("dialog", { name: "Reiniciar contexto" });
		const go = dialog.getByRole("button", { name: "Reiniciar contexto" });
		await go.dblclick();
		await expect(dialog.locator(".modal-field-error")).toHaveText(
			"Manager está respondiendo. Probá de nuevo cuando termine: no se cambió nada.",
		);
		await expect(dialog).toBeVisible();
		const posts = backend.requests.filter(
			(r) => r.method === "POST" && r.path === "/acp/manager/reset",
		);
		expect(posts.length).toBe(1);
		expect(backend.managerResets).toEqual([]);
		// The session stopped: the memory reset says what to do.
		backend.managerResetFailure = "session-stopped";
		await dialog.getByRole("button", { name: "Cancelar" }).click();
		await page.getByRole("button", { name: "Reiniciar memoria completa…" }).click();
		const all = page.getByRole("alertdialog", { name: "Reiniciar memoria completa" });
		await all.getByRole("textbox").fill("reiniciar");
		await all.getByRole("button", { name: "Reiniciar memoria" }).click();
		await expect(all.locator(".modal-field-error")).toHaveText(
			"Su sesión está detenida: ponela en marcha en Técnico y probá de nuevo. No se borró nada.",
		);
	});

	test("F6c · without native memory: no block of preferences, and the reset does not promise to delete files", async ({
		app,
		backend,
		page,
	}) => {
		backend.managerNativeMemory = false;
		await app.login("alice", "#/manager/memory");
		await expect(page.locator(`${PAGE} .mp-note-title`).first()).toBeVisible();
		await expect(page.locator(PAGE)).not.toContainText("Lo que recuerda de vos");
		await page.getByRole("button", { name: "Reiniciar memoria completa…" }).click();
		const dialog = page.getByRole("alertdialog", { name: "Reiniciar memoria completa" });
		await expect(dialog).toContainText("Lo que anotó se archiva, con tus ideas y decisiones.");
		await expect(dialog).not.toContainText("Se borra su memoria");
	});
});

test.describe("Manager · Pantalla inicial", () => {
	test("F5 · «Resumen» by default; «Manager» is saved for the account and opens it next time", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager();
		await app.login("alice");
		await app.openUserMenu();
		const group = page.getByRole("group", { name: "Pantalla inicial" });
		await expect(group.getByRole("menuitemradio", { name: "Resumen" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		await expect(group).toContainText("Se guarda en tu cuenta.");
		await group.getByRole("menuitemradio", { name: "Manager" }).click();
		await expect.poll(() => backend.homeScreenWrites).toEqual(["manager"]);
		await expect(group.getByRole("menuitemradio", { name: "Manager" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		// Another load of the bare address (another device reads the same account).
		await page.goto("/");
		await expect(page).toHaveURL(/#\/manager(\/c\/[^/]+)?$/);
		if (app.mobile) await expect(page.locator(".rail-convs a.rail-conv")).toHaveCount(2);
		else await expect(page.locator(".ps-topic-title")).toBeVisible();
		// An address asked for wins over it.
		await page.goto("/#/overview");
		await expect(page).toHaveURL(/#\/overview$/);
		expect(app.errors).toEqual([]);
	});

	test("F5 · without a Manager the option is not offered and the bare address opens what it did", async ({
		app,
		backend,
		page,
	}) => {
		backend.homeScreens.set("u-alice", "manager");
		await app.login("alice");
		await app.openUserMenu();
		await expect(page.getByRole("group", { name: "Tamaño del texto" })).toBeVisible();
		await expect(page.getByRole("group", { name: "Pantalla inicial" })).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(page).not.toHaveURL(/#\/manager/);
	});
});

test.describe("Manager · a phone's touch targets", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
	});

	// MOB-4: 44 px for a finger; @designer measured these at 16–19 px (#1240).
	test("MOB-4 · its links and actions are 44 px tall", async ({ app, page }) => {
		test.skip(!app.mobile, "a phone");
		const tall = async (name: string, role: "button" | "link" = "button") => {
			const target = page.getByRole(role, { name, exact: true });
			// boundingBox() does not wait: right after a goto the page may not be drawn yet.
			await expect(target).toBeVisible();
			const box = await target.boundingBox();
			expect(box?.height ?? 0, name).toBeGreaterThanOrEqual(44);
		};
		await app.login("alice", "#/manager/access");
		await page.getByRole("checkbox", { name: "Plataforma web" }).uncheck();
		await tall("Deshacer");
		await tall("Ir a Memoria ›", "link");
		await page.goto("/#/manager/technical");
		await tall("Abrir su sesión ›", "link");
		await tall("Cambiar en Cuenta ›");
		await page.goto("/#/manager/memory");
		await tall("Corregir «Prefiere listas cortas, primero lo trabado.»");
		await tall("Borrar «Prefiere listas cortas, primero lo trabado.»");
		await tall("Editar «El exportador va primero que la importación»");
		expect(app.errors).toEqual([]);
	});
});
