/**
 * paste.ts — paste-to-terminal modal (clipboard / manual text → active
 * terminal). Extracted from main.ts (#312). DOM re-queried locally; the
 * main.ts imports (showToast, getActiveTerminal — a core helper that stays
 * in main.ts) are used only inside functions. closePasteModal / runPasteFlow
 * are exported for main.ts's Escape handler and the actions (+) menu.
 */

import { createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { getActiveTerminal } from "./sessionState.js";

// ── DOM (re-queried locally; see header) ─────────────────────────────────
const pasteModal = document.getElementById("paste-modal")!;
const pasteTextarea = document.getElementById("paste-textarea") as HTMLTextAreaElement;
const pasteClipboardBtn = document.getElementById("paste-clipboard-btn") as HTMLButtonElement;
const pasteSendBtn = document.getElementById("paste-send-btn") as HTMLButtonElement;

// Mirror of the textarea's HTML `maxlength` (frontend/index.html). The
// silent clipboard path bypasses the textarea entirely, and `pasteTextarea
// .value = clip` in the clipboard-fill handler isn't constrained by HTML
// maxlength either (that attribute only gates user typing). A user with a
// multi-megabyte clipboard pasted straight to the tmux exec stream would
// freeze the pane long before the WS layer's default 100 MB limit fired —
// cap explicitly so the toast is the worst they see.
const MAX_PASTE_CHARS = 65_536;

const pasteDialog = createDialog(pasteModal, {
	// Focus the textarea so the soft keyboard pops and a long-press
	// immediately offers Paste — saves the user one tap.
	initialFocus: () => pasteTextarea,
	onClose: () => {
		pasteTextarea.value = "";
		pasteSendBtn.disabled = true;
		// Release the runPasteFlow in-flight guard. The flow intentionally
		// leaves it set on the modal-open path so a second tap can't kick
		// off a parallel readClipboardText() while the modal is open;
		// closure of the modal (by any path) is the signal that the cycle
		// is truly finished.
		pasteInFlight = false;
	},
});

function openPasteModal(opener: HTMLButtonElement) {
	pasteTextarea.value = "";
	pasteSendBtn.disabled = true;
	pasteDialog.open(opener);
}

function closePasteModal() {
	pasteDialog.close();
}

async function readClipboardText(): Promise<string | null> {
	// navigator.clipboard.readText is the silent path. Returns null when
	// the API is unavailable, rejected (permission denied / in-app
	// webview), or throws synchronously on browsers that ship the API
	// gated on a secure context they don't recognise.
	if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
		return null;
	}
	try {
		return await navigator.clipboard.readText();
	} catch {
		return null;
	}
}

// Guards against two distinct races:
//   1. iOS "Paste" consent chip: the chip can take a second to appear,
//      and a second tap during that window would re-enter the async path
//      and queue a second clipboard read.
//   2. Modal-open window: openPasteModal() is synchronous, so a naive
//      try/finally would clear the guard the moment the modal opens —
//      letting another tap re-fire and re-initialise the modal,
//      clobbering text the user has started typing in the textarea.
//
// The guard therefore stays held across the modal lifetime; closePasteModal
// is the single release point. The local `releaseGuard` boolean tracks
// which exit path we're on so the silent-paste path still releases via
// finally without depending on a synthetic catch-and-rethrow.
let pasteInFlight = false;

async function runPasteFlow(opener: HTMLButtonElement) {
	if (pasteInFlight) return;
	pasteInFlight = true;
	let releaseGuard = true;
	try {
		const term = getActiveTerminal();
		if (!term) {
			showToast("No hay una sesión activa", true);
			return;
		}
		const clip = await readClipboardText();
		// Empty string is treated the same as null. iOS Safari can
		// resolve readText() with "" when the user dismisses or
		// never engages with the system "Paste" consent chip — even
		// if the clipboard genuinely has content. Treating that as
		// success would dead-end the user with a misleading
		// "clipboard empty" toast; falling through to the modal
		// gives them a long-press path that always works.
		if (clip) {
			if (clip.length > MAX_PASTE_CHARS) {
				showToast(
					`El portapapeles es demasiado grande (${clip.length} caracteres; máximo ${MAX_PASTE_CHARS})`,
					true,
				);
				return;
			}
			term.paste(clip);
			showToast(clip.length === 1 ? "Se pegó 1 carácter" : `Se pegaron ${clip.length} caracteres`);
			return;
		}
		// Clipboard API unavailable, denied, or returned empty —
		// surface the manual fallback. Hand the guard ownership to
		// closePasteModal so the second-tap protection covers the
		// entire modal lifetime, not just the synchronous tail of
		// this handler.
		openPasteModal(opener);
		releaseGuard = false;
	} finally {
		if (releaseGuard) pasteInFlight = false;
	}
}

pasteClipboardBtn.addEventListener("click", async () => {
	// Disable for the duration of the async readText() so a double-tap on
	// a slow iOS consent chip doesn't queue a stale second resolve. Same
	// intent as the runPasteFlow pasteInFlight guard, just expressed via
	// the button's own disabled state since there's nowhere visual to
	// look for in-flight feedback otherwise.
	pasteClipboardBtn.disabled = true;
	try {
		const clip = await readClipboardText();
		// Collapse null and "" — both mean "we couldn't get usable
		// clipboard text". null = API unavailable/denied. "" = iOS
		// resolved without engaging the consent chip, OR the
		// clipboard genuinely is empty. Either way the textarea
		// (long-press fallback) is the right next step. The toast
		// covers both interpretations because we can't distinguish
		// them: iOS doesn't tell us which "" we got.
		if (!clip) {
			showToast(
				"El portapapeles está vacío o no se pudo leer: mantené apretado para pegar a mano",
				true,
			);
			return;
		}
		if (clip.length > MAX_PASTE_CHARS) {
			showToast(
				`El portapapeles es demasiado grande (${clip.length} caracteres; máximo ${MAX_PASTE_CHARS})`,
				true,
			);
			return;
		}
		pasteTextarea.value = clip;
		pasteSendBtn.disabled = false;
		pasteTextarea.focus();
	} finally {
		pasteClipboardBtn.disabled = false;
	}
});

pasteTextarea.addEventListener("input", () => {
	pasteSendBtn.disabled = pasteTextarea.value.length === 0;
});

pasteSendBtn.addEventListener("click", () => {
	const text = pasteTextarea.value;
	if (!text) return;
	// Defence in depth — HTML maxlength gates user typing but not
	// programmatic value sets, so a clipboard-fill of >65 KB could
	// sneak past it before this point.
	if (text.length > MAX_PASTE_CHARS) {
		showToast(`Es demasiado grande (${text.length} caracteres; máximo ${MAX_PASTE_CHARS})`, true);
		return;
	}
	const term = getActiveTerminal();
	if (!term) {
		showToast("No hay una sesión activa", true);
		closePasteModal();
		return;
	}
	term.paste(text);
	showToast(text.length === 1 ? "Se pegó 1 carácter" : `Se pegaron ${text.length} caracteres`);
	closePasteModal();
});

export { closePasteModal, runPasteFlow };
