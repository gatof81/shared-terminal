import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, FIXED_NOW, test } from "./fixtures.js";
import {
	CONV_IDS,
	MANAGER_IDS,
	type MockBackend,
	PROJECT_IDS,
	solidPng,
	USERS,
} from "./mockBackend.js";
import { topicStates } from "./scenes.js";

/**
 * Screenshot baselines of the main screens, per project (desktop / mobile).
 * The terminal canvas is masked: its glyphs come from xterm's own renderer
 * (WebGL or DOM, GPU-dependent), and the mock's prompt text is asserted in
 * the functional specs anyway. Toasts are hidden (timing-dependent).
 * Regenerate with `npm run test:e2e:update` after an intended visual change
 * (it runs `--update-snapshots=all`: the default "changed" mode keeps any
 * baseline that still passes the comparison, stale toast included).
 */
/**
 * The task detail's entrance (motion.css: in from 16 px to the right) is over.
 * A click on a control of the detail while it still moves fails Playwright's
 * stability check, and each retry first scrolls the control with a forced
 * alignment — end, center, start in turn (playwright-core server/dom.js,
 * `_retryPointerAction`) — which stays as the detail's scroll: «center» was the
 * budget dialog's 14 px, «start» the reassign's (task #241). How many retries
 * there were was the timing.
 */
async function detailSettled(page: Page): Promise<void> {
	await page
		.locator(".tb-detail")
		.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
}

async function shot(page: Page, name: string): Promise<void> {
	// The overlays sit absolutely over the terminal's box, so masking the
	// terminal would paint over Files / Git too: mask it only when it
	// is the view on screen.
	const terminalShown = !(await page
		.locator("#files-view, #git-view")
		.filter({ visible: true })
		.count());
	const mask = terminalShown ? [page.locator("#terminal-container")] : [];
	await expect(page).toHaveScreenshot(`${name}.png`, {
		mask,
		fullPage: false,
		// Toasts are timing-dependent (the GPU-fallback notice, a copy chip):
		// hidden rather than masked, so no block covers what sits under them.
		stylePath: fileURLToPath(new URL("./screenshot.css", import.meta.url)),
	});
}

