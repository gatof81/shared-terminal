// managerProfileSection.ts — «Perfil», the first section of the Manager's
// Ajustes (8B.1-a, ux-8b1a-detalle §1): its name, colour, style, detail,
// initiative, instructions and time zone, and «¿Lo llamamos …?» above it.
//
// Saved per field, as CMP-16: each field has its «Guardar», shown only while
// its value differs from the saved one, and never saves on `change` (the
// arrows walk a radiogroup and would save each step). While it saves, the
// field and its button wait (STA-13); a failure puts the saved value back and
// says why under the field (`role="alert"` only for the failure that just
// happened); a save that lands says «Guardado · rige desde su próximo
// mensaje» until the field changes again.
//
// Built once per visit and changed in place: the page around it repaints on
// every live update (managerPages.ts), and a rebuilt input would lose what
// the person is typing and its caret.

import { saveErrorText } from "./acpModel.js";
import { acpAgentsList } from "./acpStatusFeed.js";
import { type AcpManagerProfile, acpManagerProfile, acpSetManagerProfile } from "./api.js";
import {
	CRITICAL_PROMISE,
	DETAIL_OPTIONS,
	INITIATIVE_OPTIONS,
	INSTRUCTIONS_HELP,
	INSTRUCTIONS_PLACEHOLDER,
	instructionsRoom,
	MANAGER_PALETTE,
	NAME_HELP,
	nameError,
	nameKey,
	nameProblem,
	offerName,
	PROFILE_SAVED,
	STYLE_OPTIONS,
	timezoneLine,
	utf8Bytes,
} from "./managerWords.js";
import {
	DEFAULT_MANAGER_NAME,
	managerProfileSupported,
	managerRef,
	nameInitial,
	setManagerIdentity,
	setManagerProfileSupported,
} from "./personalSpace.js";
import { sessions } from "./sessionState.js";
import { button, el, errorState, segmentedKeys, setPressed, stateBox } from "./ui.js";

type Field =
	| "displayName"
	| "hue"
	| "style"
	| "detail"
	| "initiative"
	| "instructions"
	| "timezone";
type Value = string | number;

let profile: AcpManagerProfile | null = null;
let load: "loading" | "ready" | "error" = "loading";
let readGen = 0;
let seq = 0;

/** The element managerPages.ts puts first in Ajustes: the same node across its repaints. */
const box = el("div", "mp-profile-box");

/** A visit to Ajustes: the profile is read again (another device may have changed it). */
export function openProfile(): HTMLElement {
	// A backend of 8B (before its deploy) has no profile: no section at all.
	if (managerProfileSupported() === false) box.replaceChildren();
	else void readProfile();
	return box;
}

async function readProfile(): Promise<void> {
	const g = ++readGen;
	if (!profile) {
		load = "loading";
		paintState();
	}
	try {
		const p = await acpManagerProfile();
		if (g !== readGen) return;
		profile = p;
		load = "ready";
		build();
	} catch (err) {
		if (g !== readGen) return;
		// 404: the backend has no profile yet (8B). Not an error to show: the section goes.
		if ((err as { status?: number }).status === 404) {
			setManagerProfileSupported(false);
			profile = null;
			box.replaceChildren();
			return;
		}
		if (!profile) {
			load = "error";
			paintState();
		}
	}
}

function paintState(): void {
	if (load === "loading") box.replaceChildren(section(stateBox("loading", "Cargando…")));
	else if (load === "error")
		box.replaceChildren(
			section(
				errorState("No se pudo leer su perfil", "Probá de nuevo en un momento.", () => {
					void readProfile();
				}),
			),
		);
}

function section(...body: HTMLElement[]): HTMLElement {
	const s = el("section", "pset-section mp-profile");
	const h = el("h3", "pset-h", "Perfil");
	h.id = "mp-set-profile-h";
	s.setAttribute("aria-labelledby", h.id);
	s.append(h, ...body);
	return s;
}

