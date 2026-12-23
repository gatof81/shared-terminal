import { expect, test } from "./fixtures.js";
import { PROJECT_IDS, PROJECT_SESSION_IDS, SESSION_IDS } from "./mockBackend.js";
import { expectMinPx } from "./px.js";

/**
 * The sidebar tree (UX iter3 §1, ui-nav): "+ New session" first, then three
 * foldable sections with the same heading — Proyectos (one row per project,
 * a link to its page; its agents are not listed), the agents without a
 * project, and the sessions worked from their Terminal — whose ⋯ holds
 * "Show terminated" and Refresh.
 */
test.describe("sidebar tree", () => {
	test.beforeEach(({ backend }) => backend.enableAcp());

	const group = (key: string) => `.sgroup[data-group="${key}"]`;

	test("order: the primary action, Proyectos, agents without a project, Sesiones; a project is one row", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSidebar();
		await expect(app.sessionRow("scratch")).toBeVisible();
		const top = async (sel: string) => (await page.locator(sel).first().boundingBox())!.y;
		const sections = [
			await top(group("~projects")),
			await top(group("~agents")),
			await top(group("~sessions")),
		];
		// The phone's home (revisión 2 §6): «+ Sesión nueva» in the foot, with
		// «Cuenta» on its row; a wide sidebar (and the drawer) has it first.
		const order = app.mobile
			? [...sections, await top("#new-session-btn")]
			: [await top("#new-session-btn"), ...sections];
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		if (app.mobile) {
			const btn = (await page.locator("#new-session-btn").boundingBox())!;
			const acct = (await page.locator("#sidebar-account-btn").boundingBox())!;
			const vh = page.viewportSize()!.height;
			expect(btn.y + btn.height).toBeGreaterThan(vh - 70);
			expectMinPx(btn.height, 44);
			expect(Math.abs(btn.y - acct.y)).toBeLessThan(2);
			expect(btn.x).toBeLessThan(acct.x);
		}
		// The same heading for the three: a chevron, the name, a count.
		for (const [key, name] of [
			["~projects", "Proyectos"],
			["~agents", "Agentes sin proyecto"],
			["~sessions", "Sesiones"],
		] as const) {
			const head = page.locator(`${group(key)} .sgroup-head`);
			await expect(head.locator(".sgroup-toggle")).toHaveAccessibleName(`Plegar ${name}`);
			await expect(head.locator(".sgroup-name")).toHaveText(name);
		}
		// The old bar and the old Projects section are gone with the tree.
		await expect(page.locator("#sidebar-header")).toBeHidden();
		await expect(page.locator("#project-section")).toHaveCount(0);
		// A project: one link row, no chevron, none of its agents under it.
		const row = page.locator(`${group("~projects")} a.project-row`);
		await expect(row).toHaveCount(1);
		await expect(row).toHaveAttribute("href", `#/projects/${PROJECT_IDS.web}`);
		await expect(row.locator(".sgroup-toggle")).toHaveCount(0);
		const agentRow = (name: string) => `.session-select[data-session-name="${name}"]`;
		await expect(page.locator(agentRow("web-architect"))).toHaveCount(0);
		await expect(page.locator(agentRow("web-developer"))).toHaveCount(0);
		await expect(page.locator(group("~agents")).locator(agentRow("scratch"))).toHaveCount(1);
		const sessions = page.locator(group("~sessions"));
		await expect(sessions.locator(".session-name", { hasText: /^my-project$/ })).toHaveCount(1);
		await expect(sessions.locator(".session-agent-item")).toHaveCount(0);
		// Folding is remembered under the section's key only.
		await page.locator(`${group("~sessions")} .sgroup-toggle`).click();
		await expect(sessions.locator(".sgroup-rows")).toBeHidden();
		await expect(page.locator(`${group("~sessions")} .sgroup-toggle`)).toBeFocused();
		expect(
			await page.evaluate(() => JSON.parse(localStorage.getItem("st.sidebarCollapsed") ?? "[]")),
		).toEqual(["~sessions"]);
	});

	test("no agent without a project: that section is not there; Proyectos always is", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpAgents = [];
		backend.projects = [];
		await app.login("alice");
		await app.openSidebar();
		await expect(app.sessionRow("my-project")).toBeVisible();
		await expect(page.locator(group("~agents"))).toHaveCount(0);
		await expect(page.locator(`${group("~projects")} .sgroup-empty`)).toHaveText(
			/^Sin proyectos\./,
		);
	});

	test("a project's row: the dot, the name in bold for news, the pill only for what waits, said in its name in a fixed order; it opens the page", async ({
		app,
		backend,
		page,
	}) => {
		// @dev works (enableConversations); a result of @arq is new; a question of the project waits.
		backend.enableConversations();
		const asked = backend.addAcpMessage({
			to_id: "arq",
			body: "@arq ¿seguimos?",
			state: "running",
			project_id: PROJECT_IDS.web,
		});
		backend.acpQuestions.push({ id: 9, agent: "arq", message_id: asked.id, state: "open" });
		await app.login("alice");
		await app.openSidebar();
		const row = page.locator(`${group("~projects")} a.project-row`);
		await expect(row.locator(".psig-dot")).toHaveClass(/\bon\b/);
		await expect(row.locator(".psig-pill")).toHaveText("1");
		await expect(row.locator(".psig-pill")).toHaveClass(/psig-waits/);
		// News: the name in bold, never a number.
		await expect(row).toHaveClass(/\bpsig-news\b/);
		await expect(row.locator(".project-row-name")).toHaveCSS("font-weight", "700");
		await expect(row).toHaveAccessibleName(
			"Plataforma web — 1 te espera, novedades sin ver, 1 agente trabajando",
		);
		// Folded, Proyectos shows the same warn pill in place of its count.
		await page.locator(`${group("~projects")} .sgroup-toggle`).click();
		const flag = page.locator(`${group("~projects")} .sgroup-asks`);
		await expect(flag).toHaveClass(/psig-pill psig-waits/);
		await expect(flag).toHaveText(/^1 — /);
		await page.locator(`${group("~projects")} .sgroup-toggle`).click();
		await expect(flag).toHaveCount(0);
		// The question answered and @dev idle: no pill, no dot; the news stays.
		backend.acpQuestions.length = 0;
		const dev = backend.acpAgents.find((a) => a.name === "dev")!;
		dev.running = [];
		dev.runningIn = [];
		dev.pending = 0;
		dev.queue = [];
		backend.pushAcp({ type: "agents" });
		backend.pushAcp({ type: "question", question: { id: 9, agent: "arq", state: "answered" } });
		await expect(row.locator(".psig-pill")).toBeHidden();
		await expect(row.locator(".psig-dot")).not.toHaveClass(/\bon\b/);
		await expect(row).toHaveAccessibleName("Plataforma web — novedades sin ver");
		await row.click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${PROJECT_IDS.web}`));
		await expect(page.locator("#project-view")).toBeVisible();
	});

	test("the Sessions ⋯ shows terminated sessions and refreshes the list", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openSidebar();
		await expect(app.sessionRow("my-project")).toBeVisible();
		await expect(app.sessionRow("old-poc")).toHaveCount(0);
		const more = page.locator(".sgroup-sessions .ssection-menu");
		await expect(more).toHaveAccessibleName("Opciones de Sesiones");
		await more.click();
		await page.getByRole("menuitem", { name: /^Mostrar terminadas/ }).click();
		await expect(app.sessionRow("old-poc")).toBeVisible();
		await expect(page.locator("#show-terminated-toggle")).toBeChecked();
		// The same ⋯ says the other way round now.
		await app.openSidebar();
		await more.click();
		await expect(page.getByRole("menuitem", { name: /^Ocultar terminadas/ })).toBeVisible();
		const reads = backend.requests.filter((r) => r.path.startsWith("/sessions")).length;
		await page.getByRole("menuitem", { name: /^Actualizar/ }).click();
		await expect
			.poll(() => backend.requests.filter((r) => r.path.startsWith("/sessions")).length)
			.toBeGreaterThan(reads);
	});

	test("the selected row: accent background, a 3-px bar, aria-current; rows are 32 px with a mouse", async ({
		app,
	}, info) => {
		await app.login("alice", `#/sessions/${PROJECT_SESSION_IDS.scratch}`);
		await app.openSidebar();
		const row = app.sessionRow("scratch");
		await expect(row).toHaveClass(/\bactive\b/);
		await expect(row.locator(".session-select")).toHaveAttribute("aria-current", "true");
		const bar = await row.evaluate((e) => {
			const b = getComputedStyle(e, "::before");
			return { width: b.width, bg: getComputedStyle(e).backgroundColor };
		});
		expect(bar.width).toBe("3px");
		expect(bar.bg).not.toBe("rgba(0, 0, 0, 0)");
		if (!info.project.use.hasTouch)
			expect(Math.round((await app.sessionRow("my-project").boundingBox())!.height)).toBe(32);
	});
});