test.describe("visual", () => {
	test("login", async ({ app, page }) => {
		await page.goto("/");
		await expect(page.locator("#auth-view")).toBeVisible();
		await shot(page, "login");
		void app;
	});

	test("Resumen (admin)", async ({ app, page }) => {
		USERS.alice!.isAdmin = true;
		try {
			await app.login("alice");
			if (app.mobile) await page.locator("#session-list a.overview-row").click();
			await expect(page.locator(".ov-facts")).toBeVisible();
			await expect(page.locator(".ov-waits")).toHaveText("Nada te espera.");
			await expect(page.locator(".ov-group-tasks").first()).not.toBeEmpty();
			await shot(page, "overview");
		} finally {
			USERS.alice!.isAdmin = false;
		}
	});

	// «Objetivos abiertos» (I-16 §5.2), with Normal and «Muy grande» text.
	for (const [label, size] of [
		["Normal", null],
		["Muy grande", "xlarge"],
	] as const)
		test(`Resumen: open goals, ${label}`, async ({ app, backend, page }) => {
			if (size) await page.addInitScript((s) => localStorage.setItem("st:text-size", s), size);
			backend.enableTasks();
			await app.login("alice");
			if (app.mobile) await page.locator("#session-list a.overview-row").click();
			await expect(page.locator("section.ov-goals a.ov-goal")).toHaveCount(2);
			await expect(page.locator(".ov-group-tasks").first()).not.toBeEmpty();
			await shot(page, size ? "overview-goals-xlarge" : "overview-goals");
		});

	test("Métricas, by model open", async ({ app, page }) => {
		await app.login("alice", "#/metrics?period=7d");
		await page.locator(".mx-models-btn").first().click();
		await expect(page.locator(".mx-models")).toBeVisible();
		await shot(page, "metrics");
	});

	test("terminal", async ({ app, page }) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await shot(page, "terminal");
	});

	test("files", async ({ app, page }) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("files");
		await page.locator("#files-tree .files-row", { hasText: "README.md" }).click();
		await expect(page.locator("#files-preview")).toContainText("sample workspace");
		await shot(page, "files");
	});

	test("git", async ({ app, page }) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("git");
		await page.locator("#git-list .git-row", { hasText: "auth.ts" }).click();
		await expect(page.locator("#git-diff")).toContainText("cookie === null");
		await shot(page, "git");
	});

	test("terminal stopped state", async ({ app, page }) => {
		await app.login("alice");
		await app.openSession("docs");
		await app.switchView("terminal");
		await expect(page.locator("#terminal-state")).toContainText("detenida");
		await shot(page, "terminal-stopped");
	});

	test("project rail", async ({ app, backend, page }) => {
		backend.enableConversations();
		// Wide, the rail beside a topic («Optimización de CI», so «Rediseño»
		// keeps its unread: entering bare would open the most recent and read it).
		await app.login(
			"alice",
			`#/projects/${PROJECT_IDS.web}${app.mobile ? "" : `/c/${CONV_IDS.ci}`}`,
		);
		await expect(page.locator(".rail-body .rail-agent")).toHaveCount(2);
		await expect(page.locator(".rail-body .rail-conv.has-unread")).toHaveCount(1);
		await shot(page, "project-rail");
	});

	test("project settings", async ({ app, backend, page }) => {
		backend.projectSecrets.set(PROJECT_IDS.web, [
			{ name: "API_TOKEN", createdAt: "2026-10-30T10:00:00Z", updatedAt: "2026-10-31T10:00:00Z" },
			{ name: "DB_PASSWORD", createdAt: "2026-10-30T10:00:00Z", updatedAt: "2026-10-30T10:00:00Z" },
		]);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/settings`);
		await expect(page.getByRole("region", { name: "Secretos" }).locator(".pset-row")).toHaveCount(
			2,
		);
		await shot(page, "project-settings");
	});

	test("project settings › Automatización observing (5B, its tab #1746)", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTasks();
		backend.enableWorks();
		backend.enableWaits();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/settings/automatizacion`);
		await expect(page.locator(".pset-auto-access-head")).toContainText("6 de 6 disponibles");
		await shot(page, "project-automation");
	});

	test("project settings › Esperas on a phone with «Grande» (#328, its tab #1746)", async ({
		app,
		backend,
		page,
	}) => {
		test.skip((page.viewportSize()?.width ?? 0) > 768, "the phone's stacked row");
		await page.addInitScript(() => localStorage.setItem("st:text-size", "large"));
		backend.enableConversations();
		backend.enableTasks();
		backend.enableWorks();
		backend.enableWaits();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/settings/esperas`);
		await expect(page.locator(".pset-wait")).toHaveCount(5);
		await shot(page, "project-automation-large");
	});

	test("«Ordenar conversaciones…» with a batch's result", async ({ app, backend, page }) => {
		backend.enableConversations();
		await app.login(
			"alice",
			`#/projects/${PROJECT_IDS.web}${app.mobile ? "" : `/c/${CONV_IDS.ci}`}`,
		);
		await page.getByRole("button", { name: "Más acciones de Conversaciones" }).click();
		await page.getByRole("menuitem", { name: "Ordenar conversaciones…" }).click();
		const box = page.locator(".topic-sort-card");
		await box
			.locator(".topic-sort-row", { hasText: "Optimización de CI" })
			.getByRole("checkbox")
			.check();
		await box
			.locator(".topic-sort-row", { hasText: "Mejoras del backend" })
			.getByRole("checkbox")
			.check();
		await box.getByRole("button", { name: "Archivar 2" }).click();
		await expect(box.locator(".topic-sort-result-head")).toHaveText("1 archivada. 1 no se tocó:");
		await shot(page, "topic-sort");
	});

	test("archiving a topic in use: the reasons, each with where to act", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		// In use by what the rail does not read (a work, a task): the server's 409.
		backend.convInUse = ["work-open"];
		backend.addTask({ id: 77, title: "Cachear la suite", conversationId: CONV_IDS.backend });
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await page.locator(".ps-topic-head .pv-menu-btn").click();
		await page.getByRole("menuitem", { name: /^Archivar/ }).click();
		await page.locator(".dialog-card .modal-danger-action").click();
		await expect(page.locator(".dialog-card .dialog-line")).toHaveCount(2);
		await shot(page, "topic-in-use");
	});

	test("«Notificaciones…» of this device, on", async ({ app, backend, page }) => {
		const endpoint = "https://fcm.googleapis.com/fcm/send/device-1";
		backend.pushEnabled = true;
		backend.pushSubs.set(endpoint, { goal: false });
		await page.addInitScript((ep) => {
			const sub = { endpoint: ep, toJSON: () => ({ endpoint: ep }) };
			const reg = { pushManager: { getSubscription: async () => sub } };
			(window as unknown as Record<string, unknown>).Notification = class {
				static permission = "granted";
			};
			Object.defineProperty(navigator, "serviceWorker", {
				configurable: true,
				value: {
					register: async () => reg,
					getRegistration: async () => reg,
					ready: Promise.resolve(reg),
					addEventListener: () => {},
				},
			});
		}, endpoint);
		await app.login("alice");
		await app.openUserMenu();
		await page.getByRole("menuitem", { name: "Notificaciones…" }).click();
		await expect(page.locator(".notif-state-text")).toHaveText("Estado: Activadas");
		await shot(page, "notifications");
	});

	test("topic with unread", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.addAcpMessage({
			from_id: "dev",
			to_id: "arq",
			body: "¿Los tokens nuevos ya están en `tokens.css`?",
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.ui,
		});
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ui}`);
		await expect(page.locator("#project-view .acp-divider")).toBeVisible();
		await expect(page.locator("#ps-topic-title")).toHaveText("Rediseño de UI/UX");
		// What was on screen is marked read: the open topic's count goes (wide,
		// where the rail shows), at a time the read mark's answer decides.
		await expect(page.locator(".rail-conv[aria-current]")).not.toHaveClass(/\bhas-unread\b/);
		await shot(page, "project-topic");
	});

	test("topic: shared files", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		const answer = page.locator("#project-view .acp-chat-thread article", {
			hasText: "Reproduje el error",
		});
		await answer.locator(".md-media").scrollIntoViewIfNeeded();
		await expect(answer.locator(".md-media")).toHaveAttribute("data-state", "ok");
		await expect(answer.locator('.md-tile[data-state="ok"]')).toHaveCount(4);
		// What was on screen is marked read: the shot waits for the rail to say so
		// (wide, where the rail shows), else its bold title depends on that answer's timing.
		if (!app.mobile)
			await expect(page.locator(".rail-conv[aria-current]")).not.toHaveClass(/\bhas-unread\b/);
		await shot(page, "topic-shared");
	});

	test("shared image viewer", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await page.getByRole("button", { name: /^Ver imagen: Pantalla/ }).click();
		await expect(page.locator(".shared-viewer .sv-img")).toBeVisible();
		await shot(page, "shared-viewer");
	});

	test("shared library", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/shared`);
		await expect(page.locator(".sl-row")).toHaveCount(11);
		await expect(page.locator(".sl-thumb:visible")).toHaveCount(6);
		await shot(page, "shared-library");
	});

	// The meter near and at the quota (CMP-19): amber «te espera», then full.
	for (const [pct, used] of [
		[92, 1884],
		[100, 2048],
	] as const)
		test(`shared library, the meter at ${pct} %`, async ({ app, backend, page }) => {
			backend.enableConversations();
			backend.enableShared();
			backend.librarySpace = { quotaBytes: 2048 * 1024 * 1024, usedBytes: used * 1024 * 1024 };
			await app.login("alice", `#/projects/${PROJECT_IDS.web}/shared`);
			await expect(page.locator(".sl-row")).toHaveCount(11);
			await expect(page.locator(".sl-thumb:visible")).toHaveCount(6);
			await expect(page.getByRole("meter", { name: "Espacio usado" })).toBeVisible();
			await shot(page, `shared-library-${pct}`);
		});

	test("composer with attachments", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.uploadRefusals.set("dump.sql", { status: 415, body: { error: "unsupported-type" } });
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("button", { name: "Adjuntar archivos" }).click();
		await (await chooser).setFiles([
			{ name: "login-error.png", mimeType: "image/png", buffer: solidPng(32, 20, [200, 60, 60]) },
			{
				name: "informe-del-login-completo.pdf",
				mimeType: "application/pdf",
				buffer: Buffer.from("%PDF"),
			},
			{ name: "dump.sql", mimeType: "text/plain", buffer: Buffer.from("x") },
		]);
		await expect(page.locator(".acp-att .acp-att-ok")).toHaveCount(2);
		await expect(page.locator(".acp-att.is-error")).toHaveCount(1);
		await page.locator("#project-view .acp-chat-input").blur();
		await shot(page, "composer-attachments");
	});

	test("tools: a work's Git", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableWorks();
		await app.login(
			"alice",
			`#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ci}/tools/dev/ci-cache/git`,
		);
		await expect(page.locator("#git-list")).toContainText("ci.yml");
		await expect(page.locator("#tools-strip")).toContainText("tema «Optimización de CI»");
		await shot(page, "tools-git-work");
	});

	test("tools: a work's diff", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableWorks();
		await app.login(
			"alice",
			`#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ci}/tools/dev/ci-cache/git`,
		);
		await page.locator("#git-list .git-row", { hasText: "ci.yml" }).click();
		await expect(page.locator("#git-diff")).toContainText("actions/cache@v4");
		await shot(page, "tools-git-work-diff");
	});

	test("tools: a work that is gone (a deep link)", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableWorks();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tools/dev/old-try/files`);
		await expect(page.locator(".tools-gone-state")).toContainText("Ver workspace principal");
		await expect(page.locator("#tools-strip")).toContainText("puertos —");
		await shot(page, "tools-work-gone");
	});

	test("tools: Terminal, the whole session", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableWorks();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ci}/tools/dev/~/terminal`);
		await app.expectTerminalReady();
		await expect(page.locator(".tools-term-note")).toBeVisible();
		await shot(page, "tools-terminal");
	});

	test("topic: recipients and their states", async ({ app, backend, page }) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await expect(page.locator("#project-view .acp-post .acp-rs")).toHaveCount(4);
		await expect(page.locator("#project-view .acp-late")).toBeVisible();
		await expect(page.locator("#project-view .acp-to-chips")).toContainText("Todo el equipo · 3");
		await shot(page, "topic-states");
	});

	test("Pendientes", async ({ app, backend, page }) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		// The interruption has its report: only to see, no badge (I-15).
		await expect(page.locator("#inbox-btn")).toHaveAttribute(
			"aria-label",
			"Pendientes: 1 para ver",
		);
		await page.locator("#inbox-btn").click();
		const panel = page.locator(".acp-inbox-card");
		await expect(
			panel.getByRole("tab", { name: /^(Requiere tu decisión|Decidir)/ }),
		).toHaveAttribute("aria-selected", "true");
		await expect(panel.locator(".acp-ib-item")).toHaveCount(1);
		await shot(page, "inbox");
	});

	test("Pendientes: Actividad", async ({ app, backend, page }) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await page.locator("#inbox-btn").click();
		const panel = page.locator(".acp-inbox-card");
		await panel.getByRole("tab", { name: /^Actividad/ }).click();
		await expect(panel.locator(".acp-ib-topicrow")).toHaveCount(1);
		await shot(page, "inbox-activity");
	});

	test("review of an interruption", async ({ app, backend, page }) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await page.getByRole("button", { name: "Revisar interrupción" }).click();
		const review = page.locator(".acp-review-card");
		await expect(review.locator(".acp-review-tech")).toContainText("última actividad");
		await expect(review.locator(".acp-review-report")).toContainText("no hice commits");
		await review.getByText("Reencolar el mensaje original…").click();
		await expect(review.getByRole("button", { name: "Reencolar", exact: true })).toBeDisabled();
		await shot(page, "review");
	});

	test("task board", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks`);
		await expect(page.locator(".tb-card")).toHaveCount(app.mobile ? 10 : 8);
		// «Te esperan», folded at two, over the columns.
		await expect(page.locator(".tb-wait-row")).toHaveCount(2);
		await shot(page, "task-board");
	});

	const withDetails = (backend: MockBackend) => {
		backend.enableConversations();
		backend.enableTasks();
		backend.enableWorks();
		backend.enableTaskDetails();
	};

	const withDeliveries = (backend: MockBackend) => {
		withDetails(backend);
		backend.enableWaits();
		backend.enableDeliveries();
	};

	test("5C: a result delivered in the topic, its checks folded and open", async ({
		app,
		backend,
		page,
	}) => {
		withDeliveries(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		const note = page.locator(".acp-wait-note");
		await expect(note).toBeVisible();
		await note.evaluate((e) => e.scrollIntoView({ block: "start" }));
		await shot(page, "wait-note");
		await note.getByText("Ver los que fallaron (12)").click();
		await expect(note.locator(".acp-wait-check")).toHaveCount(10);
		await note.evaluate((e) => e.scrollIntoView({ block: "start" }));
		await shot(page, "wait-note-open");
	});

	test("5C: Pendientes › «Retenidos»", async ({ app, backend, page }) => {
		withDeliveries(backend);
		// The project cannot be read either: its row too.
		const a = backend.automation.get(PROJECT_IDS.web)!;
		a.read = {
			state: "unreadable",
			reason: "no-token",
			since: "2026-10-31T09:02:00Z",
			lastReadAt: null,
		};
		// Over Ajustes: a still page behind the panel (a topic's scroll is timing).
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/settings/esperas`);
		await expect(page.locator(".pset-wait").first()).toBeVisible();
		await page.locator("#inbox-btn").click();
		const held = page.getByRole("dialog").locator(".acp-ib-item.is-held");
		await expect(held).toHaveCount(4);
		await held.first().evaluate((e) => e.scrollIntoView({ block: "start" }));
		await shot(page, "inbox-held");
	});

	test("5C: Ajustes with the server stopped (admin)", async ({ app, backend, page }) => {
		withDeliveries(backend);
		backend.automationStop = { stopped: true, since: "2026-10-31T09:02:00Z", by: "u-alice" };
		USERS.alice!.isAdmin = true;
		try {
			await app.login("alice", `#/projects/${PROJECT_IDS.web}/settings/automatizacion`);
			await expect(page.getByRole("button", { name: "Reanudar" })).toBeVisible();
			await shot(page, "project-automation-stopped");
		} finally {
			USERS.alice!.isAdmin = false;
		}
	});

	test("a task's detail with «Esperas» (5B)", async ({ app, backend, page }) => {
		withDetails(backend);
		backend.enableWaits();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/21`);
		await page.getByRole("button", { name: "2 esperas anteriores" }).click();
		await expect(page.locator(".tb-ext-row")).toHaveCount(3);
		// The section at the top of the detail's scroller, wherever the panel stood.
		await page
			.getByRole("heading", { name: "Esperas" })
			.evaluate((h) => h.scrollIntoView({ block: "start" }));
		await page.getByRole("button", { name: "Ocultar esperas anteriores" }).blur();
		await shot(page, "task-waits");
	});

	test("a task's detail", async ({ app, backend, page }) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/21`);
		await expect(page.locator(".tb-history li")).toHaveCount(5);
		await expect(page.locator(".tb-links")).toContainText("Herramientas");
		await expect(page.locator(".tb-links")).toContainText("Mejoras del backend");
		await shot(page, "task-detail");
	});

	test("a goal's detail", async ({ app, backend, page }) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/30`);
		// Two open; the done one folded (#1022 §6.4).
		await expect(page.locator(".tb-child")).toHaveCount(2);
		await expect(page.locator(".tb-links")).toContainText("Optimización de CI");
		await shot(page, "task-goal");
	});

	test("topic: a task's chip and the goal", async ({ app, backend, page }) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await expect(page.locator(".acp-task-chip")).toContainText("Callback OAuth");
		await expect(page.locator(".ps-goal-pill")).toContainText("1/5");
		await shot(page, "topic-tasks");
	});

	test("topic: the goal on the header's second line, a phone with «Grande» (#329)", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "the phone's header");
		await page.addInitScript(() => localStorage.setItem("st:text-size", "large"));
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await expect(page.locator(".acp-task-chip")).toContainText("Callback OAuth");
		await expect(page.locator(".ps-goal-pill")).toContainText("1/5");
		await shot(page, "topic-tasks-large");
	});

	test("a card's menu", async ({ app, backend, page }) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks`);
		await expect(page.locator(".tb-wait-row")).toHaveCount(2);
		await page.getByRole("button", { name: /^Acciones de #21/ }).click();
		await expect(page.locator(".action-menu")).toBeVisible();
		await shot(page, "task-menu");
	});

	test("reassign over a run in course", async ({ app, backend, page }) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/21`);
		await expect(page.locator(".tb-history li")).toHaveCount(5);
		await detailSettled(page);
		await page.getByRole("button", { name: "Reasignar" }).click();
		await page.getByRole("radio", { name: /@arq/ }).check();
		await shot(page, "task-reassign");
	});

	test("raise a goal's budget", async ({ app, backend, page }) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/30`);
		// Two open; the done one folded (#1022 §6.4).
		await expect(page.locator(".tb-child")).toHaveCount(2);
		await detailSettled(page);
		await page.locator(".tb-budget-line").getByRole("button", { name: "Ampliar" }).click();
		await page.getByRole("radio", { name: "+150 (×2)" }).check();
		await expect(page.locator(".tb-budget-sum")).toContainText("300");
		await expect(page.locator(".tb-spend-list")).toBeVisible();
		await shot(page, "task-budget");
	});

	test("a change that lost to another (409)", async ({ app, backend, page }) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/22`);
		await expect(page.locator(".tb-history li")).toHaveCount(1);
		backend.beforeTaskWrite.set(22, () => {
			Object.assign(backend.acpTasks.find((x) => x.id === 22)!, { status: "doing", version: 2 });
			backend.addTaskEvent(22, "qa", "status", { status: ["review", "doing"] });
		});
		await page.getByRole("button", { name: "Aprobar · Terminado" }).click();
		const ask = page.getByRole("button", { name: "Marcar Terminado igual" });
		await ask.click();
		await expect(page.locator(".tb-conflict")).toContainText("@qa movió a En progreso");
		await expect(page.locator(".tb-history li")).toHaveCount(2);
		// Its flash is over.
		await expect(page.locator(".tb-card.is-flash")).toHaveCount(0);
		await shot(page, "task-conflict");
	});

	test("the Archive's list", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableArchive();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/archive`);
		await expect(page.locator(".ps-archive-row")).toHaveCount(2);
		await shot(page, "archive-list");
	});

	test("an Archive chat, read-only", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableArchive();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/archive/@arq`);
		await expect(page.locator("#project-view .acp-result")).toHaveCount(1);
		await expect(page.locator(".ps-readonly")).toBeVisible();
		await shot(page, "archive-thread");
	});

	test("new session dialog", async ({ app, page }) => {
		await app.login("alice");
		await app.openSidebar();
		await page.click("#new-session-btn");
		await expect(page.locator("#new-session-modal")).toHaveClass(/open/);
		await shot(page, "new-session");
	});

	test("new session dialog: «Crear mi Manager» checked", async ({ app, page }) => {
		await app.login("alice");
		await app.openSidebar();
		await page.click("#new-session-btn");
		await page.locator("#new-session-manager").check();
		await expect(page.locator("#new-session-acp-model")).toBeVisible();
		await shot(page, "new-session-manager");
	});

	// ── The Manager (Etapa 8B, #1086): only screens that did not exist ──

	test("Manager: a conversation, provenance closed", async ({ app, backend, page }) => {
		backend.enableManager();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.changes}`);
		await expect(page.locator(".mgr-answer .mgr-mark").first()).toBeVisible();
		await expect(page.locator(".rail-conv[aria-current]")).not.toHaveClass(/\bhas-unread\b/);
		await shot(page, "manager-thread");
	});

	test("Manager: its answer's foot open", async ({ app, backend, page }) => {
		backend.enableManager();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.changes}`);
		await page.getByRole("button", { name: /^(Leyó \d+ fuentes?|Sin fuentes) ▾$/ }).click();
		await expect(page.locator(".mgr-prov-block")).toBeVisible();
		await page.locator(".mgr-prov-block").scrollIntoViewIfNeeded();
		await shot(page, "manager-provenance");
	});

	// 8C.1 (#1780, ux-8c1 §8): the turn's activity open with a project
	// open and a team waiting for the person; «Decisión tuya» live under it.
	// One shot per test: a first mismatch would hide the second one's.
	const encargosT = async (
		app: { login: (u: "alice", h?: string) => Promise<void> },
		backend: MockBackend,
	) => {
		backend.enableManager();
		backend.enableJoint({ awaiting: true });
		backend.enableDraftOn();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.encargos}`);
	};
	test("Manager: the turn's activity open", async ({ app, backend, page }) => {
		await encargosT(app, backend);
		await page.locator(".mgr-act-row").click();
		await page.locator("button.mgr-act-head").nth(1).click();
		await expect(page.locator(".mgr-act-detail")).toBeVisible();
		await page.locator(".mgr-act").scrollIntoViewIfNeeded();
		await shot(page, "manager-activity");
	});
	test("Manager: «Decisión tuya»", async ({ app, backend, page }) => {
		await encargosT(app, backend);
		await page.locator(".mgr-act-row").click();
		await page.locator("button.mgr-act-head").nth(1).click();
		await expect(page.locator(".mgr-act-detail")).toBeVisible();
		await page.locator(".mgr-decision-box").scrollIntoViewIfNeeded();
		await shot(page, "manager-decision");
	});

	// 8B.1-a (#1355): the name and colour the person gave it, and «Mi lectura» marked as opinion.
	test("Manager: its name and colour, «Mi lectura» unfolded", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 265 });
		await app.login("alice", `#/manager/c/${MANAGER_IDS.changes}`);
		await page.getByRole("button", { name: /^(Leyó \d+ fuentes?|Sin fuentes) ▾$/ }).click();
		const opinion = page.locator(".mgr-answer li.mgr-line").last();
		await expect(opinion.locator(".mgr-prov")).toHaveText(
			" — opinión de Ada, no un dato registrado",
		);
		await expect(page.locator(".rail-conv[aria-current]")).not.toHaveClass(/\bhas-unread\b/);
		await page.locator(".mgr-prov-block").scrollIntoViewIfNeeded();
		await shot(page, "manager-identity");
	});

	test("Manager: without an account connected", async ({ app, backend, page }) => {
		backend.enableManager();
		const m = backend.acpAgents.find((a) => a.profile === "manager")!;
		m.authRequired = true;
		m.loginMethods = [{ id: "claude-login", name: "Claude", description: "Cuenta de Claude" }];
		const waiting = backend.addAcpMessage({
			to_id: "manager",
			body: "¿Cómo va Plataforma web?",
			project_id: MANAGER_IDS.space,
			conversation_id: MANAGER_IDS.prefs,
		});
		backend.queueWait("manager", waiting.id, { reason: "login-needed" });
		await app.login("alice", `#/manager/c/${MANAGER_IDS.prefs}`);
		await expect(page.locator(".mgr-note-login")).toBeVisible();
		await expect(page.locator(".acp-post .acp-rs").last()).toContainText("esperando login");
		// What was on screen is marked read (wide, where the list shows): its row's
		// bold goes at a time the read mark's answer decides — wait for it.
		await expect(page.locator(".rail-conv[aria-current]")).not.toHaveClass(/\bhas-unread\b/);
		await shot(page, "manager-login");
	});

	test("Manager: first use, no project to read", async ({ app, backend, page }) => {
		backend.enableManager({ projects: [] });
		backend.acpConversations.push({
			id: "c0000000-0000-4000-8000-0000000000a3",
			projectId: MANAGER_IDS.space,
			title: "Primera",
			createdAt: "2026-10-31T10:29:00.000Z",
			archivedAt: null,
			readAt: null,
			recipients: null,
		});
		await app.login("alice", "#/manager/c/c0000000-0000-4000-8000-0000000000a3");
		await expect(page.locator(".mgr-first-projects")).toHaveText(
			"Todavía no puede leer ningún proyecto. Elegí cuáles ›",
		);
		await shot(page, "manager-first");
	});

	test("Manager: its list on a phone", async ({ app, backend, page }) => {
		test.skip(!app.mobile, "wide, the list is beside the thread (manager-thread)");
		backend.enableManager();
		await app.login("alice", "#/manager");
		await expect(page.locator(".rail-convs a.rail-conv")).toHaveCount(2);
		await expect(page.locator("#header-project .rail-manager-word")).toHaveText("disponible");
		await shot(page, "manager-list");
	});

	// ── Its pages (Etapa 8B, #1087; 8B.1-b §2): only new screens ──

	test("Manager: Acceso, a project just taken away", async ({ app, backend, page }) => {
		backend.enableManager();
		backend.projects.push({
			projectId: "6b1f2c3d-0000-4000-8000-0000000000b2",
			ownerUserId: "u-alice",
			name: "Proyecto B",
			createdAt: "2026-10-31T09:00:00.000Z",
		});
		backend.managerProjects = [
			PROJECT_IDS.web,
			"6b1f2c3d-0000-4000-8000-0000000000b2",
			MANAGER_IDS.archived,
		];
		await app.login("alice", "#/manager/access");
		await page.getByRole("checkbox", { name: "Proyecto B" }).uncheck();
		await expect(page.locator(".mp-removed")).toBeVisible();
		await expect(page.locator(".mp-access-foot")).toBeVisible();
		await page.mouse.move(0, 0);
		await shot(page, "manager-access");
	});

	test("Manager: Técnico", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 265 });
		await app.login("alice", "#/manager/technical");
		await expect(page.locator(".mp-page .acp-chat-model select")).toBeVisible();
		await expect(page.locator(".mp-home-line")).toBeVisible();
		await shot(page, "manager-technical");
	});

	// 8B.1-a (#1356): its Perfil, a field just saved; and a memory just deleted.
	test("Manager: Perfil, a style just saved", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 265 });
		await app.login("alice", "#/manager/profile");
		const styles = page.getByRole("radiogroup", { name: "Estilo" });
		await styles.getByRole("radio", { name: /^Cercano/ }).click();
		await page.getByRole("button", { name: "Guardar estilo" }).click();
		await expect(page.locator(".mp-said.is-ok")).toHaveText(
			"Guardado · rige desde su próximo mensaje",
		);
		await page.locator(".pset-scroll").evaluate((e) => e.scrollTo(0, 0));
		await page.mouse.move(0, 0);
		await shot(page, "manager-profile");
	});

	test("Manager: Memoria, a memory just deleted", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 265 });
		await page.clock.install({ time: new Date(FIXED_NOW) });
		await app.login("alice", "#/manager/memory");
		await page
			.locator(".mp-memline", { hasText: "Trabaja de lunes" })
			.getByRole("button", { name: "Borrar" })
			.click();
		await page.clock.fastForward(10_500);
		await expect(page.locator(".mp-memline.is-deleted")).toBeVisible();
		await page.mouse.move(0, 0);
		await shot(page, "manager-memory-deleted");
	});

	test("Manager: Memoria", async ({ app, backend, page }) => {
		backend.enableManager();
		await app.login("alice", "#/manager/memory");
		await expect(page.locator(".mp-page .mp-memline")).toHaveCount(2);
		await expect(page.locator(".mp-page .mp-note-row")).toHaveCount(2);
		await shot(page, "manager-memory");
	});

	test("Manager: «Reiniciar memoria completa»", async ({ app, backend, page }) => {
		backend.enableManager();
		await app.login("alice", "#/manager/memory");
		await page.getByRole("button", { name: "Reiniciar memoria completa…" }).click();
		await expect(page.getByRole("alertdialog")).toBeVisible();
		await page.getByRole("alertdialog").getByRole("textbox").fill("reiniciar");
		await shot(page, "manager-reset-memory");
	});

	// ── The Manager avisa (Etapa 8D, #1411): «Avisos» and its topics ──

	test("Manager: Avisos, on", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", "#/manager/notices");
		await expect(page.locator(".mp-page .mn-row").first()).toContainText("Último:");
		await expect(page.locator(".mp-page")).toContainText("Lo pediste el 31-10 en «Proveedores»");
		await shot(page, "manager-notices");
	});

	test("Manager: Avisos, never turned on", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices({ proactive: false, proactiveAt: null, digestOn: false });
		backend.managerReminders = [];
		await app.login("alice", "#/manager/notices");
		await expect(page.locator(".mp-page .mn-explain")).toBeVisible();
		await shot(page, "manager-notices-first");
	});

	test("Manager: Avisos, the digest's form", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", "#/manager/notices");
		await page.getByRole("button", { name: "Editar el resumen" }).click();
		await page.getByRole("button", { name: "Elegir" }).click();
		await page.getByLabel(/^Hora · hora de/).fill("07:30");
		await expect(page.locator(".mn-form [role=alert]")).toBeVisible();
		await page.mouse.move(0, 0);
		await shot(page, "manager-notices-form");
	});

	test("Manager: a reminder in its topic, «Programado» under the answer", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.suppliers}`);
		await expect(page.locator(".mgr-sysline")).toHaveCount(2);
		await expect(page.getByRole("button", { name: "Listo" })).toBeVisible();
		await shot(page, "manager-reminder");
	});

	test("Manager: «Resúmenes», the quiet line and «No corrió»", async ({ app, backend, page }) => {
		backend.enableManager({ displayName: "Ada", hue: 341 });
		backend.enableNotices();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.digests}`);
		await expect(page.locator(".mgr-held")).toBeVisible();
		await expect(page.locator(".mgr-quiet-line")).toHaveCount(1);
		await shot(page, "manager-digests");
	});

	test("Cuenta › «Pantalla inicial»", async ({ app, backend, page }) => {
		backend.enableManager();
		await app.login("alice");
		await app.openUserMenu();
		await expect(page.getByRole("group", { name: "Pantalla inicial" })).toBeVisible();
		await shot(page, "account-home-screen");
	});
});
