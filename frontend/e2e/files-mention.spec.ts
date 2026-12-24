import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS } from "./mockBackend.js";

/**
 * «Mencionar en el chat» (#895 R-D fase 1): from Herramientas opened from a
 * topic, a file's ⋯ goes back to that topic with a link to the file in its
 * draft (nothing sent); once sent, the person's message shows it as
 * «📄 <path>», which opens Files on that file.
 */
test("a file mentioned from Herramientas lands in the topic's draft and opens back", async ({
	app,
	backend,
	page,
}) => {
	backend.enableConversations();
	await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ui}/tools/dev/~/files`);
	await expect(page.locator("#files-tree")).toContainText("README.md");
	await page.locator('#files-tree .files-row[data-path="README.md"] + .files-row-more').click();
	await page
		.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: "Mencionar en el chat" })
		.click();

	await expect(page.locator("#ps-topic-title")).toBeVisible();
	const input = page.locator("#project-view .ps-topic .acp-chat-input");
	await expect(input).toHaveValue(
		`[README.md](#/projects/${PROJECT_IDS.web}/tools/dev/~/files/README.md)`,
	);
	await expect(input).toBeFocused();
	// Nothing was sent.
	expect(backend.acpMessages.some((m) => m.body.includes("README.md"))).toBe(false);

	// To whom: the topic asks for a recipient, as for any message.
	await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
	await input.pressSequentially("@dev ");
	await page.keyboard.press("Escape");
	await page.locator("#project-view .ps-topic .acp-chat-send").click();
	const link = page.locator("#project-view .acp-app-link", { hasText: "📄 README.md" });
	await expect(link).toBeVisible();
	await link.click();
	await expect(page.locator("#files-preview .files-preview-name")).toHaveText("README.md");
});

test("entered from the topic (Back goes there): the box still gets the focus", async ({
	app,
	backend,
	page,
}) => {
	test.skip(
		app.mobile,
		"the rail's team rows are the wide layout's; the phone path is the deep link above",
	);
	backend.enableConversations();
	await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ui}`);
	await expect(page.locator("#ps-topic-title")).toBeVisible();
	// Into Herramientas from the topic: «‹ Tema» goes back by history.
	await page.locator(".rail-body .rail-agent", { hasText: "@dev" }).click();
	await app.switchView("files");
	await page.locator('#files-tree .files-row[data-path="README.md"] + .files-row-more').click();
	await page
		.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: "Mencionar en el chat" })
		.click();
	const input = page.locator("#project-view .ps-topic .acp-chat-input");
	await expect(input).toHaveValue(
		/\[README\.md\]\(#\/projects\/.*\/tools\/dev\/~\/files\/README\.md\)/,
	);
	await expect(input).toBeFocused();
});