/** The device's IANA zone. */
export function deviceZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
}

/** The person's other agents: a name must not pass for one of them. */
function otherAgents(): string[] {
	const m = managerRef();
	return (acpAgentsList() ?? []).filter((a) => a.name !== m?.name).map((a) => a.name);
}

// ── Saving a field ──────────────────────────────────────────────────────────

/** What each field does around a save: its controls, its value, its lines. */
interface FieldUi {
	/** The value on screen (what «Guardar» would send). */
	value(): Value;
	/** Puts a value on screen (the saved one, after a failure). */
	set(v: Value): void;
	controls: Array<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>;
	save: HTMLButtonElement;
	/** Under the field: «Guardado…» or the error. */
	said: HTMLElement;
	/** The control the error describes. */
	described: HTMLElement;
	/** May «Guardar» show (a value over the cap may not). */
	canSave?: () => boolean;
}

const fields = new Map<Field, FieldUi>();

function savedValue(f: Field): Value {
	return profile ? profile[f] : "";
}

/** The field changed on screen: «Guardar» while it differs; what was said goes. */
function changed(f: Field): void {
	const ui = fields.get(f);
	if (!ui) return;
	ui.save.hidden = ui.value() === savedValue(f) || (ui.canSave ? !ui.canSave() : false);
	say(f, "", false);
}

function say(f: Field, text: string, error: boolean, fresh = false): void {
	const ui = fields.get(f);
	if (!ui) return;
	ui.said.textContent = text;
	ui.said.hidden = text === "";
	ui.said.className = `mp-said${error ? " is-error" : " is-ok"}`;
	if (error && fresh) ui.said.setAttribute("role", "alert");
	else ui.said.removeAttribute("role");
	const ids = (ui.described.getAttribute("aria-describedby") ?? "")
		.split(" ")
		.filter((id) => id && id !== ui.said.id);
	if (error) ids.unshift(ui.said.id);
	if (ids.length) ui.described.setAttribute("aria-describedby", ids.join(" "));
	else ui.described.removeAttribute("aria-describedby");
	if (error) ui.described.setAttribute("aria-invalid", "true");
	else if (!ui.canSave || ui.canSave()) ui.described.removeAttribute("aria-invalid");
}

/**
 * One field's save. The first save of all (no profile saved yet) carries the
 * device's time zone (amendment R3); the answer is the whole profile, and the
 * name and colour change wherever the Manager shows at once.
 */
async function saveField(f: Field, value: Value): Promise<void> {
	const ui = fields.get(f);
	if (!ui || !profile) return;
	const patch: Record<string, Value> = { [f]: value };
	if (profile.updatedAt === null && f !== "timezone") patch.timezone = deviceZone();
	for (const c of ui.controls) c.disabled = true;
	ui.save.disabled = true;
	ui.save.setAttribute("aria-busy", "true");
	try {
		const p = await acpSetManagerProfile(patch as Partial<AcpManagerProfile>);
		landed(p);
		ui.set(p[f]);
		ui.save.hidden = true;
		say(f, PROFILE_SAVED, false);
	} catch (err) {
		ui.set(savedValue(f));
		ui.save.hidden = true;
		const e = err as { code?: string; body?: { agent?: string } };
		const text =
			f === "displayName" && e.code && /display-name/.test(e.code)
				? nameError(e.code, e.body?.agent, String(value))
				: saveErrorText("su perfil", err);
		say(f, text, true, true);
	} finally {
		for (const c of ui.controls) c.disabled = false;
		ui.save.disabled = false;
		ui.save.removeAttribute("aria-busy");
		repaintDerived();
	}
}

/** A save answered: the profile, and the Manager's name and colour everywhere. */
function landed(p: AcpManagerProfile): void {
	profile = p;
	setManagerIdentity(p);
	window.dispatchEvent(new CustomEvent("st:acp-agents"));
}

