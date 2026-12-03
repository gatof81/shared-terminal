import { beforeEach, describe, expect, it } from "vitest";
import { type MenuItem, openActionMenu } from "./actionMenu.js";
import { closeTopDialog } from "./dialog.js";

const ITEMS: MenuItem[] = [
	{ id: "a", label: "Uno" },
	{ id: "b", label: "Dos" },
	{ id: "c", label: "Tres" },
	{ id: "d", label: "Cuatro", enabled: false, reason: "no ahora" },
];

function press(k: string): void {
	const card = document.querySelector('[role="menu"]') as HTMLElement;
	(document.activeElement ?? card).dispatchEvent(
		new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
	);
}

const focused = () => (document.activeElement as HTMLElement | null)?.dataset.action;

beforeEach(() => {
	while (closeTopDialog()) {
		/* drain */
	}
	document.body.innerHTML = `
		<div id="auth-view"></div>
		<div id="app-view"><button id="opener">⋯</button></div>
		<div id="toast"></div>`;
});

describe("openActionMenu (A11Y-11)", () => {
	it("Home and End go to the first and last enabled item; the arrows still wrap", () => {
		openActionMenu({ title: "Acciones", items: ITEMS, onPick: () => {} });
		expect(focused()).toBe("a");
		press("End");
		expect(focused()).toBe("c");
		press("Home");
		expect(focused()).toBe("a");
		press("ArrowUp");
		expect(focused()).toBe("c");
		press("ArrowDown");
		expect(focused()).toBe("a");
	});

	it("the opener says it is open while the menu is, without an anchor too", () => {
		const opener = document.getElementById("opener") as HTMLButtonElement;
		openActionMenu({ title: "Acciones", items: ITEMS, opener, onPick: () => {} });
		expect(opener.getAttribute("aria-haspopup")).toBe("menu");
		expect(opener.getAttribute("aria-expanded")).toBe("true");
		expect(closeTopDialog()).toBe(true);
		expect(opener.getAttribute("aria-expanded")).toBe("false");
	});

	it("a popup type the caller set is kept", () => {
		const opener = document.getElementById("opener") as HTMLButtonElement;
		opener.setAttribute("aria-haspopup", "dialog");
		openActionMenu({ title: "Leyenda", items: ITEMS, opener, onPick: () => {} });
		expect(opener.getAttribute("aria-haspopup")).toBe("dialog");
		expect(opener.getAttribute("aria-expanded")).toBe("true");
	});
});
