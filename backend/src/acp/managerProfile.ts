/**
 * acp/managerProfile.ts — the person's Manager profile (8B.1-a, spec-8b1a §1):
 * how it is called, its colour and how it talks. One row per person in
 * `manager_profile` (v61), apart from the agent and its session, so it
 * survives recreating the Manager; without a row every value is its default.
 *
 * This module is the validation only (pure); the reads and the write are
 * `AcpAgents.managerProfile` / `setManagerProfile`, as every ACP write.
 */

export const MANAGER_STYLES = ["directo", "cercano", "formal"] as const;
export const MANAGER_DETAILS = ["breve", "normal", "completo"] as const;
export const MANAGER_INITIATIVES = ["pregunta", "sugiere"] as const;
export type ManagerStyle = (typeof MANAGER_STYLES)[number];
export type ManagerDetail = (typeof MANAGER_DETAILS)[number];
export type ManagerInitiative = (typeof MANAGER_INITIATIVES)[number];

export interface ManagerProfile {
	displayName: string;
	hue: number;
	style: ManagerStyle;
	detail: ManagerDetail;
	initiative: ManagerInitiative;
	instructions: string;
	timezone: string;
	/** When it was last saved; null while the person never saved one. */
	updatedAt: string | null;
}

export const DISPLAY_NAME_MAX = 32;
/**
 * In UTF-8 bytes, not characters (spec-8b1a, amendments R2 and 6): the bytes
 * are what the protocol's token cap measures, and «ñ» or an emoji weigh more.
 * 1 500 keeps protocol + preferences under 2 450 tokens (measured, amendment 6).
 */
export const INSTRUCTIONS_MAX_BYTES = 1500;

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

export type ProfileError =
	| "bad-profile"
	| "bad-display-name"
	| "display-name-reserved"
	| "display-name-taken"
	| "bad-hue"
	| "bad-style"
	| "bad-detail"
	| "bad-initiative"
	| "bad-instructions"
	| "bad-timezone";

/**
 * What a refused PUT answers (400): one code per case the interface words
 * differently (ux-8b1a-detalle §1.4) — `bad-display-name` (empty, over 32,
 * `@`, a control, an invisible character or a line break: the browser tells
 * those apart before sending), `display-name-reserved` and
 * `display-name-taken` with the `agent` it collides with.
 */
export type ProfileRefusal = { error: ProfileError; agent?: string };

const FIELDS = [
	"displayName",
	"hue",
	"style",
	"detail",
	"initiative",
	"instructions",
	"timezone",
] as const;
export type ProfilePatch = Partial<Omit<ManagerProfile, "updatedAt">>;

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
		const t = b.instructions;
		if (typeof t !== "string" || !isWellFormed(t)) return { error: "bad-instructions" };
		const text = t.replace(/\r\n?/g, "\n").normalize("NFC");
		if (
			Buffer.byteLength(text, "utf8") > INSTRUCTIONS_MAX_BYTES ||
			[...text].some((c) => INSTRUCTIONS_FORBIDDEN_RE.test(c) && !INSTRUCTIONS_ALLOWED_CC.has(c))
		)
			return { error: "bad-instructions" };
		patch.instructions = text;
	}
	if ("timezone" in b) {
		const tz = timezoneOf(b.timezone);
		if (!tz) return { error: "bad-timezone" };
		patch.timezone = tz;
	}
	return { patch };
}