/** `act`: what «Guardar» does instead of saving the value as it is (the name checks it first). */
function saveButton(f: Field, label: string, act?: () => void): HTMLButtonElement {
	const b = button("Guardar", "btn sm primary mp-save", () => {
		if (act) return act();
		const ui = fields.get(f);
		if (ui) void saveField(f, ui.value());
	});
	b.setAttribute("aria-label", `Guardar ${label.toLowerCase()}`);
	b.hidden = true;
	return b;
}

function saidLine(): HTMLElement {
	const p = el("p", "mp-said");
	p.id = `mp-said-${++seq}`;
	p.hidden = true;
	return p;
}

function fieldBox(label: HTMLElement, ...body: HTMLElement[]): HTMLElement {
	const f = el("div", "mp-field");
	f.append(label, ...body);
	return f;
}

/**
 * A radiogroup (the colours, the styles): ←→↑↓ move the choice and the focus,
 * Space or a click choose. Choosing only changes the screen; «Guardar» saves.
 */
function radioGroup(
	group: HTMLElement,
	options: HTMLButtonElement[],
	onChoose: (i: number) => void,
): (i: number) => void {
	const check = (i: number) => {
		options.forEach((o, j) => {
			o.setAttribute("aria-checked", String(i === j));
			o.tabIndex = i === j ? 0 : -1;
		});
		// None chosen (a hue outside the palette): the first is the tab stop.
		if (i < 0 && options[0]) options[0].tabIndex = 0;
	};
	options.forEach((o, i) => {
		o.addEventListener("click", () => {
			check(i);
			onChoose(i);
		});
	});
	group.addEventListener("keydown", (e) => {
		const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
		if (!keys.includes(e.key)) return;
		const i = options.indexOf(document.activeElement as HTMLButtonElement);
		if (i < 0) return;
		e.preventDefault();
		const n = options.length;
		const to =
			e.key === "Home"
				? 0
				: e.key === "End"
					? n - 1
					: e.key === "ArrowRight" || e.key === "ArrowDown"
						? (i + 1) % n
						: (i + n - 1) % n;
		options[to]!.focus();
		options[to]!.click();
	});
	return check;
}

// ── The section ─────────────────────────────────────────────────────────────

/** Repainted on any save: the offer, the avatar preview, the zone line. */
let repaintDerived: () => void = () => {};

