// Prototype captures for the sidebar alternatives (not part of the suite).
// SHOTS_DIR=/tmp/x npx playwright test zz-sidebar-capture --project=desktop --project=mobile
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS, PROJECT_SESSION_IDS } from "./mockBackend.js";

const OUT = process.env.SHOTS_DIR ?? "/tmp/sidebar-shots";
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

const P = {
	st: "6b1f2c3d-0000-4000-8000-0000000000a2",
	long: "6b1f2c3d-0000-4000-8000-0000000000a3",
	bill: "6b1f2c3d-0000-4000-8000-0000000000a4",
};

function seed(backend: MockBackend): void {
	backend.enableConversations();
	const mk = (
		sessionId: string,
		name: string,
		status: "running" | "stopped" | "failed" = "running",
	) =>
		backend.sessions.push({
			sessionId,
			ownerUserId: "u-alice",
			name,
			status,
			tabs: status === "running" ? [{ tabId: "tab-1", label: "Tab 1", createdAt: T0 }] : [],
			createdAt: at(-1200),
		});
	backend.projects.push(
		{ projectId: P.st, ownerUserId: "u-alice", name: "Shared-Terminal", createdAt: at(-7000) },
		{
			projectId: P.long,
			ownerUserId: "u-alice",
			name: "Investigación de mercado latinoamericano para la expansión de 2027",
			createdAt: at(-6000),
		},
		{ projectId: P.bill, ownerUserId: "u-alice", name: "Facturación", createdAt: at(-5000) },
	);
	const base = backend.acpAgents.find((a) => a.name === "dev")!;
	const add = (name: string, sid: string, projectId: string | null, extra = {}) => {
		mk(sid, `${name}-session`);
		backend.acpAgents.push({
			...base,
			name,
			sessionId: sid,
			projectId,
			running: [],
			pending: 0,
			runningIn: [],
			queue: [],
			...extra,
		});
	};
	// Shared-Terminal: a question waits; @designer works.
	add("designer", "aa000000-0000-4000-8000-000000000001", P.st);
	add("qa", "aa000000-0000-4000-8000-000000000002", P.st);
	const asking = backend.addAcpMessage({
		to_id: "qa",
		body: "@qa corré la suite",
		project_id: P.st,
		state: "running",
		started_at: at(1700),
	});
	Object.assign(backend.acpAgents.find((a) => a.name === "qa")!, {
		running: [asking.id],
		waitingInput: true,
	});
	const work = backend.addAcpMessage({
		to_id: "designer",
		body: "@designer revisá el sidebar",
		project_id: P.st,
		state: "running",
		started_at: at(1750),
	});
	const d = backend.acpAgents.find((a) => a.name === "designer")!;
	d.running = [work.id];
	d.runningIn = [{ id: work.id, conversationId: null, work: null }];
	backend.acpQuestions = [
		{
			id: 1,
			agent: "qa",
			message_id: asking.id,
			request: JSON.stringify({
				message: "¿Corro también WebKit?",
				requestedSchema: {
					type: "object",
					properties: { p: { type: "string", title: "WebKit", enum: ["Sí", "No"] } },
					required: ["p"],
				},
			}),
			state: "open",
			answer: null,
			created_at: at(1780),
			answered_at: null,
			delivered_at: null,
			note: null,
		},
		{
			id: 2,
			agent: "qa",
			message_id: asking.id,
			request: JSON.stringify({
				message: "¿Y el móvil?",
				requestedSchema: { type: "object", properties: {} },
			}),
			state: "open",
			answer: null,
			created_at: at(1785),
			answered_at: null,
			delivered_at: null,
			note: null,
		},
	];
	// Facturación: news (a result not seen yet in a topic).
	add("contador", "aa000000-0000-4000-8000-000000000003", P.bill);
	backend.acpConversations.push({
		id: "c0000000-0000-4000-8000-0000000000d1",
		projectId: P.bill,
		title: "Cierre de noviembre",
		createdAt: at(300),
		archivedAt: null,
		readAt: at(310),
		recipients: null,
	});
	backend.addAcpMessage({
		to_id: "contador",
		body: "@contador prepará el cierre",
		state: "done",
		result_text: "Listo el borrador.",
		project_id: P.bill,
		conversation_id: "c0000000-0000-4000-8000-0000000000d1",
		finished_at: at(1500),
	});
	// Agents without a project: @solo (seed) and an interrupted one.
	add("investigador-de-mercados-latam", "aa000000-0000-4000-8000-000000000004", null);
	// Plain sessions.
	mk("bb000000-0000-4000-8000-000000000001", "infra-backups-nas");
	mk("bb000000-0000-4000-8000-000000000002", "pruebas-webkit", "failed");
}

async function shot(page: Page, name: string, project: string): Promise<void> {
	mkdirSync(OUT, { recursive: true });
	await page.waitForTimeout(400);
	await page.screenshot({
		path: `${OUT}/${project}-${name}.png`,
		mask: [page.locator("#terminal-container")],
	});
}

test.describe("sidebar capture", () => {
	test("main level", async ({ app, backend, page }, info) => {
		seed(backend);
		await app.login("alice");
		await expect(
			page.locator(`a.project-row[data-project-id="${P.st}"] .psig-waits`),
		).toBeVisible();
		await shot(page, "1-main", info.project.name);
		if (!app.mobile) {
			await app.openSession("my-project");
			await app.expectTerminalReady();
			await shot(page, "2-session-open", info.project.name);
		}
	});

	test("project rail", async ({ app, backend, page }, info) => {
		seed(backend);
		await app.login(
			"alice",
			`#/projects/${PROJECT_IDS.hz}${app.mobile ? "" : `/c/${CONV_IDS.ci}`}`,
		);
		await expect(page.locator(".rail-body .rail-agent")).toHaveCount(2);
		await shot(page, "3-rail", info.project.name);
	});

	test("main level 125 %", async ({ app, backend, page }, info) => {
		seed(backend);
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		await app.login("alice");
		await expect(page.locator(`a.project-row[data-project-id="${P.st}"]`)).toBeVisible();
		await shot(page, "4-main-125", info.project.name);
	});

	test("folded", async ({ app, backend, page }, info) => {
		seed(backend);
		await page.addInitScript(() =>
			localStorage.setItem("st.sidebarCollapsed", JSON.stringify(["~projects", "~sessions"])),
		);
		await app.login("alice");
		await expect(page.locator(".sgroup.collapsed").first()).toBeVisible();
		await shot(page, "5-folded", info.project.name);
	});
});

void PROJECT_SESSION_IDS;
