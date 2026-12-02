// sw.test.ts — public/sw.js run in a fake ServiceWorkerGlobalScope: when a
// push is shown (a visible window of the app, Apple's push service that
// requires every push to show, #893 R-B) and where a tap goes.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(path.resolve(__dirname, "../public/sw.js"), "utf8");

interface FakeClient {
	visibilityState: string;
	focus: ReturnType<typeof vi.fn>;
	postMessage: ReturnType<typeof vi.fn>;
}

function load(opts: { endpoint?: string | null; windows?: FakeClient[] }) {
	const handlers: Record<string, (e: unknown) => void> = {};
	const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
	const opened: string[] = [];
	const self = {
		addEventListener: (t: string, fn: (e: unknown) => void) => (handlers[t] = fn),
		registration: {
			showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => {
				shown.push({ title, options });
			}),
			pushManager: {
				getSubscription: async () =>
					opts.endpoint === null
						? null
						: { endpoint: opts.endpoint ?? "https://fcm.googleapis.com/fcm/send/x" },
			},
		},
	};
	const clients = {
		matchAll: async () => opts.windows ?? [],
		openWindow: vi.fn(async (u: string) => {
			opened.push(u);
		}),
	};
	new Function("self", "clients", SOURCE)(self, clients);
	const fire = async (type: string, event: Record<string, unknown>) => {
		let done: Promise<unknown> = Promise.resolve();
		handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
		await done;
	};
	return {
		shown,
		opened,
		push: (payload: unknown) => fire("push", { data: { json: () => payload } }),
		click: (data: unknown) =>
			fire("notificationclick", { notification: { data, close: () => {} } }),
	};
}

const win = (visible: boolean): FakeClient => ({
	visibilityState: visible ? "visible" : "hidden",
	focus: vi.fn(async () => {}),
	postMessage: vi.fn(),
});

describe("sw.js push", () => {
	it("no visible window: shown, with its tag and where it leads", async () => {
		const sw = load({ windows: [win(false)] });
		await sw.push({
			kind: "question",
			title: "@qa te pregunta",
			body: "¿Sigo?",
			url: "#/projects/p1/c/c1",
			tag: "acp-question-1",
		});
		expect(sw.shown).toEqual([
			{
				title: "@qa te pregunta",
				options: expect.objectContaining({
					body: "¿Sigo?",
					tag: "acp-question-1",
					data: { sessionId: undefined, url: "#/projects/p1/c/c1", acp: true },
				}),
			},
		]);
	});

	it("a visible window: not shown — except on Apple's push service, which requires it", async () => {
		const chrome = load({ windows: [win(true)] });
		await chrome.push({ kind: "goal", title: "Objetivo terminado", body: "x", tag: "acp-goal-3" });
		expect(chrome.shown).toEqual([]);
		const safari = load({ windows: [win(true)], endpoint: "https://web.push.apple.com/QX" });
		await safari.push({ kind: "goal", title: "Objetivo terminado", body: "x", tag: "acp-goal-3" });
		expect(safari.shown.map((s) => s.options.tag)).toEqual(["acp-goal-3"]);
	});

	it("a payload-less push: the fallback words", async () => {
		const sw = load({});
		await sw.push(undefined);
		expect(sw.shown[0]!.title).toBe("Shared Terminal");
		expect(sw.shown[0]!.options.body).toBe("Tenés un aviso nuevo.");
	});
});

describe("sw.js notificationclick", () => {
	it("an open window: focused, told where to go (url, inbox or session)", async () => {
		const w = win(false);
		const sw = load({ windows: [w] });
		await sw.click({ url: "#/projects/p1/tasks/3", acp: true });
		expect(w.focus).toHaveBeenCalled();
		expect(w.postMessage).toHaveBeenLastCalledWith({
			type: "open-url",
			url: "#/projects/p1/tasks/3",
		});
		await sw.click({ acp: true });
		expect(w.postMessage).toHaveBeenLastCalledWith({ type: "open-inbox" });
		await sw.click({ sessionId: "s1" });
		expect(w.postMessage).toHaveBeenLastCalledWith({ type: "open-session", sessionId: "s1" });
		expect(sw.opened).toEqual([]);
	});

	it("no window: opens the app at the address; a url that is not the app's is ignored", async () => {
		const sw = load({ windows: [] });
		await sw.click({ url: "#/projects/p1/c/c1", acp: true });
		await sw.click({ url: "https://evil.example/", acp: true });
		await sw.click({ sessionId: "s 1" });
		expect(sw.opened).toEqual(["/#/projects/p1/c/c1", "/", "/#session=s%201"]);
	});
});