function build(): void {
	if (!profile) return;
	fields.clear();
	const p = profile;
	const body: HTMLElement[] = [];

	// Nombre: the avatar follows what is typed (a preview, not a save).
	const nameId = `mp-name-${++seq}`;
	const nameLabel = el("label", "mp-label", "Nombre");
	nameLabel.htmlFor = nameId;
	const name = el("input", "pset-input mp-input");
	name.id = nameId;
	name.type = "text";
	name.autocomplete = "off";
	name.value = p.displayName;
	const face = el("span", "acp-avatar mp-face");
	face.setAttribute("aria-hidden", "true");
	const nameHelp = el("p", "pset-help", NAME_HELP);
	nameHelp.id = `mp-name-help-${seq}`;
	name.setAttribute("aria-describedby", nameHelp.id);
	const nameSave = saveButton("displayName", "Nombre", () => saveName());
	const nameSaid = saidLine();
	const nameRow = el("div", "mp-row");
	nameRow.append(face, name, nameSave);
	fields.set("displayName", {
		value: () => name.value.normalize("NFC").trim(),
		set: (v) => {
			name.value = String(v);
		},
		controls: [name],
		save: nameSave,
		said: nameSaid,
		described: name,
	});
	const saveName = () => {
		if (nameSave.hidden) return;
		// The browser's checks first (§1.4): said, nothing sent.
		const problem = nameProblem(name.value, otherAgents());
		if (problem) {
			say("displayName", problem, true, true);
			return;
		}
		void saveField("displayName", name.value.normalize("NFC").trim());
	};
	name.addEventListener("input", () => {
		changed("displayName");
		paintFace();
	});
	name.addEventListener("keydown", (e) => {
		if (e.key === "Enter") {
			e.preventDefault();
			saveName();
		}
	});
	keepInView(name);
	body.push(fieldBox(nameLabel, nameRow, nameHelp, nameSaid));

	// Color: six circles with the initial; the chosen one's name under them.
	const colorLabel = el("span", "mp-label", "Color");
	colorLabel.id = `mp-color-label-${++seq}`;
	const swatches = el("div", "mp-swatches");
	swatches.setAttribute("role", "radiogroup");
	swatches.setAttribute("aria-labelledby", colorLabel.id);
	const sws = MANAGER_PALETTE.map((c) => {
		const b = el("button", "acp-avatar mp-swatch");
		b.type = "button";
		b.setAttribute("role", "radio");
		b.setAttribute("aria-label", c.name);
		b.style.setProperty("--acp-hue", String(c.hue));
		return b;
	});
	swatches.append(...sws);
	const colorName = el("p", "pset-help mp-color-name");
	let hue = p.hue;
	const colorSave = saveButton("hue", "Color");
	const colorSaid = saidLine();
	const checkColor = radioGroup(swatches, sws, (i) => {
		hue = MANAGER_PALETTE[i]!.hue;
		paintColor();
		changed("hue");
		paintFace();
	});
	fields.set("hue", {
		value: () => hue,
		set: (v) => {
			hue = Number(v);
			paintColor();
			paintFace();
		},
		controls: sws,
		save: colorSave,
		said: colorSaid,
		described: swatches,
	});
	const paintColor = () => {
		const i = MANAGER_PALETTE.findIndex((c) => c.hue === hue);
		checkColor(i);
		colorName.textContent = i >= 0 ? MANAGER_PALETTE[i]!.name : "";
	};
	const colorRow = el("div", "mp-row");
	colorRow.append(swatches, colorSave);
	body.push(fieldBox(colorLabel, colorRow, colorName, colorSaid));

	const paintFace = () => {
		const letter = nameInitial(name.value.trim() || DEFAULT_MANAGER_NAME);
		face.textContent = letter;
		face.style.setProperty("--acp-hue", String(hue));
		for (const s of sws) s.textContent = letter;
	};

	// Estilo: three cards with their phrase (the phrase is what is chosen).
	const styleLabel = el("span", "mp-label", "Estilo");
	styleLabel.id = `mp-style-label-${++seq}`;
	const cards = el("div", "mp-cards");
	cards.setAttribute("role", "radiogroup");
	cards.setAttribute("aria-labelledby", styleLabel.id);
	const cardEls = STYLE_OPTIONS.map((o) => {
		const b = el("button", "mp-card");
		b.type = "button";
		b.setAttribute("role", "radio");
		b.append(el("span", "mp-card-title", o.label), el("span", "mp-card-example", o.example));
		return b;
	});
	cards.append(...cardEls);
	let style: string = p.style;
	const styleSave = saveButton("style", "Estilo");
	const styleSaid = saidLine();
	const checkStyle = radioGroup(cards, cardEls, (i) => {
		style = STYLE_OPTIONS[i]!.id;
		changed("style");
	});
	fields.set("style", {
		value: () => style,
		set: (v) => {
			style = String(v);
			checkStyle(STYLE_OPTIONS.findIndex((o) => o.id === style));
		},
		controls: cardEls,
		save: styleSave,
		said: styleSaid,
		described: cards,
	});
	checkStyle(STYLE_OPTIONS.findIndex((o) => o.id === style));
	const styleFoot = el("div", "mp-row mp-row-end");
	styleFoot.append(styleSave);
	body.push(
		fieldBox(styleLabel, cards, styleFoot, styleSaid, el("p", "mp-promise", CRITICAL_PROMISE)),
	);

	// Detalle and Iniciativa: segmented (CMP-9, aria-pressed), the chosen one's help under it.
	body.push(segmentedField("detail", "Detalle", DETAIL_OPTIONS, p.detail, "mp-seg-detail"));
	body.push(
		segmentedField("initiative", "Iniciativa", INITIATIVE_OPTIONS, p.initiative, "mp-seg-ini"),
	);

	// Instrucciones: the room left in its bytes, never said as bytes (TYP-7).
	const instrId = `mp-instr-${++seq}`;
	const instrLabel = el("label", "mp-label", "Instrucciones");
	instrLabel.htmlFor = instrId;
	const instr = el("textarea", "pset-input mp-input mp-textarea");
	instr.id = instrId;
	instr.rows = 5;
	instr.placeholder = INSTRUCTIONS_PLACEHOLDER;
	instr.value = p.instructions;
	const room = el("span", "mp-room");
	room.id = `mp-room-${seq}`;
	const roomLine = el("p", "pset-help mp-room-line");
	roomLine.append(room, ` · ${INSTRUCTIONS_HELP}`);
	// Tied to the field, no live region: it would be announced at every key.
	instr.setAttribute("aria-describedby", room.id);
	const instrSave = saveButton("instructions", "Instrucciones");
	const instrSaid = saidLine();
	const over = () => instructionsRoom(utf8Bytes(instr.value)).over;
	fields.set("instructions", {
		value: () => instr.value,
		set: (v) => {
			instr.value = String(v);
			paintRoom();
		},
		controls: [instr],
		save: instrSave,
		said: instrSaid,
		described: instr,
		canSave: () => !over(),
	});
	const paintRoom = () => {
		const r = instructionsRoom(utf8Bytes(instr.value));
		room.textContent = r.text;
		room.classList.toggle("is-over", r.over);
		if (r.over) instr.setAttribute("aria-invalid", "true");
		else if (instrSaid.hidden || !instrSaid.classList.contains("is-error"))
			instr.removeAttribute("aria-invalid");
	};
	instr.addEventListener("input", () => {
		paintRoom();
		changed("instructions");
		grow(instr);
	});
	keepInView(instr);
	const instrFoot = el("div", "mp-row mp-row-end");
	instrFoot.append(roomLine, instrSave);
	body.push(fieldBox(instrLabel, instr, instrFoot, instrSaid));

	// Zona horaria: a line; a button only when the device is in another (R3).
	const zoneBox = el("div", "mp-field");
	const zoneSaid = saidLine();
	const zoneUse = button("", "btn sm mp-zone-use", () => {
		void saveField("timezone", deviceZone());
	});
	fields.set("timezone", {
		value: () => deviceZone(),
		set: () => {},
		controls: [],
		save: zoneUse,
		said: zoneSaid,
		described: zoneUse,
	});
	const paintZone = () => {
		if (!profile) return;
		const line = timezoneLine(profile.timezone, deviceZone());
		const text = el("p", "pset-help mp-zone");
		text.title = profile.timezone;
		text.append(line.text);
		zoneUse.hidden = line.use === null;
		if (line.use) {
			zoneUse.textContent = line.use;
			text.append(" ", zoneUse);
		}
		zoneBox.replaceChildren(text, zoneSaid);
	};
	body.push(zoneBox);

	repaintDerived = () => {
		paintZone();
		paintOffer();
	};
	box.replaceChildren(offer, section(...body));
	paintFace();
	paintColor();
	paintRoom();
	repaintDerived();
	requestAnimationFrame(() => grow(instr));
}

