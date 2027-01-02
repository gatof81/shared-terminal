/**
 * acp/managerProfile.ts — the person's Manager profile (8B.1-a, spec-8b1a §1):
 * how it is called, its colour and how it talks. One row per person in
 * `manager_profile` (v61), apart from the agent and its session, so it
 * survives recreating the Manager; without a row every value is its default.
 *
 * 8D (v62, spec-8d §2–§3) adds what lets it write first: the switch
 * (`proactive`, off by default), the one digest rule (a wall time, the days
 * and «what to cover») and the quiet hours.
 *
 * This module is the validation only (pure); the reads and the write are
 * `AcpAgents.managerProfile` / `setManagerProfile`, as every ACP write.
 */

import { HHMM_RE, inQuietWindow } from "./wallTime.js";

const MANAGER_STYLES = ["directo", "cercano", "formal"] as const;
const MANAGER_DETAILS = ["breve", "normal", "completo"] as const;
const MANAGER_INITIATIVES = ["pregunta", "sugiere"] as const;
export type ManagerStyle = (typeof MANAGER_STYLES)[number];
export type ManagerDetail = (typeof MANAGER_DETAILS)[number];
export type ManagerInitiative = (typeof MANAGER_INITIATIVES)[number];
/** «Te cuestiona» (v71, spec-continuidad §9), in `manager_profile.challenge`. */
export const MANAGER_CHALLENGES = ["poco", "motivo", "mucho"] as const;
export type ManagerChallenge = (typeof MANAGER_CHALLENGES)[number];

export interface ManagerProfile {
	displayName: string;
	hue: number;
	style: ManagerStyle;
	detail: ManagerDetail;
	initiative: ManagerInitiative;
	instructions: string;
	timezone: string;
	/** «Puede escribirte por su cuenta» (rule 1): nothing scheduled runs while off. */
	proactive: boolean;
	/** When `proactive` last changed (written by the save, not patchable); null = never turned on. */
	proactiveAt: string | null;
	digestOn: boolean;
	/** «HH:MM», a wall time in `timezone`. */
	digestTime: string;
	/** ISO weekdays (1 Monday … 7 Sunday), ascending, at least one. */
	digestDays: number[];
	digestCover: string;
	/** The quiet window [quietFrom, quietTo), crossing midnight when from > to. */
	quietFrom: string;
	quietTo: string;
	/** When it was last saved; null while the person never saved one. */
	updatedAt: string | null;
}

const DISPLAY_NAME_MAX = 32;
/**
 * In UTF-8 bytes, not characters (spec-8b1a, amendments R2 and 6): the bytes
 * are what the protocol's token cap measures, and «ñ» or an emoji weigh more.
 * 1 500 keeps protocol + preferences under 2 450 tokens (measured, amendment 6).
 */
const INSTRUCTIONS_MAX_BYTES = 1500;
/** «Qué cubrir» (spec-8d §3), in UTF-8 bytes like the instructions: it goes into the digest's delivery. */
const DIGEST_COVER_MAX_BYTES = 500;

/**
 * The hue the interface gives the Manager today: the frontend's
 * `agentHue("manager")` (acpModel.ts), so a person who never saves a profile
 * sees no colour change.
 */
export const DEFAULT_MANAGER_HUE = 341;

export const DEFAULT_MANAGER_PROFILE: ManagerProfile = {
	displayName: "Manager",
	hue: DEFAULT_MANAGER_HUE,
	style: "directo",
	detail: "normal",
	initiative: "sugiere",
	instructions: "",
	timezone: "UTC",
	proactive: false,
	proactiveAt: null,
	digestOn: false,
	digestTime: "08:00",
	digestDays: [1, 2, 3, 4, 5, 6, 7],
	digestCover: "",
	quietFrom: "22:00",
	quietTo: "08:00",
	updatedAt: null,
};

/**
 * Names that would pass for someone else in a thread or a push: the
 * addresses st reserves, the words the interface uses for the person and
 * for Shared Terminal. Compared by `nameKey`.
 */
const RESERVED_DISPLAY_NAMES = [
	"owner",
	"system",
	"all",
	"persona",
	"vos",
	"sistema",
	"shared terminal",
];

/**
 * How two names are compared: NFC, lower case, without separators — every
 * space, punctuation mark and symbol goes, so «Shared-Terminal», «O w n e r»
 * and «dev.b» meet «shared terminal», «owner» and the agent @dev-b.
 */
export function nameKey(s: string): string {
	return s
		.normalize("NFC")
		.toLowerCase()
		.replace(/[\p{Z}\p{P}\p{S}\s]/gu, "");
}

