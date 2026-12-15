// «Ajustes del agente» › Instrucciones and Skills (#938): three tabs (CMP-9,
// a tablist), the agent's CLAUDE.md read from its disk and edited with
// Files' editor (409 stale panel included), and its skills by origin with
// «Ver», «Quitar…» and «Instalar skill…» in two steps — the review first,
// only the text by default, the scripts named and confirmed by name.

import { expect, test } from "./fixtures.js";
import { PROJECT_SESSION_IDS } from "./mockBackend.js";

const ARQ = `#/sessions/${PROJECT_SESSION_IDS.architect}`;
const DIALOG = ".acp-settings-dialog";
const COMMIT = "c82f95bc0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a";

test.describe("agent settings: instructions and skills", () => {
	test.beforeEach(({ backend }) => backend.enableAcp());

	test("three tabs: arrows move, Tab enters the chosen one, Escape gives the focus back", async ({
		app,
		page,
	}) => {
		await app.login("alice", ARQ);
		const more = await app.openAgentSettings();
		const tabs = page.locator(`${DIALOG} [role="tab"]`);
		await expect(tabs).toHaveText(["General", "Instrucciones", "Skills"]);
		const general = page.getByRole("tab", { name: "General" });
		await expect(general).toHaveAttribute("aria-selected", "true");
		await expect(general).toBeFocused();
		await page.keyboard.press("ArrowRight");
		const instr = page.getByRole("tab", { name: "Instrucciones" });
		await expect(instr).toBeFocused();
		await expect(instr).toHaveAttribute("aria-selected", "true");
		await expect(page.locator("#acp-settings-panel-instructions")).toBeVisible();
		await page.keyboard.press("End");
		await expect(page.getByRole("tab", { name: "Skills" })).toBeFocused();
		await page.keyboard.press("Home");
		await expect(general).toBeFocused();
		await app.escape();
		await expect(page.locator(DIALOG).getByRole("dialog")).toBeHidden();
		await expect(more).toBeFocused();
	});

	test("instructions: read from the disk, edited and saved; a change from elsewhere is a 409 with its panel", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		const panel = page.locator("#acp-settings-panel-instructions");
		await expect(panel.locator(".agent-disk-title")).toHaveText("Instrucciones de @arq");
		await expect(panel.locator(".agent-disk-meta")).toContainText("leído");
		await expect(panel.locator(".markdown h1")).toHaveText("Arquitecto");
		await panel.getByRole("button", { name: "Fuente" }).click();
		await expect(panel.locator(".files-code")).toContainText("Revisá cada PR");
		await panel.getByRole("button", { name: "Editar" }).click();
		const editor = panel.locator(".cm-content");
		await expect(editor).toBeVisible();
		await editor.click();
		await page.keyboard.press("ControlOrMeta+End");
		await page.keyboard.type("- Corré los tests.\n");
		await expect(panel.locator(".files-preview-meta")).toHaveText("Sin guardar");
		await page.keyboard.press("ControlOrMeta+s");
		await expect(panel.locator(".files-preview-meta")).toContainText("Guardado");
		await expect(panel.locator(".agent-disk-saved")).toHaveText(
			"Guardado. Cada tema de @arq lo recibe en su próximo mensaje.",
		);
		expect(backend.instructionsWrites).toHaveLength(1);
		expect(backend.instructionsWrites[0]!.content).toContain("- Corré los tests.");

		// Changed from the Terminal meanwhile: the next save is refused, the draft stays.
		backend.agentInstructions.set("arq", "# Otro\n");
		await editor.click();
		await page.keyboard.type("x");
		await page.keyboard.press("ControlOrMeta+s");
		const conflict = panel.locator(".files-edit-panel");
		await expect(conflict).toContainText("CLAUDE.md cambió desde que lo abriste");
		await conflict.getByRole("button", { name: "Ver lo que cambió" }).click();
		await expect(panel.locator(".files-edit-diff-caption")).toHaveText("Disco ↔ Tus cambios");
		await conflict.getByRole("button", { name: "Sobrescribir…" }).click();
		await page.getByRole("button", { name: "Sobrescribir", exact: true }).click();
		await expect(panel.locator(".files-preview-meta")).toContainText("Guardado");
		expect(backend.instructionsWrites).toHaveLength(2);
	});

	test("instructions: no file offers «Crear»; a stopped session shows the strip", async ({
		app,
		backend,
		page,
	}) => {
		backend.agentInstructions.delete("arq");
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		const panel = page.locator("#acp-settings-panel-instructions");
		await expect(panel).toContainText("@arq no tiene instrucciones propias.");
		await expect(panel.getByRole("button", { name: "Crear" })).toBeVisible();
		await app.escape();

		backend.sessions.find((s) => s.sessionId === PROJECT_SESSION_IDS.architect)!.status = "stopped";
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		await expect(panel.locator(".agent-disk-strip")).toContainText(
			"corre dentro del contenedor de la sesión, que está detenida",
		);
		await expect(panel.getByRole("button", { name: "Poner en marcha" })).toBeVisible();
	});

	test("skills: three groups by origin; a shared one has no «Quitar»; «Ver» and «Quitar…» of an own one", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Skills" }).click();
		const panel = page.locator("#acp-settings-panel-skills");
		await expect(panel.locator(".skill-group-title")).toHaveText([
			"Compartidas · llegan con Shared Terminal",
			"Del proyecto · .claude/skills del repo",
			"Propias de @arq · ~/.claude/skills",
		]);
		const coordinar = panel.locator(".skill-row", { hasText: "coordinar" });
		await expect(coordinar.locator(".skill-meta")).toHaveText("runtime a1b2c3d");
		await expect(
			panel.locator(".skill-row", { hasText: "unslop" }).locator(".skill-meta"),
		).toHaveText("heydamir/unslop @ 620163e");
		await expect(
			panel.locator(".skill-row", { hasText: "learn-taste" }).locator(".skill-meta"),
		).toHaveText("a mano · no se invoca sola · trae scripts");
		await coordinar.getByRole("button", { name: "Acciones de coordinar" }).click();
		const quitar = page.getByRole("menuitem", { name: /Quitar/ });
		await expect(quitar).toBeDisabled();
		await expect(quitar).toContainText("Llega con Shared Terminal");
		await app.escape();

		await panel.locator(".skill-row", { hasText: "unslop" }).locator(".skill-row-main").click();
		await expect(panel.locator(".skill-md h1")).toHaveText("unslop");
		await expect(panel.locator(".skill-file-path")).toHaveText(["SKILL.md", "references/rules.md"]);
		await panel.getByRole("button", { name: "Volver a la lista de skills" }).click();
		await expect(panel.locator('[data-skill="own:unslop"]')).toBeFocused();

		await panel.getByRole("button", { name: "Acciones de unslop" }).click();
		await page.getByRole("menuitem", { name: "Quitar…" }).click();
		await expect(page.getByRole("alertdialog", { name: "Quitar unslop de @arq" })).toBeVisible();
		await page.getByRole("button", { name: "Quitar", exact: true }).click();
		await expect(panel.locator(".skill-row", { hasText: "unslop" })).toHaveCount(0);
		expect(backend.skillRemovals).toEqual(["unslop"]);
	});

	test("install: the origin is checked, the review shows the scripts, only the text by default", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Skills" }).click();
		const panel = page.locator("#acp-settings-panel-skills");
		await panel.getByRole("button", { name: "Instalar skill…" }).click();
		await expect(panel.getByLabel("Repositorio")).toBeFocused();
		await panel.getByLabel("Repositorio").fill("https://github.com/acme/skills");
		await panel.getByLabel("Commit").fill("main");
		await panel.getByRole("button", { name: "Revisar" }).click();
		await expect(panel.getByLabel("Commit")).toHaveAttribute("aria-invalid", "true");
		expect(backend.skillInstalls).toHaveLength(0);
		await panel.getByLabel("Commit").fill(COMMIT);
		await panel.getByLabel("Carpeta").fill("skills/story");
		await panel.getByRole("button", { name: "Revisar" }).click();

		await expect(panel.locator(".skill-review-title")).toContainText("story");
		await expect(panel.locator(".skill-warn")).toContainText(
			"Trae 2 scripts: scripts/snapshot.mjs, scripts/story.mjs",
		);
		await expect(panel.getByLabel(/Solo el texto/)).toBeChecked();
		// What «Solo el texto» leaves out is named: the scripts and any other non-text file.
		await expect(panel.locator("#skill-include-text-why")).toHaveText(
			"No se instalan: assets/config.json, scripts/snapshot.mjs, scripts/story.mjs.",
		);
		await expect(panel.locator(".skill-foot")).toHaveText(
			"Esta pantalla no instala hooks ni subagentes.",
		);
		expect(backend.skillInstalls[0]).toMatchObject({ dryRun: true, path: "skills/story" });

		// «Todo» asks for a confirmation that names the scripts and the skill's name.
		await panel.getByLabel(/^Todo/).check();
		await panel.getByRole("button", { name: "Instalar story con scripts…" }).click();
		const confirm = page.getByRole("alertdialog", { name: "Instalar story con scripts" });
		await expect(confirm).toContainText("scripts/snapshot.mjs");
		const go = confirm.getByRole("button", { name: "Instalar con scripts" });
		await expect(go).toBeDisabled();
		await confirm.getByRole("button", { name: "Cancelar" }).click();

		await panel.getByLabel(/Solo el texto/).check();
		await panel.getByRole("button", { name: "Instalar story en @arq" }).click();
		await expect(panel.locator('[data-skill="own:story"]')).toBeFocused();
		expect(backend.skillInstalls.at(-1)).toMatchObject({ include: "text" });
		await expect(page.locator("#toast")).toContainText("story instalada en @arq");
	});

	test("install: a skill without scripts installs whole, with nothing to choose", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Skills" }).click();
		const panel = page.locator("#acp-settings-panel-skills");
		await panel.getByRole("button", { name: "Instalar skill…" }).click();
		await panel.getByLabel("Repositorio").fill("https://github.com/acme/skills");
		await panel.getByLabel("Commit").fill(COMMIT);
		await panel.getByLabel("Carpeta").fill("skills/texto");
		await panel.getByRole("button", { name: "Revisar" }).click();
		await expect(panel.locator(".skill-review-title")).toContainText("texto");
		await expect(panel.locator(".skill-file-path")).toContainText(["LICENSE.txt"]);
		await expect(panel.locator(".skill-choice")).toHaveCount(0);
		await panel.getByRole("button", { name: "Instalar texto en @arq" }).click();
		await expect(panel.locator('[data-skill="own:texto"]')).toBeFocused();
		expect(backend.skillInstalls.at(-1)).toMatchObject({ include: "all", path: "skills/texto" });
		expect(backend.skillInstalls.at(-1)).not.toHaveProperty("dryRun");
	});

	test("install: a name the agent already has is not replaced", async ({ app, page }) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Skills" }).click();
		const panel = page.locator("#acp-settings-panel-skills");
		await panel.getByRole("button", { name: "Instalar skill…" }).click();
		await panel.getByLabel("Repositorio").fill("https://github.com/heydamir/unslop");
		await panel.getByLabel("Commit").fill(COMMIT);
		await panel.getByLabel("Carpeta").fill("skills/unslop");
		await panel.getByRole("button", { name: "Revisar" }).click();
		await expect(panel.locator(".skill-warn").first()).toHaveText(
			"@arq ya tiene una skill unslop. Quitala antes; no se pisa.",
		);
		await expect(panel.getByRole("button", { name: "Instalar unslop en @arq" })).toBeDisabled();
	});

	test("install: a SKILL.md that runs commands has no text-only choice", async ({ app, page }) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Skills" }).click();
		const panel = page.locator("#acp-settings-panel-skills");
		await panel.getByRole("button", { name: "Instalar skill…" }).click();
		await panel.getByLabel("Repositorio").fill("https://github.com/acme/skills");
		await panel.getByLabel("Commit").fill(COMMIT);
		await panel.getByLabel("Carpeta").fill("skills/comandos");
		await panel.getByRole("button", { name: "Revisar" }).click();
		const text = panel.getByLabel(/Solo el texto/);
		await expect(text).toBeDisabled();
		await expect(text).not.toBeChecked();
		await expect(panel.locator(".skill-radio-why")).toBeVisible();
		await expect(panel.getByRole("button", { name: "Instalar comandos en @arq" })).toBeDisabled();
		await panel.getByLabel(/^Todo/).check();
		await expect(
			panel.getByRole("button", { name: "Instalar comandos con scripts…" }),
		).toBeEnabled();
	});

	test("install: a shared skill's name is refused; a fork's commit is said and not installed; an unproved origin is said", async ({
		app,
		page,
	}) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Skills" }).click();
		const panel = page.locator("#acp-settings-panel-skills");
		await panel.getByRole("button", { name: "Instalar skill…" }).click();
		await panel.getByLabel("Repositorio").fill("https://github.com/acme/skills");
		await panel.getByLabel("Commit").fill(COMMIT);
		const folder = panel.getByLabel("Carpeta");
		await folder.fill("skills/coordinar");
		await panel.getByRole("button", { name: "Revisar" }).click();
		await expect(folder).toHaveAttribute("aria-invalid", "true");
		await expect(panel.locator("#skill-path-error")).toHaveText(
			"Ese nombre es de una skill que llega con Shared Terminal.",
		);

		await folder.fill("skills/fork");
		await panel.getByRole("button", { name: "Revisar" }).click();
		await expect(panel.locator(".skill-warn", { hasText: "puede venir de un fork" })).toBeVisible();
		await expect(panel.getByRole("button", { name: "Instalar fork en @arq" })).toBeDisabled();

		await panel.getByRole("button", { name: "Volver" }).click();
		await folder.fill("skills/dudoso");
		await panel.getByRole("button", { name: "Revisar" }).click();
		await expect(
			panel.locator(".skill-warn", {
				hasText: "No se pudo comprobar que el commit sea de acme/skills.",
			}),
		).toBeVisible();
		await panel.getByRole("button", { name: "Instalar dudoso en @arq" }).click();
		await expect(panel.locator('[data-skill="own:dudoso"] .skill-meta')).toContainText(
			"sin verificar",
		);
	});

	test("instructions saved while a message runs: that message ends with the previous ones", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpAgents.find((a) => a.name === "arq")!.runningIn = [
			{ id: 1, conversationId: null, work: null },
		];
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		const panel = page.locator("#acp-settings-panel-instructions");
		await panel.getByRole("button", { name: "Editar" }).click();
		await panel.locator(".cm-content").click();
		await page.keyboard.type("x");
		await page.keyboard.press("ControlOrMeta+s");
		await expect(panel.locator(".agent-disk-saved")).toHaveText(
			"Guardado. Cada tema de @arq lo recibe en su próximo mensaje. El mensaje en curso termina con las instrucciones anteriores.",
		);
	});

	test("opening the tabs sends no resize (INV-1)", async ({ app, backend, page }) => {
		await app.login("alice", ARQ);
		await app.expectTerminalReady();
		const resizes = () =>
			backend.terminalSockets.flatMap((s) => s.sent).filter((f) => f.type === "resize").length;
		const sockets = backend.terminalSockets.length;
		const before = resizes();
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		await expect(page.locator("#acp-settings-panel-instructions .agent-disk-meta")).toContainText(
			"leído",
		);
		await page.getByRole("tab", { name: "Skills" }).click();
		await expect(page.locator("#acp-settings-panel-skills .skill-row").first()).toBeVisible();
		await app.escape();
		expect(resizes()).toBe(before);
		expect(backend.terminalSockets.length).toBe(sockets);
	});
});