function segmentedField(
	f: "detail" | "initiative",
	label: string,
	options: ReadonlyArray<{ id: string; label: string; help: string }>,
	saved: string,
	cls: string,
): HTMLElement {
	const lab = el("span", "mp-label", label);
	lab.id = `mp-${f}-label-${++seq}`;
	const seg = el("div", `acp-inbox-tabs mp-seg ${cls}`);
	seg.setAttribute("role", "group");
	seg.setAttribute("aria-labelledby", lab.id);
	let value = saved;
	const help = el("p", "pset-help");
	const btns = options.map((o) => {
		const b = el("button", "acp-inbox-tab mp-seg-btn", o.label);
		b.type = "button";
		b.addEventListener("click", () => {
			value = o.id;
			paint();
			changed(f);
		});
		return b;
	});
	seg.append(...btns);
	segmentedKeys(seg);
	const paint = () => {
		btns.forEach((b, i) => {
			setPressed(b, options[i]!.id === value);
		});
		help.textContent = options.find((o) => o.id === value)?.help ?? "";
	};
	const save = saveButton(f, label);
	const said = saidLine();
	fields.set(f, {
		value: () => value,
		set: (v) => {
			value = String(v);
			paint();
		},
		controls: btns,
		save,
		said,
		described: seg,
	});
	paint();
	const row = el("div", "mp-row");
	row.append(seg, save);
	return fieldBox(lab, row, help, said);
}