test.describe("sidebar tree on a phone", () => {
	test.beforeEach(({ backend }) => backend.enableAcp());

	test("48-px rows; 44 px of backdrop to close it; the last row clear of the footer; focus in and back to ☰", async ({
		app,
		page,
	}, info) => {
		test.skip(!info.project.use.isMobile, "the phone's drawer");
		// Over a session: with no address the list is the screen, not a drawer.
		await app.login("alice", `#/sessions/${SESSION_IDS.running}`);
		await app.openSidebar();
		await expect(app.sessionRow("web-designer")).toBeVisible();
		for (const name of ["scratch", "my-project"])
			expect(Math.round((await app.sessionRow(name).boundingBox())!.height)).toBe(48);
		expect(
			Math.round((await page.locator("a.project-row[data-project-id]").boundingBox())!.height),
		).toBe(48);
		// No hover on a touch screen: every row's ⋯ shows, not only the selected one's.
		for (const name of ["scratch", "my-project"])
			expect(
				await app
					.sessionRow(name)
					.locator(".session-menu-btn")
					.evaluate((e) => getComputedStyle(e).opacity),
			).toBe("1");
		const vw = page.viewportSize()!.width;
		const drawer = (await page.locator("#sidebar").boundingBox())!;
		expectMinPx(vw - (drawer.x + drawer.width), 44);
		// Scrolled to its end, the last row sits above the footer (when there is one).
		const clear = await page.evaluate(() => {
			const list = document.getElementById("session-list")!;
			list.scrollTop = list.scrollHeight;
			const last = [...list.querySelectorAll(".session-item")].at(-1)!.getBoundingClientRect();
			const foot = document.getElementById("sidebar-footer")!.getBoundingClientRect();
			return foot.height === 0 || last.bottom <= foot.top;
		});
		expect(clear).toBe(true);
		// Focus: inside on open; the backdrop closes it and gives it back to ☰.
		await expect(page.locator("#sidebar")).toContainText("Sesión nueva");
		expect(
			await page.evaluate(() =>
				document.getElementById("sidebar")!.contains(document.activeElement),
			),
		).toBe(true);
		await page.mouse.click(vw - 20, Math.round(drawer.height / 2));
		await expect(page.locator("main")).not.toHaveClass(/sidebar-open/);
		await expect(page.locator("#sidebar-toggle")).toBeFocused();
	});
});