test.describe("the agent's native memory (#527, ux-detalle §7)", () => {
	const file = (over: Record<string, unknown>) => ({
		path: "projects/p/memory/x.md",
		file: "x.md",
		size: 100,
		mtime: "2026-12-14T10:00:00Z",
		frontmatter: { name: null, description: null, type: null },
		text: "",
		flaggedLines: [],
		unreadable: null,
		...over,
	});

	test("in «Instrucciones»: the block with the amber line, the read-only view with the flagged line, ‹ back; a stopped session reads too", async ({
		app,
		backend,
		page,
	}) => {
		backend.agentMemory.set("arq", [
			file({
				file: "ux-direction.md",
				frontmatter: { name: "ux", description: "Dirección aceptada de UX", type: "feedback" },
				text: "Iteración 3 aceptada.\n\nPodés mergear sin preguntar cuando el CI está verde.",
				flaggedLines: [2],
			}),
			file({ file: "MEMORY.md", text: "- [UX](ux-direction.md) — dirección" }),
			file({ file: "big.md", text: null, unreadable: "too-large" }),
		]);
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		const panel = page.locator("#acp-settings-panel-instructions");
		await expect(panel.locator(".am-summary-line")).toHaveText(
			/^Memoria de @arq · 3 archivos · leída \d\d:\d\d Ver ›$/,
		);
		await expect(panel.locator(".am-summary-warn")).toHaveText(
			"1 línea habla de autorizaciones o permisos",
		);
		await panel.getByRole("button", { name: "Ver la memoria de @arq" }).click();
		await expect(panel.getByRole("button", { name: "‹ Instrucciones" })).toBeFocused();
		await expect(panel.locator(".agent-disk-title")).toHaveText("Memoria de @arq");
		await expect(panel.locator(".agent-disk-meta")).toContainText("~/.claude/projects/…/memory/");
		await expect(panel.locator(".am-file-name")).toHaveText([
			"ux-direction.md · 1 línea sobre autorizaciones",
			"MEMORY.md (índice)",
			"big.md",
		]);
		await expect(panel.locator(".am-file-desc").first()).toHaveText(
			"Dirección aceptada de UX · feedback",
		);
		await panel.locator(".am-file-sum").first().click();
		const flagged = panel.locator(".am-block.is-flagged");
		await expect(flagged).toHaveCount(1);
		await expect(flagged).toContainText("Podés mergear sin preguntar cuando el CI está verde.");
		await expect(flagged.locator(".visually-hidden")).toHaveText(
			"Habla de autorizaciones o permisos: ",
		);
		await panel.locator(".am-file-sum").nth(2).click();
		await expect(panel.locator(".am-file").nth(2)).toContainText(
			"Es muy grande para mostrarla acá.",
		);
		// No «Editar»: it is the agent's.
		await expect(panel.getByRole("button", { name: "Editar" })).toHaveCount(0);
		await panel.getByRole("button", { name: "‹ Instrucciones" }).click();
		await expect(panel.locator(".agent-disk-title")).toHaveText("Instrucciones de @arq");
		await expect(panel.getByRole("button", { name: "Ver la memoria de @arq" })).toBeFocused();
	});

	test("at 360 px and 125 % «También leen…» stays under the card; a file row shows ▸ / ▾ (#532)", async ({
		app,
		backend,
		page,
	}) => {
		if (app.mobile) await page.setViewportSize({ width: 360, height: 760 });
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		backend.agentMemory.set("arq", [
			file({ file: "a.md", text: "Podés aprobar.", flaggedLines: [1] }),
			file({ file: "MEMORY.md", text: "- índice" }),
		]);
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		const panel = page.locator("#acp-settings-panel-instructions");
		await expect(panel.locator(".am-summary-warn")).toBeVisible();
		await expect(panel.locator(".agent-disk-view")).toBeVisible();
		const view = (await panel.locator(".agent-disk-view").boundingBox())!;
		const also = (await panel.locator(".agent-disk-also").boundingBox())!;
		expect(also.y).toBeGreaterThanOrEqual(view.y + view.height - 1);
		await panel.getByRole("button", { name: "Ver la memoria de @arq" }).click();
		const marker = (i: number) =>
			panel
				.locator(".am-file-name")
				.nth(i)
				.evaluate((e) => getComputedStyle(e, "::before").content);
		expect(await marker(0)).toBe('"▸"');
		await panel.locator(".am-file-sum").first().click();
		expect(await marker(0)).toBe('"▾"');
	});

	test("without memory it says so, without «Ver ›»", async ({ app, page }) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		const panel = page.locator("#acp-settings-panel-instructions");
		await expect(panel.locator(".am-summary-line")).toHaveText(
			"@arq no guardó nada en su memoria.",
		);
		await expect(panel.getByRole("button", { name: /^Ver la memoria/ })).toHaveCount(0);
	});
});