// ── «¿Lo llamamos …?» (§1.3) ────────────────────────────────────────────────

const offer = el("div", "mp-offer");
offer.hidden = true;

/**
 * Only while no profile was ever saved and its session has a name of its own
 * that could be its name. Either answer saves the profile: once the row
 * exists the strip does not come back (no state of its own in the browser).
 */
function paintOffer(): void {
	const m = managerRef();
	const session = m ? sessions.find((s) => s.sessionId === m.sessionId)?.name : undefined;
	const name = session?.normalize("NFC").trim() ?? "";
	const show =
		profile !== null &&
		profile.updatedAt === null &&
		name !== "" &&
		// «manager» or «MANAGER» is the default name, not one of its own (nameKey, as the backend).
		nameKey(name) !== nameKey(DEFAULT_MANAGER_NAME) &&
		nameProblem(name, otherAgents()) === null;
	offer.hidden = !show;
	if (!show) {
		offer.replaceChildren();
		return;
	}
	const t = offerName(name);
	const text = el("p", "mp-offer-text");
	text.append(el("strong", undefined, t.title), " ", el("span", "mp-offer-why", t.why));
	const said = el("p", "mp-said is-error");
	said.hidden = true;
	const choose = (displayName: string) => {
		use.disabled = keep.disabled = true;
		void acpSetManagerProfile({ displayName, timezone: deviceZone() })
			.then((p) => {
				landed(p);
				fields.get("displayName")?.set(p.displayName);
				repaintDerived();
				build();
			})
			.catch((err: { code?: string; body?: { agent?: string } }) => {
				use.disabled = keep.disabled = false;
				said.hidden = false;
				said.setAttribute("role", "alert");
				said.textContent =
					err.code && /display-name/.test(err.code)
						? nameError(err.code, err.body?.agent, displayName)
						: saveErrorText("su perfil", err);
			});
	};
	const keep = button(t.keep, "btn sm", () => choose(DEFAULT_MANAGER_NAME));
	const use = button(t.use, "btn sm primary", () => choose(name));
	const acts = el("div", "mp-offer-acts");
	acts.append(keep, use);
	offer.replaceChildren(text, acts, said);
}

// ── Phone ───────────────────────────────────────────────────────────────────

/** Focused with the keyboard open, the field and its «Guardar» stay in sight (§5, MOB-1). */
function keepInView(field: HTMLElement): void {
	field.addEventListener("focus", () => {
		setTimeout(() => field.scrollIntoView({ block: "nearest" }), 300);
	});
}

/** The textarea grows with its text up to 40 % of the visible height (CSS caps it), then scrolls. */
function grow(t: HTMLTextAreaElement): void {
	t.style.height = "auto";
	t.style.height = `${t.scrollHeight + 2}px`;
}

/** Logout: nothing of the previous account's profile stays. */
export function resetProfileSection(): void {
	profile = null;
	load = "loading";
	readGen++;
	fields.clear();
	box.replaceChildren();
}
