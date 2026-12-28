/**
 * filesView.test.ts — Workspace Explorer UI behaviour under jsdom, with
 * main.ts (app state) and api.ts (network) mocked. The load-bearing
 * assertion is the terminal invariant: entering/leaving Files must not
 * touch the terminal container or its panes.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mainState = vi.hoisted(() => ({
	activeSessionId: null as string | null,
	sessions: [] as { sessionId: string; name: string; status: string }[],
	currentTerminals: new Map<string, unknown>(),
	mobile: false,
	focus: vi.fn(),
	showToast: vi.fn(),
}));

vi.mock("./components/toast.js", () => ({
	showToast: mainState.showToast,
	showCopySuccessToast: vi.fn(),
}));
vi.mock("./sessionState.js", () => ({
	get activeSessionId() {
		return mainState.activeSessionId;
	},
	get sessions() {
		return mainState.sessions;
	},
	get currentTerminals() {
		return mainState.currentTerminals;
	},
	getActiveTerminal: () => ({ focus: mainState.focus }),
	isMobile: () => mainState.mobile,
}));
vi.mock("./main.js", () => ({
	updateTerminalControls: vi.fn(),
}));

const api = vi.hoisted(() => {
	class WorkspaceFsError extends Error {
		constructor(
			message: string,
			readonly status: number,
			readonly code: string | null = null,
			readonly sha256: string | null = null,
		) {
			super(message);
		}
	}
	return {
		WorkspaceFsError,
		listWorkspaceDir: vi.fn(),
		previewWorkspaceFile: vi.fn(),
		fetchWorkspaceImage: vi.fn(),
		downloadSessionFile: vi.fn(),
		writeWorkspaceFile: vi.fn(),
		searchWorkspace: vi.fn(),
		startSession: vi.fn(),
	};
});
vi.mock("./api.js", () => ({ isLoggedIn: () => false, ...api }));
const refreshSessions = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./sessionCore.js", () => ({ refreshSessions }));
const confirmDialog = vi.hoisted(() => vi.fn(async () => true));
vi.mock("./components/dialog.js", async (orig) => ({
	...(await orig<typeof import("./components/dialog.js")>()),
	confirmDialog,
}));

const saveBlob = vi.hoisted(() => vi.fn());
vi.mock("./saveBlob.js", () => ({ saveBlob }));

type FilesView = typeof import("./filesView.js");
type FilesEdit = typeof import("./filesEdit.js");
let fe: FilesEdit;
type ViewSwitch = typeof import("./viewSwitch.js");
let fv: FilesView;
let vs: ViewSwitch;

const flush = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const entry = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
	name,
	type,
	size: type === "file" ? 10 : null,
	mtime: "2026-01-01T00:00:00.000Z",
	restricted: false,
	...extra,
});

const ROOT_LISTING = {
	path: "",
	truncated: false,
	entries: [
		entry("src", "dir"),
		entry(".st", "dir", { restricted: true, mtime: null }),
		entry("README.md", "file"),
		entry("blob.bin", "file"),
		entry(".env", "file", { restricted: true, size: null, mtime: null }),
		entry("link", "symlink"),
	],
};

beforeAll(async () => {
	document.body.innerHTML = `
		<section id="terminal-area">
			<div id="terminal-toolbar">
				<button id="font-size-btn"></button>
				<input id="terminal-search-input" />
				<button id="terminal-search-btn"></button>
				<div id="view-switch" hidden>
					<button id="view-terminal-btn"></button>
					<button id="view-files-btn"></button>
					<button id="view-git-btn"></button>
					<button id="view-chat-btn"></button>
				</div>
			</div>
			<div id="terminal-tabs"></div>
			<div id="terminal-container" style="display: block"><div class="tab-pane active" id="pane"><textarea id="xterm-input"></textarea></div></div>
			<div id="key-bar"></div>
			<div id="files-view" hidden>
				<nav id="files-breadcrumbs"></nav>
				<button id="files-drafts-btn" hidden></button>
				<button id="files-new-btn"></button>
				<button id="files-refresh-btn"></button>
				<div id="files-strip" hidden></div>
				<button id="files-more-btn"></button>
				<div id="files-selbar" hidden></div>
				<div id="files-result" hidden></div>
				<button id="files-search-btn"></button>
				<div id="files-body"><div id="files-side"><div id="files-search"><input id="files-search-input" /><button id="files-search-cancel"></button></div><div id="files-tree"></div><div id="files-results" hidden></div><p id="files-git-line" hidden></p></div><div id="files-preview"></div></div>
			</div>
			<div id="git-view" hidden>
				<div id="git-summary"></div>
				<button id="git-refresh-btn"></button>
				<div id="git-body"><div id="git-list"></div><div id="git-diff"></div></div>
			</div>
			<div id="chat-view" hidden></div>
		</section>`;
	// jsdom has no ResizeObserver; the module installs one at load.
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
	vi.stubGlobal(
		"URL",
		Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }),
	);
	// jsdom has no layout: CodeMirror measures text ranges.
	Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
	Range.prototype.getBoundingClientRect = () => new DOMRect();
	vs = await import("./viewSwitch.js");
	fv = await import("./filesView.js");
	fe = await import("./filesEdit.js");
});

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const rowFor = (path: string) =>
	[...document.querySelectorAll<HTMLElement>(".files-row")].find((r) => r.dataset.path === path);

function selectSession(id: string, status = "running") {
	mainState.activeSessionId = id;
	mainState.sessions = [{ sessionId: id, name: id, status }];
	vs.syncSessionViews();
}

beforeEach(() => {
	api.listWorkspaceDir.mockReset().mockResolvedValue(ROOT_LISTING);
	api.previewWorkspaceFile.mockReset();
	api.downloadSessionFile.mockReset();
	mainState.currentTerminals = new Map([["t1", {}]]);
	mainState.focus.mockClear();
	mainState.showToast.mockClear();
});

afterEach(() => {
	// Back to "no session" so every test starts from a clean view.
	mainState.activeSessionId = null;
	mainState.sessions = [];
	vs.syncSessionViews();
	fe.resetDraftsForTest();
});

describe("view switching", () => {
	it("makes the covered terminal inert (not focusable) while Files is shown, and restores it", async () => {
		selectSession("s1");
		const covered = ["terminal-tabs", "terminal-container", "key-bar"];
		const xtermInput = $("xterm-input") as HTMLTextAreaElement;
		xtermInput.focus();
		expect(document.activeElement).toBe(xtermInput);

		$("view-files-btn").click();
		await flush();
		for (const id of covered) expect($(id).hasAttribute("inert")).toBe(true);
		// Focus left the terminal; terminal-only toolbar controls are off.
		expect(document.activeElement).not.toBe(xtermInput);
		for (const id of ["font-size-btn", "terminal-search-btn", "terminal-search-input"]) {
			expect(($(id) as HTMLButtonElement).disabled).toBe(true);
		}
		// Layout untouched: inert is an attribute, not a display change.
		expect($("terminal-container").getAttribute("style")).toBe("display: block");

		mainState.focus.mockClear();
		$("view-terminal-btn").click();
		for (const id of covered) expect($(id).hasAttribute("inert")).toBe(false);
		for (const id of ["font-size-btn", "terminal-search-btn", "terminal-search-input"]) {
			expect(($(id) as HTMLButtonElement).disabled).toBe(false);
		}
		// Focus is handed back to the terminal after inert is lifted.
		expect(mainState.focus).toHaveBeenCalledTimes(1);
	});

	it("doesn't steal focus back to the terminal on mobile", async () => {
		mainState.mobile = true;
		try {
			selectSession("s1");
			$("view-files-btn").click();
			await flush();
			mainState.focus.mockClear();
			$("view-terminal-btn").click();
			expect(mainState.focus).not.toHaveBeenCalled();
		} finally {
			mainState.mobile = false;
		}
	});

	it("overlays Files without touching the terminal container or panes", async () => {
		selectSession("s1");
		const container = $("terminal-container");
		const pane = $("pane");
		const before = { style: container.getAttribute("style"), html: container.innerHTML };

		$("view-files-btn").click();
		await flush();
		expect($("files-view").hidden).toBe(false);
		expect(fv.isFilesViewActive()).toBe(true);

		$("view-terminal-btn").click();
		expect($("files-view").hidden).toBe(true);
		expect(container.getAttribute("style")).toBe(before.style);
		expect(container.innerHTML).toBe(before.html);
		expect(pane.isConnected).toBe(true);
		// Desktop hands focus back to the terminal.
		expect(mainState.focus).toHaveBeenCalled();
	});

	it("shows the view switch only while a session is active", () => {
		expect($("view-switch").hidden).toBe(true);
		selectSession("s1");
		expect($("view-switch").hidden).toBe(false);
	});

	it("forces Files for a stopped session; Terminal stays selectable and snaps back once it runs", async () => {
		mainState.currentTerminals = new Map();
		selectSession("s1", "stopped");
		await flush();
		expect(fv.isFilesViewActive()).toBe(true);
		// Selectable: the Terminal view shows the stopped state and a Start action.
		expect(($("view-terminal-btn") as HTMLButtonElement).disabled).toBe(false);
		expect(api.listWorkspaceDir).toHaveBeenCalledWith("s1", "", null);

		// Session started → terminal available again → snaps back.
		mainState.sessions = [{ sessionId: "s1", name: "s1", status: "running" }];
		vs.syncSessionViews();
		expect(($("view-terminal-btn") as HTMLButtonElement).disabled).toBe(false);
		expect(fv.isFilesViewActive()).toBe(false);
	});

	it("keeps a user-chosen Files view when the session state changes", async () => {
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		vs.syncSessionViews();
		expect(fv.isFilesViewActive()).toBe(true);
	});
});

describe("tree", () => {
	it("renders the root listing with restricted and symlink markers", async () => {
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		expect(rowFor("src")?.getAttribute("aria-expanded")).toBe("false");
		expect(rowFor(".env")?.classList.contains("restricted")).toBe(true);
		// Restricted dirs are not expandable.
		expect(rowFor(".st")?.hasAttribute("aria-expanded")).toBe(false);
		expect(rowFor("link")?.title).toContain("no se sigue");
	});

	it("expands folders lazily", async () => {
		api.listWorkspaceDir.mockImplementation(async (_sid: string, p: string) =>
			p === ""
				? ROOT_LISTING
				: { path: "src", truncated: false, entries: [entry("index.ts", "file")] },
		);
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		rowFor("src")?.click();
		await flush();
		expect(api.listWorkspaceDir).toHaveBeenCalledWith("s1", "src", null);
		expect(rowFor("src")?.getAttribute("aria-expanded")).toBe("true");
		expect(rowFor("src/index.ts")).toBeDefined();
	});

	it("shows an error state with retry when listing fails", async () => {
		api.listWorkspaceDir.mockRejectedValueOnce(new api.WorkspaceFsError("boom", 500));
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		// In Spanish on screen; the raw message only in the tooltip (#907 mejora 4).
		expect($("files-tree").textContent).toContain("El servidor respondió con un error (500).");
		expect($("files-tree").textContent).not.toContain("boom");
		expect($("files-tree").querySelector(".state-card")?.getAttribute("title")).toContain("boom");
		const retry = [...$("files-tree").querySelectorAll("button")].find(
			(b) => b.textContent === "Reintentar",
		);
		retry?.click();
		await flush();
		expect(rowFor("README.md")).toBeDefined();
	});

	it("shows an empty state for an empty workspace", async () => {
		api.listWorkspaceDir.mockResolvedValue({ path: "", truncated: false, entries: [] });
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		expect($("files-tree").textContent).toContain("vacío");
	});

	it("never requests a preview for restricted entries", async () => {
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		rowFor(".env")?.click();
		await flush();
		expect(api.previewWorkspaceFile).not.toHaveBeenCalled();
		expect($("files-preview").textContent).toContain("restringid");
	});

	it("drops the previous session's tree on session switch", async () => {
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		api.listWorkspaceDir.mockResolvedValue({
			path: "",
			truncated: false,
			entries: [entry("other.txt", "file")],
		});
		selectSession("s2");
		await flush();
		expect(api.listWorkspaceDir).toHaveBeenLastCalledWith("s2", "", null);
		expect(rowFor("README.md")).toBeUndefined();
		expect(rowFor("other.txt")).toBeDefined();
	});

	it("hides and clears everything when the session goes away (logout)", async () => {
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		mainState.activeSessionId = null;
		mainState.sessions = [];
		vs.syncSessionViews();
		expect($("files-view").hidden).toBe(true);
		// Re-entering for a new session refetches rather than reusing.
		selectSession("s3");
		$("view-files-btn").click();
		await flush();
		expect(api.listWorkspaceDir).toHaveBeenLastCalledWith("s3", "", null);
	});
});

describe("preview", () => {
	async function openFile(path: string, preview: unknown) {
		api.previewWorkspaceFile.mockResolvedValue(preview);
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		rowFor(path)?.click();
		await flush();
	}

	const meta = { size: 10, mtime: "2026-01-01T00:00:00.000Z" };

	it("renders Markdown safely and toggles to source", async () => {
		await openFile("README.md", {
			kind: "text",
			path: "README.md",
			name: "README.md",
			...meta,
			content: "# Title\n\n<script>alert(1)</script>",
			truncated: false,
		});
		const previewEl = $("files-preview");
		expect(previewEl.querySelector("h1")?.textContent).toBe("Title");
		expect(previewEl.querySelector("script")).toBeNull();
		const source = [...previewEl.querySelectorAll("button")].find(
			(b) => b.textContent === "Fuente",
		);
		source?.click();
		expect(previewEl.querySelector("h1")).toBeNull();
		expect(previewEl.querySelector(".files-code-body")?.textContent).toContain("# Title");
		// Restore the default for later tests (mode persists per page load).
		[...previewEl.querySelectorAll("button")]
			.find((b) => b.textContent === "Vista previa")
			?.click();
		// Breadcrumbs reflect the selection.
		expect($("files-breadcrumbs").textContent).toBe("workspace/README.md");
	});

	it("flags truncated previews", async () => {
		await openFile("README.md", {
			kind: "text",
			path: "README.md",
			name: "README.md",
			...meta,
			content: "x",
			truncated: true,
		});
		expect($("files-preview").querySelector(".files-banner")).not.toBeNull();
	});

	it("offers download instead of rendering binaries", async () => {
		api.downloadSessionFile.mockResolvedValue({ blob: new Blob(["x"]), filename: "blob.bin" });
		await openFile("blob.bin", {
			kind: "binary",
			path: "blob.bin",
			name: "blob.bin",
			...meta,
			reason: "binary",
		});
		const previewEl = $("files-preview");
		expect(previewEl.textContent).toContain("binario");
		[...previewEl.querySelectorAll("button")]
			.find((b) => b.textContent === "Descargar el archivo")
			?.click();
		await flush();
		expect(api.downloadSessionFile).toHaveBeenCalledWith("s1", "blob.bin", null);
		expect(saveBlob).toHaveBeenCalled();
	});

	it("aborts a superseded preview request", async () => {
		const signals: AbortSignal[] = [];
		api.previewWorkspaceFile.mockImplementation(
			(_sid: string, _p: string, signal: AbortSignal) =>
				new Promise((_resolve, reject) => {
					signals.push(signal);
					signal.addEventListener("abort", () => reject(new Error("aborted")));
				}),
		);
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		rowFor("README.md")?.click();
		await flush();
		rowFor("blob.bin")?.click();
		await flush();
		expect(signals).toHaveLength(2);
		expect(signals[0]?.aborted).toBe(true);
		expect(signals[1]?.aborted).toBe(false);
		// Selecting a folder aborts the in-flight one too.
		rowFor("src")?.click();
		expect(signals[1]?.aborted).toBe(true);
	});

	it("shows very large Markdown as source instead of rendering it", async () => {
		await openFile("README.md", {
			kind: "text",
			path: "README.md",
			name: "README.md",
			...meta,
			content: `# Big\n\n${"word ".repeat(60_000)}`,
			truncated: false,
		});
		const previewEl = $("files-preview");
		expect(previewEl.querySelector("h1")).toBeNull();
		expect(previewEl.textContent).toContain("Demasiado grande para mostrarlo como Markdown");
		expect(
			[...previewEl.querySelectorAll("button")].some((b) => b.textContent === "Vista previa"),
		).toBe(false);
		expect(previewEl.querySelector(".files-code-body")?.textContent).toContain("# Big");
	});

	it("explains a 403 from the server as restricted", async () => {
		api.previewWorkspaceFile.mockRejectedValue(new api.WorkspaceFsError("nope", 403));
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		rowFor("README.md")?.click();
		await flush();
		expect($("files-preview").textContent).toContain("restringid");
	});
});

describe("editing (#895)", () => {
	const meta = { size: 10, mtime: "2026-01-01T00:00:00.000Z" };
	const H1 = "a".repeat(64);
	const H2 = "b".repeat(64);
	const text = (content: string, extra: Record<string, unknown> = {}) => ({
		kind: "text",
		path: "README.md",
		name: "README.md",
		...meta,
		content,
		truncated: false,
		sha256: H1,
		...extra,
	});
	const btn = (label: string) =>
		[...$("files-preview").querySelectorAll<HTMLButtonElement>("button")].find((b) =>
			b.textContent?.includes(label),
		);
	const metaText = () => $("files-preview").querySelector(".files-preview-meta")?.textContent;

	async function openReadme(preview: unknown, status = "running") {
		api.previewWorkspaceFile.mockResolvedValue(preview);
		selectSession("s1", status);
		$("view-files-btn").click();
		await flush();
		rowFor("README.md")?.click();
		await flush();
	}

	async function view() {
		const { EditorView } = await import("@codemirror/view");
		const dom = $("files-preview").querySelector(".cm-editor") as HTMLElement;
		const v = EditorView.findFromDOM(dom);
		if (!v) throw new Error("no editor");
		return v;
	}

	// CodeMirror is a real dynamic import: its first load takes as long as the
	// machine needs (it once outran a fixed count of flushes on a busy CI), so
	// wait for the editor itself rather than for a number of ticks.
	async function editorShown() {
		await vi.waitFor(() => expect($("files-preview").querySelector(".cm-editor")).not.toBeNull(), {
			timeout: 5000,
		});
	}

	async function startEditing(preview: unknown) {
		await openReadme(preview);
		btn("Editar")?.click();
		await editorShown();
	}

	// Take every editor off the page so none outlives its test (its listeners
	// and pending work would land in the next one).
	afterEach(async () => {
		const { EditorView } = await import("@codemirror/view");
		for (const dom of document.querySelectorAll<HTMLElement>(".cm-editor")) {
			EditorView.findFromDOM(dom)?.destroy();
		}
	});

	beforeEach(() => {
		api.writeWorkspaceFile.mockReset();
		api.startSession.mockReset();
		confirmDialog.mockReset().mockResolvedValue(true);
	});

	it("offers «Editar» only for a whole text file with a hash", async () => {
		await openReadme(text("x", { sha256: undefined }));
		expect(btn("Editar")).toBeUndefined();
		fe.resetDraftsForTest();
		mainState.activeSessionId = null;
		vs.syncSessionViews();
		await openReadme(text("x", { truncated: true }));
		expect(btn("Editar")).toBeUndefined();
		mainState.activeSessionId = null;
		vs.syncSessionViews();
		await openReadme(text("x"));
		expect(btn("Editar")).toBeDefined();
	});

	it("re-reads the file, edits, marks it unsaved and saves with its hash", async () => {
		await startEditing(text("hello\n"));
		// «Editar» read the file again (open + edit = 2 reads).
		expect(api.previewWorkspaceFile).toHaveBeenCalledTimes(2);
		expect(metaText()).toBe("Editando");
		const v = await view();
		v.dispatch({ changes: { from: 5, insert: " world" } });
		expect(metaText()).toBe("Sin guardar");
		expect(rowFor("README.md")?.querySelector(".files-row-dirty")).not.toBeNull();
		expect($("files-drafts-btn").hidden).toBe(false);
		api.writeWorkspaceFile.mockResolvedValue({
			path: "README.md",
			sha256: H2,
			size: 13,
			mtime: meta.mtime,
		});
		btn("Guardar")?.click();
		await flush();
		expect(api.writeWorkspaceFile).toHaveBeenCalledWith(
			"s1",
			"README.md",
			"hello world\n",
			H1,
			null,
		);
		expect(metaText()).toMatch(/^Guardado /);
		expect(rowFor("README.md")?.querySelector(".files-row-dirty")).toBeNull();
		expect($("files-drafts-btn").hidden).toBe(true);
		// The next save starts from the saved version.
		v.dispatch({ changes: { from: 0, insert: "¡" } });
		btn("Guardar")?.click();
		await flush();
		expect(api.writeWorkspaceFile.mock.calls[1]?.[3]).toBe(H2);
	});

	it("keeps CRLF line ends and the BOM", async () => {
		await startEditing(text("a\r\nb\r\n", { bom: true }));
		const v = await view();
		v.dispatch({ changes: { from: v.state.doc.length, insert: "c" } });
		api.writeWorkspaceFile.mockResolvedValue({ path: "README.md", sha256: H2, size: 1, mtime: "" });
		$("files-preview")
			.querySelector(".cm-content")
			?.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
		await flush();
		expect(api.writeWorkspaceFile.mock.calls[0]?.[2]).toBe("﻿a\r\nb\r\nc");
	});

	it("shows the conflict on 409 stale and overwrites with the disk's hash", async () => {
		await startEditing(text("one\n"));
		const v = await view();
		v.dispatch({ changes: { from: 0, insert: "mine " } });
		api.writeWorkspaceFile.mockRejectedValueOnce(
			new api.WorkspaceFsError("stale", 409, "stale", H2),
		);
		btn("Guardar")?.click();
		await flush();
		const panel = $("files-preview").querySelector(".files-edit-panel") as HTMLElement;
		expect(panel.getAttribute("role")).toBe("alert");
		expect(panel.textContent).toContain("cambió desde que lo abriste");
		// The buffer is intact.
		expect((await view()).state.doc.toString()).toBe("mine one\n");
		api.writeWorkspaceFile.mockResolvedValueOnce({
			path: "README.md",
			sha256: "c".repeat(64),
			size: 1,
			mtime: "",
		});
		btn("Sobrescribir")?.click();
		await flush();
		expect(confirmDialog).toHaveBeenCalled();
		expect(api.writeWorkspaceFile.mock.calls[1]?.[3]).toBe(H2);
		expect($("files-preview").querySelector(".files-edit-panel")?.hasAttribute("hidden")).toBe(
			true,
		);
	});

	it("never loses the buffer: a failed save keeps it and offers a retry", async () => {
		await startEditing(text("x\n"));
		(await view()).dispatch({ changes: { from: 0, insert: "y" } });
		api.writeWorkspaceFile.mockRejectedValueOnce(
			new api.WorkspaceFsError("boom", 502, "write-failed"),
		);
		btn("Guardar")?.click();
		await flush();
		expect($("files-preview").textContent).toContain("No se pudo guardar. Tus cambios siguen acá.");
		expect((await view()).state.doc.toString()).toBe("yx\n");
		expect(btn("Reintentar")).toBeDefined();
	});

	it("keeps a draft when leaving the file and flags a disk change on return", async () => {
		await startEditing(text("v1\n"));
		(await view()).dispatch({ changes: { from: 0, insert: "draft " } });
		api.previewWorkspaceFile.mockResolvedValue(text("other", { path: "blob.bin", sha256: H1 }));
		rowFor("blob.bin")?.click();
		await flush();
		expect($("files-preview").querySelector(".cm-editor")).toBeNull();
		expect(rowFor("README.md")?.querySelector(".files-row-dirty")).not.toBeNull();
		// Meanwhile an agent changed README.md.
		api.previewWorkspaceFile.mockResolvedValue(text("v2\n", { sha256: H2 }));
		rowFor("README.md")?.click();
		await flush();
		expect((await view()).state.doc.toString()).toBe("draft v1\n");
		expect($("files-preview").querySelector(".files-edit-panel")?.textContent).toContain(
			"cambió desde que lo abriste",
		);
	});

	it("a draft whose file vanished stays on screen, with «ya no existe» and «Copiar lo mío»", async () => {
		await startEditing(text("v1\n"));
		(await view()).dispatch({ changes: { from: 0, insert: "mine " } });
		api.previewWorkspaceFile.mockResolvedValue(text("other", { path: "blob.bin" }));
		rowFor("blob.bin")?.click();
		await flush();
		// Meanwhile an agent moved README.md away.
		api.previewWorkspaceFile.mockRejectedValue(new api.WorkspaceFsError("gone", 404));
		rowFor("README.md")?.click();
		await flush();
		expect((await view()).state.doc.toString()).toBe("mine v1\n");
		const panel = $("files-preview").querySelector(".files-edit-panel");
		expect(panel?.textContent).toContain("ya no existe en el disco");
		expect(btn("Copiar lo mío")).toBeDefined();
	});

	it("after «Sobrescribir» from the comparison, the editor comes back", async () => {
		await startEditing(text("one\n"));
		(await view()).dispatch({ changes: { from: 0, insert: "mine " } });
		api.writeWorkspaceFile.mockRejectedValueOnce(
			new api.WorkspaceFsError("stale", 409, "stale", H2),
		);
		btn("Guardar")?.click();
		await flush();
		api.previewWorkspaceFile.mockResolvedValue(text("disk\n", { sha256: H2 }));
		btn("Ver lo que cambió")?.click();
		for (let i = 0; i < 10 && !$("files-preview").querySelector(".files-edit-merge"); i++)
			await flush();
		expect($("files-preview").querySelector(".files-edit-merge")).not.toBeNull();
		api.writeWorkspaceFile.mockResolvedValueOnce({
			path: "README.md",
			sha256: "c".repeat(64),
			size: 1,
			mtime: "",
		});
		btn("Sobrescribir")?.click();
		await flush();
		expect(api.writeWorkspaceFile.mock.calls[1]?.[3]).toBe(H2);
		expect($("files-preview").querySelector(".files-edit-merge")).toBeNull();
		expect($("files-preview").querySelector(".files-edit-body .cm-editor")).not.toBeNull();
	});

	it("drops a draft without changes when leaving", async () => {
		await startEditing(text("v1\n"));
		api.previewWorkspaceFile.mockResolvedValue(text("other", { path: "blob.bin" }));
		rowFor("blob.bin")?.click();
		await flush();
		api.previewWorkspaceFile.mockResolvedValue(text("v1\n"));
		rowFor("README.md")?.click();
		await flush();
		expect($("files-preview").querySelector(".cm-editor")).toBeNull();
		expect(btn("Editar")).toBeDefined();
	});

	it("asks before cancelling with changes", async () => {
		await startEditing(text("v1\n"));
		(await view()).dispatch({ changes: { from: 0, insert: "x" } });
		confirmDialog.mockResolvedValueOnce(false);
		btn("Cancelar")?.click();
		await flush();
		expect($("files-preview").querySelector(".cm-editor")).not.toBeNull();
		btn("Cancelar")?.click();
		await flush();
		expect(confirmDialog).toHaveBeenCalledTimes(2);
		expect($("files-preview").querySelector(".cm-editor")).toBeNull();
	});

	it("on a stopped session shows «Poner en marcha» and continues once it runs", async () => {
		await openReadme(text("v1\n"), "stopped");
		btn("Editar")?.click();
		await flush();
		const strip = $("files-strip");
		expect(strip.hidden).toBe(false);
		expect(strip.textContent).toContain("detenida");
		api.startSession.mockResolvedValue({});
		[...strip.querySelectorAll("button")].find((b) => b.textContent === "Poner en marcha")?.click();
		await flush();
		expect(api.startSession).toHaveBeenCalledWith("s1");
		expect(refreshSessions).toHaveBeenCalled();
		// The poll reports it running: the edit continues by itself.
		mainState.sessions = [{ sessionId: "s1", name: "s1", status: "running" }];
		vs.syncSessionViews();
		await editorShown();
		expect(strip.hidden).toBe(true);
		expect($("files-preview").querySelector(".cm-editor")).not.toBeNull();
	});

	it("an unanswered save reads the file back: same hash as sent ⇒ saved", async () => {
		await startEditing(text("v1\n"));
		(await view()).dispatch({ changes: { from: 0, insert: "x" } });
		api.writeWorkspaceFile.mockRejectedValueOnce(new api.WorkspaceFsError("network", 0));
		const sent = "xv1\n";
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sent));
		const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
		api.previewWorkspaceFile.mockResolvedValue(text(sent, { sha256: hex }));
		btn("Guardar")?.click();
		for (let i = 0; i < 10; i++) await flush();
		expect(metaText()).toMatch(/^Guardado /);
	});
});

describe("tree actions (#895)", () => {
	it("validates a typed name: one component, never . or ..", async () => {
		const { nameProblem } = await import("./filesActions.js");
		expect(nameProblem("")).toBe("Escribí un nombre");
		expect(nameProblem("a/b")).toBe("Un nombre, sin /");
		expect(nameProblem(".")).toBe("Nombre no válido");
		expect(nameProblem("..")).toBe("Nombre no válido");
		expect(nameProblem(".env.local")).toBeNull();
	});

	it("gives every row a ⋯ out of the Tab order and the tree's structure", async () => {
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		const more = rowFor("README.md")?.nextElementSibling as HTMLElement;
		expect(more.classList.contains("files-row-more")).toBe(true);
		expect(more.tabIndex).toBe(-1);
		expect(more.getAttribute("aria-hidden")).toBe("true");
		expect(more.parentElement?.getAttribute("role")).toBe("none");
	});

	it("builds the container's path of the principal workspace", async () => {
		const { containerPath } = await import("./filesActions.js");
		selectSession("s1");
		expect(containerPath("src/app.ts")).toBe("/home/developer/workspace/src/app.ts");
		expect(containerPath("")).toBe("/home/developer/workspace");
	});
});

describe("search by name (#895)", () => {
	const type = (value: string) => {
		const input = $("files-search-input") as HTMLInputElement;
		input.value = value;
		input.dispatchEvent(new Event("input"));
	};
	const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

	it("searches from 2 characters, after a pause, and drops an older answer", async () => {
		selectSession("s1");
		$("view-files-btn").click();
		await flush();
		api.searchWorkspace.mockReset();
		type("a");
		await wait(350);
		expect(api.searchWorkspace).not.toHaveBeenCalled();
		let first: (v: unknown) => void = () => {};
		api.searchWorkspace
			.mockImplementationOnce(() => new Promise((r) => (first = r)))
			.mockResolvedValueOnce({
				results: [{ path: "src/auth.ts", type: "file" }],
				truncated: false,
			});
		type("au");
		await wait(350);
		type("aut");
		await wait(350);
		// The older query answers last: ignored.
		first({ results: [{ path: "README.md", type: "file" }], truncated: false });
		await flush();
		const rows = [...$("files-results").querySelectorAll(".files-result")];
		expect(rows.map((r) => (r as HTMLElement).dataset.path)).toEqual(["src/auth.ts"]);
		expect($("files-results").querySelector("b")?.textContent).toBe("aut");
		expect($("files-tree").hidden).toBe(true);
		// Escape: the tree as it was.
		($("files-search-input") as HTMLInputElement).dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
		);
		expect($("files-tree").hidden).toBe(false);
		expect($("files-results").hidden).toBe(true);
	});
});

describe("upload into a folder (#895)", () => {
	it("keeps both under the first free «name (n).ext»", async () => {
		const { keepBothName } = await import("./filesUpload.js");
		expect(keepBothName("logo.png", new Set(["logo.png"]))).toBe("logo (1).png");
		expect(keepBothName("logo.png", new Set(["logo.png", "logo (1).png"]))).toBe("logo (2).png");
		expect(keepBothName("Makefile", new Set(["Makefile"]))).toBe("Makefile (1)");
		expect(keepBothName(".bashrc", new Set([".bashrc"]))).toBe(".bashrc (1)");
	});
});

describe("«Mover a…» destinations (#895 fase 2)", () => {
	const it_ = (path: string, type = "file") => ({
		path,
		entry: { name: path.split("/").pop()!, type, size: 1, mtime: null, restricted: false } as never,
	});

	it("refuses a folder into itself or below it, and where everything already is", async () => {
		const { destProblem } = await import("./filesMove.js");
		expect(destProblem("src", [it_("src", "dir")])).toBe(
			"No se puede mover una carpeta dentro de sí misma",
		);
		expect(destProblem("src/lib", [it_("src", "dir")])).toBe(
			"No se puede mover una carpeta dentro de sí misma",
		);
		expect(destProblem("srcx", [it_("src", "dir")])).toBeNull();
		expect(destProblem("", [it_("a.ts"), it_("b.ts")])).toBe("Ya está acá");
		// Several from different folders: none is «already here» for all.
		expect(destProblem("", [it_("a.ts"), it_("src/b.ts")])).toBeNull();
	});
});

describe("a batch's reasons in words (#895 fase 2)", () => {
	it("says every backend reason, and «No se pudo» for an unknown one", async () => {
		const { reasonText } = await import("./filesSelect.js");
		expect(reasonText("exists")).toBe("Ya existe en el destino");
		expect(reasonText("restricted")).toBe("Ruta protegida");
		expect(reasonText("outside-workspace")).toBe("Ruta protegida");
		expect(reasonText("into-self")).toBe("No se puede mover una carpeta dentro de sí misma");
		expect(reasonText("contains-protected")).toBe(
			"Contiene .git o .st: se borra desde el Terminal",
		);
		expect(reasonText("draft")).toBe("Tiene cambios sin guardar");
		expect(reasonText("not-found")).toBe("Ya no existe (¿lo movió o borró un agente?)");
		expect(reasonText("failed")).toBe("No se pudo");
	});
});

describe("git marks (#895 fase 2, design §3)", () => {
	const change = (area: string, status: string, path: string) =>
		({
			area,
			status,
			xy: "",
			path,
			oldPath: null,
			additions: 1,
			deletions: 0,
			binary: false,
			restricted: false,
		}) as never;
	const status = (changes: unknown[], root = "") =>
		({
			repo: true,
			root,
			truncated: false,
			branch: "main",
			detached: false,
			head: null,
			upstream: null,
			ahead: null,
			behind: null,
			changes,
		}) as never;

	it("one letter per file by priority; folders get • or ! for anything below; deletions only mark folders", async () => {
		const { marksOf } = await import("./filesGit.js");
		const m = marksOf(
			status([
				change("staged", "A", "src/new.ts"),
				change("unstaged", "M", "src/new.ts"),
				change("untracked", "?", "notes.md"),
				change("staged", "D", "old/gone.ts"),
				change("conflict", "U", "lib/deep/x.ts"),
				change("staged", "R", "src/renamed.ts"),
			]),
		);
		expect(m.files.get("src/new.ts")).toEqual({
			letter: "M",
			word: "modificado",
			area: "unstaged",
		});
		expect(m.files.get("notes.md")?.letter).toBe("U");
		expect(m.files.get("src/renamed.ts")?.letter).toBe("M");
		expect(m.files.get("lib/deep/x.ts")).toEqual({
			letter: "!",
			word: "en conflicto",
			area: "conflict",
		});
		expect(m.files.has("old/gone.ts")).toBe(false);
		expect(m.folders.get("old")).toBe("•");
		expect(m.folders.get("src")).toBe("•");
		expect(m.folders.get("lib")).toBe("!");
		expect(m.folders.get("lib/deep")).toBe("!");
	});

	it("marks nothing for a nested repository or a non-repository", async () => {
		const { marksOf } = await import("./filesGit.js");
		expect(marksOf(status([change("unstaged", "M", "a.ts")], "sub")).files.size).toBe(0);
		expect(marksOf({ repo: false, candidates: [] } as never).files.size).toBe(0);
	});
});
