// homeScreen.ts — «Pantalla inicial» (Etapa 8B, ux-manager §11.2): what the
// app's bare address opens, «Resumen» (what it opens today on each format)
// or «Manager» (its last conversation wide, its list of conversations on a
// phone). A preference of the USER, kept by the backend (spec-8b-ajustes
// §9.1) — not localStorage: it follows the account to every device.
//
// The control sits in the account menu under «Tamaño del texto», with its
// shape (TYP-8), and only while the person has a Manager: without one the
// option is not offered and the value reads «Resumen».

import {
	checkAuthStatus,
	type HomeScreen,
	homeScreenPref,
	isLoggedIn,
	setHomeScreen,
} from "./api.js";
import { showToast } from "./components/toast.js";
import { managerRef } from "./personalSpace.js";

const OPTIONS: ReadonlyArray<{ id: HomeScreen; label: string }> = [
	{ id: "overview", label: "Resumen" },
	{ id: "manager", label: "Manager" },
];

/** What it opens now: «Resumen» without a Manager, whatever was stored. */
export function homeScreen(): HomeScreen {
	return managerRef() && homeScreenPref() === "manager" ? "manager" : "overview";
}

export const homeScreenLabel = (h: HomeScreen = homeScreen()) =>
	OPTIONS.find((o) => o.id === h)?.label ?? "Resumen";

/** Told after a change is saved (Ajustes del Manager repeats the value). */
export const HOME_SCREEN_EVENT = "st:home-screen";

/**
 * The account menu's row: two `menuitemradio` in a labelled group (the
 * text size's shape and styles), saved on click; the menu stays open. A
 * save in flight holds both options — one write at a time — and a failure
 * puts the previous one back and says so. Null without a Manager.
 */
export function homeScreenControl(): HTMLElement | null {
	if (!managerRef()) return null;
	const box = document.createElement("div");
	box.className = "text-size home-screen";
	box.setAttribute("role", "group");
	const label = document.createElement("div");
	label.className = "text-size-label";
	label.id = "home-screen-label";
	label.textContent = "Pantalla inicial";
	label.setAttribute("role", "none");
	const note = document.createElement("div");
	note.className = "text-size-note";
	note.id = "home-screen-note";
	note.textContent = "Se guarda en tu cuenta.";
	note.setAttribute("role", "none");
	box.setAttribute("aria-labelledby", label.id);
	box.setAttribute("aria-describedby", note.id);
	const seg = document.createElement("div");
	seg.className = "text-size-options";
	seg.setAttribute("role", "none");
	const buttons: HTMLButtonElement[] = [];
	let shown = homeScreen();
	let saving = false;
	const paint = () => {
		for (const b of buttons) {
			b.setAttribute("aria-checked", String(b.dataset.home === shown));
			b.setAttribute("aria-disabled", String(saving));
		}
	};
	for (const o of OPTIONS) {
		const b = document.createElement("button");
		b.type = "button";
		b.className = "text-size-opt";
		b.setAttribute("role", "menuitemradio");
		b.dataset.home = o.id;
		b.textContent = o.label;
		b.addEventListener("click", () => {
			if (saving || o.id === shown) return;
			// Reserved before the request: a second tap waits for this answer.
			saving = true;
			const before = shown;
			shown = o.id;
			paint();
			void setHomeScreen(o.id)
				.then((saved) => {
					shown = saved;
					window.dispatchEvent(new Event(HOME_SCREEN_EVENT));
				})
				.catch(() => {
					shown = before;
					showToast("No se pudo guardar la pantalla inicial. Probá de nuevo.", true);
				})
				.finally(() => {
					saving = false;
					paint();
				});
		});
		buttons.push(b);
		seg.append(b);
	}
	paint();
	box.append(label, seg, note);
	return box;
}

/**
 * At the app's start, before any route is applied: a bare address (nothing
 * asked for) with «Manager» chosen becomes `#/manager`, in place — Back
 * does not return to an empty address. `#/manager` then waits for the
 * agents' read, and without a Manager leads to the main level by itself
 * (projectsView.ts), so a stale preference opens what «Resumen» would.
 * After a sign-in the preference was not read yet: one status read.
 */
export async function applyHomeScreen(): Promise<void> {
	const h = window.location.hash;
	if (h !== "" && h !== "#" && h !== "#/") return;
	if (homeScreenPref() === null && isLoggedIn()) {
		try {
			await checkAuthStatus();
		} catch {
			return;
		}
	}
	// The address may have moved while the status was read: it decides.
	const now = window.location.hash;
	if (homeScreenPref() !== "manager" || (now !== "" && now !== "#" && now !== "#/")) return;
	history.replaceState(
		history.state,
		"",
		`${window.location.pathname}${window.location.search}#/manager`,
	);
}
