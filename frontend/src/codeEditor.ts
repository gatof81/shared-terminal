/**
 * codeEditor.ts — Files' editor (#895): CodeMirror 6, loaded only when the
 * person presses «Editar» (`import("./codeEditor.js")` in editorHost.ts), so
 * the initial chunk does not grow. Nothing else may import this module
 * statically.
 *
 * Not an IDE: line numbers, the language's highlighting (each language its
 * own lazy chunk via @codemirror/language-data), undo, Ctrl/⌘+S. Colours
 * come from the app's tokens through classHighlighter's `tok-*` classes
 * (styles/files.css), so the editor and the read-only view look the same.
 */

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
	bracketMatching,
	indentOnInput,
	LanguageDescription,
	syntaxHighlighting,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { unifiedMergeView } from "@codemirror/merge";
import {
	Compartment,
	EditorState,
	type Extension,
	type StateEffect,
	type Text,
} from "@codemirror/state";
import {
	drawSelection,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
} from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";

export interface EditorOptions {
	/** The file's name: picks the language. */
	filename: string;
	/** Keep the file's CRLF line ends on save (see `lineSeparator` below). */
	crlf: boolean;
	/** Wrap long lines (a phone: no sideways scrolling to read a line). */
	wrap: boolean;
	onChange: () => void;
	onSave: () => void;
}

/** CRLF if the file has any; LF otherwise. */
export function detectCrlf(text: string): boolean {
	return text.includes("\r\n");
}

const theme = EditorView.theme(
	{
		"&": {
			height: "100%",
			color: "var(--c-text)",
			backgroundColor: "var(--c-bg)",
			fontSize: "var(--fs-m)",
		},
		".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.5" },
		".cm-content": { caretColor: "var(--c-accent)" },
		".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--c-accent)" },
		"&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
			backgroundColor: "var(--c-selection)",
		},
		".cm-gutters": {
			backgroundColor: "var(--c-bg)",
			color: "var(--c-muted)",
			borderRight: "1px solid var(--c-border-soft)",
		},
		".cm-activeLine": { backgroundColor: "rgba(var(--c-accent-rgb), 0.06)" },
		".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--c-text-2)" },
		"&.cm-focused": { outline: "none" },
		".cm-matchingBracket": { backgroundColor: "rgba(var(--c-accent-rgb), 0.2)" },
	},
	{ dark: true },
);

function baseExtensions(opts: { crlf: boolean; readOnly: boolean; wrap: boolean }): Extension[] {
	return [
		lineNumbers(),
		highlightActiveLineGutter(),
		drawSelection(),
		highlightActiveLine(),
		bracketMatching(),
		syntaxHighlighting(classHighlighter),
		theme,
		// The phone must not zoom or "correct" code: 16 px comes from CSS
		// (files.css), these from the content element's attributes.
		EditorView.contentAttributes.of({
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			"aria-label": "Contenido del archivo",
		}),
		// CodeMirror splits on any line end and joins with this one: a CRLF
		// file stays CRLF (#895 «el editor conserva CRLF y BOM»). A file that
		// mixes both comes out all CRLF — accepted.
		...(opts.crlf ? [EditorState.lineSeparator.of("\r\n")] : []),
		...(opts.wrap ? [EditorView.lineWrapping] : []),
		...(opts.readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
	];
}

/** Load the language for `filename` (its own chunk) into `compartment`. */
function loadLanguage(
	filename: string,
	compartment: Compartment,
	apply: (effect: StateEffect<unknown>) => void,
): void {
	const desc = LanguageDescription.matchFilename(languages, filename);
	if (!desc) return;
	desc.load().then(
		(support) => apply(compartment.reconfigure(support)),
		() => {}, // no highlighting is still an editor
	);
}

/**
 * One file's editor. Its state outlives the view: `unmount()` keeps the
 * buffer and its undo history (a draft, filesEdit.ts) and `mount()` shows
 * them again — leaving Files or opening another file loses nothing.
 */
export class CodeEditor {
	private view: EditorView | null = null;
	private state: EditorState;
	/** The text on disk the buffer is compared against («Sin guardar»). */
	private original: Text;
	private readonly language = new Compartment();

	constructor(text: string, opts: EditorOptions) {
		this.state = EditorState.create({
			doc: text,
			extensions: [
				history(),
				indentOnInput(),
				keymap.of([
					{
						key: "Mod-s",
						preventDefault: true,
						run: () => {
							opts.onSave();
							return true;
						},
					},
					...defaultKeymap,
					...historyKeymap,
					indentWithTab,
				]),
				this.language.of([]),
				baseExtensions({ crlf: opts.crlf, readOnly: false, wrap: opts.wrap }),
				EditorView.updateListener.of((u) => {
					if (u.docChanged) opts.onChange();
				}),
			],
		});
		this.original = this.state.doc;
		loadLanguage(opts.filename, this.language, (effect) => {
			const spec = { effects: effect };
			if (this.view) this.view.dispatch(spec);
			else this.state = this.state.update(spec).state;
		});
	}

	private get current(): EditorState {
		return this.view?.state ?? this.state;
	}

	mount(parent: HTMLElement): void {
		if (this.view) {
			parent.appendChild(this.view.dom);
			return;
		}
		this.view = new EditorView({ state: this.state, parent });
	}

	unmount(): void {
		if (!this.view) return;
		this.state = this.view.state;
		this.view.destroy();
		this.view = null;
	}

	get mounted(): boolean {
		return this.view !== null;
	}

	focus(): void {
		this.view?.focus();
	}

	/** The buffer, with the file's own line ends. */
	text(): string {
		// sliceDoc, not doc.toString(): only the state joins lines with its
		// lineSeparator (CRLF for a CRLF file); Text always uses "\n".
		return this.current.sliceDoc();
	}

	/** Characters (UTF-16 units) in the buffer: a cheap bound for the size check. */
	get length(): number {
		return this.current.doc.length;
	}

	dirty(): boolean {
		return !this.current.doc.eq(this.original);
	}

	/** The buffer as it is now (immutable): what a save sends. */
	snapshot(): Text {
		return this.current.doc;
	}

	/** `doc` (a snapshot) is what the file holds now: changes typed since stay «Sin guardar». */
	markSaved(doc: Text): void {
		this.original = doc;
	}
}

/**
 * «Ver lo que cambió»: the person's buffer, read-only, with what differs
 * from the version on disk marked inline (deleted lines from the disk,
 * inserted ones from the buffer).
 */
export function mountMergeView(
	parent: HTMLElement,
	opts: { disk: string; mine: string; filename: string; crlf: boolean; wrap: boolean },
): { destroy: () => void } {
	const language = new Compartment();
	const view = new EditorView({
		parent,
		state: EditorState.create({
			doc: opts.mine,
			extensions: [
				language.of([]),
				baseExtensions({ crlf: opts.crlf, readOnly: true, wrap: opts.wrap }),
				unifiedMergeView({ original: opts.disk, mergeControls: false, gutter: true }),
			],
		}),
	});
	loadLanguage(opts.filename, language, (effect) => view.dispatch({ effects: effect }));
	return { destroy: () => view.destroy() };
}