const RESERVED_KEYS = new Set(RESERVED_DISPLAY_NAMES.map(nameKey));

// Cc covers \n, \r and the other C0/C1 controls; Cf the invisible format
// characters (zero-width joiners, bidi overrides) that let a name look like
// another; Zl/Zp the two Unicode line breaks.
const NAME_FORBIDDEN_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@]/u;
// Free text keeps its line breaks and tabs; any other control is refused.
const INSTRUCTIONS_FORBIDDEN_RE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const INSTRUCTIONS_ALLOWED_CC = new Set(["\n", "\t"]);
// An IANA name, never an offset («+03:00», which Intl also takes).
const TIMEZONE_RE = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;

type ProfileError =
	| "bad-profile"
	| "bad-display-name"
	| "display-name-reserved"
	| "display-name-taken"
	| "bad-hue"
	| "bad-style"
	| "bad-detail"
	| "bad-initiative"
	| "bad-instructions"
	| "bad-timezone"
	| "bad-proactive"
	| "bad-digest-on"
	| "bad-digest-time"
	| "bad-digest-days"
	| "bad-digest-cover"
	| "bad-quiet-hours"
	| "digest-in-quiet-hours";

/**
 * What a refused PUT answers (400): one code per case the interface words
 * differently (ux-8b1a-detalle §1.4) — `bad-display-name` (empty, over 32,
 * `@`, a control, an invisible character or a line break: the browser tells
 * those apart before sending), `display-name-reserved` and
 * `display-name-taken` with the `agent` it collides with. `bad-quiet-hours`
 * also covers a window that starts where it ends (empty or whole day: either
 * reading is a mistake); `digest-in-quiet-hours` is a digest time inside the
 * window, judged on the profile as it would be saved (rule 9 would postpone
 * it every day).
 */
type ProfileRefusal = { error: ProfileError; agent?: string };

const FIELDS = [
	"displayName",
	"hue",
	"style",
	"detail",
	"initiative",
	"instructions",
	"timezone",
	"proactive",
	"digestOn",
	"digestTime",
	"digestDays",
	"digestCover",
	"quietFrom",
	"quietTo",
] as const;
export type ProfilePatch = Partial<Omit<ManagerProfile, "updatedAt" | "proactiveAt">>;

const isWellFormed = (s: string) => (s as string & { isWellFormed(): boolean }).isWellFormed();
const length = (s: string) => [...s].length;

/**
 * A display name as stored (NFC, trimmed), or the reason it is refused.
 * `otherAgents`: the person's other agents' names (not the Manager's own).
 */
export function displayNameOf(
	v: unknown,
	otherAgents: readonly string[],
): { value: string } | ProfileRefusal {
	// Checked before trimming, which would quietly drop a trailing line break.
	if (typeof v !== "string" || !isWellFormed(v) || NAME_FORBIDDEN_RE.test(v))
		return { error: "bad-display-name" };
	const name = v.normalize("NFC").trim();
	if (length(name) < 1 || length(name) > DISPLAY_NAME_MAX) return { error: "bad-display-name" };
	const key = nameKey(name);
	// A name of separators only («---») has no letters to tell it by.
	if (!key) return { error: "bad-display-name" };
	if (RESERVED_KEYS.has(key)) return { error: "display-name-reserved" };
	// The agent it collides with goes back, for «Ya tenés un agente que se llama así (@dev)».
	const taken = otherAgents.find((a) => nameKey(a) === key);
	if (taken) return { error: "display-name-taken", agent: taken };
	return { value: name };
}

/**
 * Free text as stored (CRLF → LF, NFC), keeping line breaks and tabs and
 * refusing any other control, or null when it is not text or over `maxBytes`.
 */
function freeTextOf(v: unknown, maxBytes: number): string | null {
	if (typeof v !== "string" || !isWellFormed(v)) return null;
	const text = v.replace(/\r\n?/g, "\n").normalize("NFC");
	if (
		Buffer.byteLength(text, "utf8") > maxBytes ||
		[...text].some((c) => INSTRUCTIONS_FORBIDDEN_RE.test(c) && !INSTRUCTIONS_ALLOWED_CC.has(c))
	)
		return null;
	return text;
}

/** ISO weekdays, deduplicated and ascending; null when empty or not 1–7. */
function daysOf(v: unknown): number[] | null {
	if (!Array.isArray(v) || v.length === 0) return null;
	if (!v.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) return null;
	return [...new Set(v as number[])].sort((a, b) => a - b);
}