// Revisión 2 §4: until the project list is read, an agent of a project is
// not shown as one without a project (it would jump away when the list lands).
test.describe("sidebar tree while the project list is not known", () => {
	test.beforeEach(({ backend }) => backend.enableAcp());
	const group = (key: string) => `.sgroup[data-group="${key}"]`;
	const agentRow = (name: string) => `.session-select[data-session-name="${name}"]`;

	test("projects still loading: placeholder rows, no agent shown out of its project", async ({
		app,
		backend,
		page,
	}) => {
		backend.delays.projects = 2500;
		await app.login("alice");
		await app.openSidebar();
		const projects = page.locator(group("~projects"));
		await expect(app.sessionRow("scratch")).toBeVisible();
		await expect(projects.locator(".sgroup-skeleton")).toHaveCount(2);
		await expect(projects.locator(".sgroup-rows")).toHaveAttribute("aria-busy", "true");
		// The agent without a project is where it is; the project's are not anywhere yet.
		await expect(page.locator(group("~agents")).locator(agentRow("scratch"))).toHaveCount(1);
		await expect(page.locator(agentRow("web-architect"))).toHaveCount(0);
		await expect(page.locator(agentRow("web-developer"))).toHaveCount(0);
		// The list lands: the project's row, and still none of its agents outside it.
		await expect(projects.locator("a.project-row")).toHaveCount(1, { timeout: 6000 });
		await expect(projects.locator(".sgroup-skeleton")).toHaveCount(0);
		// No row count on a heading: numbers are only for what waits (STA-11).
		await expect(projects.locator(".sgroup-head")).not.toContainText(/\d/);
		await expect(page.locator(agentRow("web-architect"))).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("projects fail to load: it says so, and invents no agent without a project", async ({
		app,
		backend,
		page,
	}) => {
		backend.override = async (method, path, route) => {
			if (method !== "GET" || path !== "/projects") return false;
			await route.fulfill({
				status: 503,
				contentType: "application/json",
				body: '{"error":"down"}',
			});
			return true;
		};
		await app.login("alice");
		await app.openSidebar();
		const projects = page.locator(group("~projects"));
		await expect(projects.locator(".sgroup-empty")).toHaveText(
			"No se pudieron cargar los proyectos; reintentando.",
		);
		await expect(projects.locator(".sgroup-skeleton")).toHaveCount(0);
		await expect(page.locator(group("~agents")).locator(agentRow("scratch"))).toHaveCount(1);
		await expect(page.locator(agentRow("web-architect"))).toHaveCount(0);
		await expect(page.locator(agentRow("web-developer"))).toHaveCount(0);
	});
});
