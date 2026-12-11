import { expect, test } from "./fixtures.js";
import { SESSION_IDS } from "./mockBackend.js";

test.describe("navigation", () => {
	test("opening a running session attaches the terminal and reflects the deep link", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		expect(page.url()).toContain(`#/sessions/${SESSION_IDS.running}`);
		await expect(page.locator("#terminal-status-badge")).toHaveText("en marcha");
		await expect(page.locator("#terminal-tabs .tab-chip")).toHaveCount(2);
	});

	test("a deep link opens the session after login", async ({ app, page }) => {
		await app.login("alice", `#/sessions/${SESSION_IDS.running}`);
		await expect(page.locator("#terminal-session-name")).toHaveText("my-project");
		await app.expectTerminalReady();
	});

	test("the plain-renderer notice waits for the terminal: none over Files, once on Terminal (#413)", async ({
		app,
		page,
	}) => {
		// The harness has no WebGL: a terminal opening gives up on the GPU renderer.
		const notice = app.toast("La terminal se dibuja en modo simple");
		await app.login("alice", `#/sessions/${SESSION_IDS.running}/files`);
		await app.expectView("files");
		await expect(page.locator("#terminal-container .tab-pane.active .xterm")).toBeAttached();
		await expect.poll(() => app.backend.terminalSockets.length).toBeGreaterThan(0);
		await app.switchView("git");
		await page.waitForTimeout(300);
		await expect(notice).toHaveCount(0);
		await app.switchView("terminal");
		await expect(notice).toHaveCount(1);
		// Once: back and forth again does not repeat it.
		await notice.evaluate((e) => e.remove());
		await app.switchView("files");
		await app.switchView("terminal");
		await page.waitForTimeout(300);
		await expect(notice).toHaveCount(0);
	});

	test("Terminal ⇄ Files ⇄ Git keep the same session; a traditional session has no Chat", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();

		await app.switchView("files");
		await expect(page.locator("#files-tree")).toContainText("README.md");
		await expect(page.locator("#files-tree")).toContainText("src");

		await app.switchView("git");
		await expect(page.locator("#git-summary")).toContainText("main");
		await expect(page.locator("#git-list .git-row")).toHaveCount(2);

		await app.switchView("terminal");
		await expect(page.locator("#terminal-session-name")).toHaveText("my-project");
		await expect(page.locator("#terminal-container .tab-pane.active")).toContainText("Welcome");
	});

	test("a stopped session opens in Files; the Terminal view explains and offers Start", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("docs");
		await app.expectView("files");
		// The Terminal view stays selectable and explains the state instead
		// of a disabled button: the stopped panel offers Start.
		await app.switchView("terminal");
		const panel = page.locator("#terminal-state");
		await expect(panel).toBeVisible();
		await expect(panel).toContainText("Esta sesión está detenida");
		await expect(panel.locator("button", { hasText: "Poner en marcha" })).toBeEnabled();
		await app.switchView("git");
		await expect(page.locator("#git-list")).toContainText("no está en marcha");
		await expect(page.locator("#git-list button", { hasText: "Poner en marcha" })).toBeVisible();
	});

	test("Files: open a file, preview it, breadcrumbs follow; a restricted file is refused", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("files");
		await page.locator("#files-tree .files-row", { hasText: "src" }).click();
		await page.locator("#files-tree .files-row", { hasText: "auth.ts" }).click();
		await expect(page.locator("#files-preview")).toContainText("export function login");
		await expect(page.locator("#files-breadcrumbs")).toContainText("auth.ts");
		if (app.mobile) {
			await page.locator("#files-preview button", { hasText: "Archivos" }).click();
		}
		await page.locator("#files-tree .files-row", { hasText: ".env" }).click();
		await expect(page.locator("#files-preview")).toContainText("restringido");
	});

	test("Git: selecting a change shows its diff", async ({ app, page }) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("git");
		await page.locator("#git-list .git-row", { hasText: "auth.ts" }).click();
		await expect(
			page.locator("#git-diff .git-diff-row.kind-add", { hasText: "cookie === null" }),
		).toHaveCount(1);
	});
});