/**
 * Whether the profile as it would be saved — `current` with `patch` over it —
 * holds together: a window that starts where it ends, and a digest inside it.
 * Checked on every save that touches one of the three times, digest on or
 * off, so turning the digest on later never meets a rule it cannot keep.
 */
export function profileConflict(
	current: Pick<ManagerProfile, "digestTime" | "quietFrom" | "quietTo">,
	patch: ProfilePatch,
): ProfileRefusal | null {
	if (
		patch.digestTime === undefined &&
		patch.quietFrom === undefined &&
		patch.quietTo === undefined
	)
		return null;
	const from = patch.quietFrom ?? current.quietFrom;
	const to = patch.quietTo ?? current.quietTo;
	if (from === to) return { error: "bad-quiet-hours" };
	if (inQuietWindow(patch.digestTime ?? current.digestTime, from, to))
		return { error: "digest-in-quiet-hours" };
	return null;
}

/** The canonical IANA name (Intl's spelling), or null. */
export function timezoneOf(v: unknown): string | null {
	if (typeof v !== "string" || !TIMEZONE_RE.test(v)) return null;
	try {
		return new Intl.DateTimeFormat("en-US", { timeZone: v }).resolvedOptions().timeZone;
	} catch {
		return null;
	}
}

/**
 * A PUT body as the fields to change. Each field is optional (the interface
 * saves one at a time), unknown ones and an empty body are refused, and each
 * given one is checked whole: nothing is written when any is wrong.
 */
export function profilePatchOf(
	body: unknown,
	otherAgents: readonly string[],
): { patch: ProfilePatch } | ProfileRefusal {
	if (typeof body !== "object" || body === null || Array.isArray(body))
		return { error: "bad-profile" };
	const b = body as Record<string, unknown>;
	const keys = Object.keys(b);
	if (keys.length === 0 || keys.some((k) => !(FIELDS as readonly string[]).includes(k)))
		return { error: "bad-profile" };
	const patch: ProfilePatch = {};
	if ("displayName" in b) {
		const r = displayNameOf(b.displayName, otherAgents);
		if ("error" in r) return r;
		patch.displayName = r.value;
	}
	if ("hue" in b) {
		const h = b.hue;
		if (typeof h !== "number" || !Number.isInteger(h) || h < 0 || h > 359)
			return { error: "bad-hue" };
		patch.hue = h;
	}
	if ("style" in b) {
		if (!(MANAGER_STYLES as readonly unknown[]).includes(b.style)) return { error: "bad-style" };
		patch.style = b.style as ManagerStyle;
	}
	if ("detail" in b) {
		if (!(MANAGER_DETAILS as readonly unknown[]).includes(b.detail)) return { error: "bad-detail" };
		patch.detail = b.detail as ManagerDetail;
	}
	if ("initiative" in b) {
		if (!(MANAGER_INITIATIVES as readonly unknown[]).includes(b.initiative))
			return { error: "bad-initiative" };
		patch.initiative = b.initiative as ManagerInitiative;
	}
	if ("instructions" in b) {
		const text = freeTextOf(b.instructions, INSTRUCTIONS_MAX_BYTES);
		if (text === null) return { error: "bad-instructions" };
		patch.instructions = text;
	}
	if ("timezone" in b) {
		const tz = timezoneOf(b.timezone);
		if (!tz) return { error: "bad-timezone" };
		patch.timezone = tz;
	}
	if ("proactive" in b) {
		if (typeof b.proactive !== "boolean") return { error: "bad-proactive" };
		patch.proactive = b.proactive;
	}
	if ("digestOn" in b) {
		if (typeof b.digestOn !== "boolean") return { error: "bad-digest-on" };
		patch.digestOn = b.digestOn;
	}
	if ("digestTime" in b) {
		if (typeof b.digestTime !== "string" || !HHMM_RE.test(b.digestTime))
			return { error: "bad-digest-time" };
		patch.digestTime = b.digestTime;
	}
	if ("digestDays" in b) {
		const days = daysOf(b.digestDays);
		if (!days) return { error: "bad-digest-days" };
		patch.digestDays = days;
	}
	if ("digestCover" in b) {
		const text = freeTextOf(b.digestCover, DIGEST_COVER_MAX_BYTES);
		if (text === null) return { error: "bad-digest-cover" };
		patch.digestCover = text;
	}
	for (const k of ["quietFrom", "quietTo"] as const)
		if (k in b) {
			const v = b[k];
			if (typeof v !== "string" || !HHMM_RE.test(v)) return { error: "bad-quiet-hours" };
			patch[k] = v;
		}
	return { patch };
}
