/**
 * browser/spec.ts — the ONE container an agent's isolated browser is (#576,
 * phase 1: the local profile). Design: issue #1240, comment "diseño v1".
 *
 * The backend creates this container with the Docker socket, so the spec is
 * the real security boundary (design §3): it is fixed here, and only two
 * validated values come from the agent — the ports it authorises (inside its
 * work's range) and how long the browser lives (bounded). Never an image, a
 * bind, a variable or a network.
 *
 * Pure: no Docker calls. The lifecycle (create, caps, sweep) lives elsewhere.
 */

import { createHash } from "node:crypto";
import type Dockerode from "dockerode";
import upstreamSeccomp from "./playwright-seccomp-v1.52.0.json";

// ── Image ───────────────────────────────────────────────────────────────

/**
 * The Playwright image CI's e2e job runs (ci.yml), by digest. The backend never
 * pulls it: absent, `open` fails with a clear error (design §2). Changing it
 * means re-measuring the sandbox with the new image and re-deriving the
 * seccomp profile from that version's (design §5 R4, §7.4).
 */
export const BROWSER_IMAGE =
	"mcr.microsoft.com/playwright:v1.52.0-noble@sha256:a021500a801bab0611049217ffad6b9697d827205c15babb86a53bc1a61c02d5";

/** Chromium inside BROWSER_IMAGE (build 1169 = Chrome 136). */
export const CHROME_PATH = "/ms-playwright/chromium-1169/chrome-linux/chrome";

/** The unprivileged user the image ships (it owns nothing we mount: we mount nothing). */
export const BROWSER_USER = "pwuser";
const BROWSER_HOME = `/home/${BROWSER_USER}`;

/**
 * CDP listens here, on the container's loopback only. The container is on
 * network `none`, so nothing outside reaches it: the tunnel goes in by
 * `docker exec`. Never `--remote-allow-origins`: without it Chrome refuses a
 * WebSocket whose Origin is a page, so a page cannot drive its own browser
 * (measured in the lab, #586).
 */
export const CDP_PORT = 9222;

// ── Names, labels, limits ───────────────────────────────────────────────

/**
 * `stb-<id>`: outside every `st-` predicate (session names, the image-pin
 * gate's `^st-<sid>` match, the deploy kit), so no tool that counts or
 * prunes session containers ever sees a browser (design §5 R11).
 */
export const BROWSER_NAME_PREFIX = "stb-";
const BROWSER_ID_RE = /^[0-9a-f]{12}$/;

/** Labels: Docker is the source of truth — there is no table (design §4). */
export const BROWSER_LABELS = {
	kind: "io.shared-terminal.browser",
	owner: "io.shared-terminal.browser.owner",
	agent: "io.shared-terminal.browser.agent",
	session: "io.shared-terminal.browser.session",
	work: "io.shared-terminal.browser.work",
	project: "io.shared-terminal.browser.project",
	profile: "io.shared-terminal.browser.profile",
	ports: "io.shared-terminal.browser.ports",
	expires: "io.shared-terminal.browser.expires",
} as const;

export const BROWSER_TTL_DEFAULT_MS = 30 * 60_000;
export const BROWSER_TTL_MAX_MS = 2 * 60 * 60_000;
/** A work's ports are `port_base … port_base + WORK_PORT_SPAN - 1` (works.ts). */
export const WORK_PORT_SPAN = 100;

const MIB = 1024 * 1024;
/**
 * 1.5 GiB for everything: tmpfs and /dev/shm are memory and count inside it.
 * Measured: ~205 MiB idle with the sandbox on, 0.3–0.7 GiB in use (#586, A).
 * Past it the kernel kills this browser only (design §5 R9).
 */
export const BROWSER_MEMORY_BYTES = 1536 * MIB;
/** 64 MiB (Docker's default) crashes the renderer on real pages (lab, #586 §6). */
const SHM_BYTES = 256 * MIB;
/** ~140 pids idle with the sandbox on (A, variant 10). */
const PIDS_LIMIT = 512;
const NANO_CPUS = 2_000_000_000;

export function browserName(id: string): string {
	return `${BROWSER_NAME_PREFIX}${id}`;
}

export function isBrowserId(id: string): boolean {
	return BROWSER_ID_RE.test(id);
}

// ── Seccomp ─────────────────────────────────────────────────────────────

/**
 * Playwright's profile (utils/docker/seccomp_profile.json at v1.52.0,
 * verbatim) is Docker's default plus rule 0: clone/setns/unshare allowed, so
 * Chromium can build its user-namespace sandbox. Its `chroot` rule, inherited
 * from Docker's default, applies only while the container holds
 * CAP_SYS_CHROOT — and with `CapDrop: ALL` Docker does not emit it, so the
 * zygote's chroot inside its own user namespace is refused and Chromium
 * aborts (`Check failed: sys_chroot("/proc/self/fdinfo/") == 0`, measured on
 * the host, A's variant 0).
 *
 * The chosen fix (A's variant 10, design §2): that ONE rule, unconditional.
 * The capability set stays empty like every session container's, and outside
 * a user namespace chroot still fails (no capability). Not `--cap-add
 * SYS_CHROOT` (variant 9): its harmlessness would rest on no-new-privileges
 * never being loosened. The profile travels inside the create request, so
 * nothing is installed on the host.
 *
 * Derived here instead of a second edited copy: the test pins the vendored
 * file's hash and that the derivation changes exactly this rule, so a
 * profile update cannot drift silently.
 */
export const UPSTREAM_SECCOMP_SHA256 =
	"cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849";

interface SeccompRule {
	names: string[];
	action: string;
	includes?: { caps?: string[]; arches?: string[] };
	[k: string]: unknown;
}
interface SeccompProfile {
	syscalls: SeccompRule[];
	[k: string]: unknown;
}

export function deriveBrowserSeccomp(upstream: SeccompProfile): SeccompProfile {
	const profile = structuredClone(upstream);
	const rules = profile.syscalls.filter(
		(r) =>
			r.names.length === 1 &&
			r.names[0] === "chroot" &&
			r.action === "SCMP_ACT_ALLOW" &&
			r.includes?.caps?.length === 1 &&
			r.includes.caps[0] === "CAP_SYS_CHROOT",
	);
	if (rules.length !== 1)
		throw new Error(
			`seccomp: expected one CAP_SYS_CHROOT-gated chroot rule, found ${rules.length}`,
		);
	rules[0].includes = {};
	return profile;
}

export function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** Sent as `seccomp=<json>` in SecurityOpt: Docker takes the profile's content, not a path. */
export const BROWSER_SECCOMP_JSON = JSON.stringify(
	deriveBrowserSeccomp(upstreamSeccomp as unknown as SeccompProfile),
);

// ── What the agent asks ─────────────────────────────────────────────────

export type BrowserRequestError = "bad-ports" | "port-outside-work" | "bad-ttl";

/**
 * The ports the agent authorises: inside its work's range, no duplicates.
 * Inside the browser `localhost:<port>` reaches that port of the agent's
 * container, and no other port reaches anything.
 */
export function validatePorts(
	raw: unknown,
	portBase: number,
): { ports: number[] } | { error: BrowserRequestError } {
	if (raw === undefined) return { ports: [] };
	if (!Array.isArray(raw) || raw.length > WORK_PORT_SPAN) return { error: "bad-ports" };
	const ports = new Set<number>();
	for (const p of raw) {
		if (typeof p !== "number" || !Number.isInteger(p)) return { error: "bad-ports" };
		if (p < portBase || p >= portBase + WORK_PORT_SPAN || p === CDP_PORT)
			return { error: "port-outside-work" };
		ports.add(p);
	}
	return { ports: [...ports].sort((a, b) => a - b) };
}

/** Lifetime in ms: default 30 min, at most 2 h (design §4). */
export function validateTtl(raw: unknown): { ttlMs: number } | { error: BrowserRequestError } {
	if (raw === undefined) return { ttlMs: BROWSER_TTL_DEFAULT_MS };
	if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 60_000 || raw > BROWSER_TTL_MAX_MS)
		return { error: "bad-ttl" };
	return { ttlMs: raw };
}

// ── The create request ──────────────────────────────────────────────────

export interface BrowserOwner {
	ownerUserId: string;
	agentId: string;
	/** The agent's session: a stopped session takes its browsers with it. */
	sessionId: string;
	work: string;
	projectId: string | null;
}

/**
 * Everything Docker gets. Nothing here comes from the agent except `ports`
 * and `expiresAt`, already validated, and both only as labels.
 */
export function browserCreateSpec(
	id: string,
	owner: BrowserOwner,
	ports: readonly number[],
	expiresAt: Date,
): Dockerode.ContainerCreateOptions {
	if (!isBrowserId(id)) throw new Error(`bad browser id ${id}`);
	return {
		name: browserName(id),
		Image: BROWSER_IMAGE,
		User: BROWSER_USER,
		WorkingDir: BROWSER_HOME,
		// No Env: the image's own (PATH, PLAYWRIGHT_BROWSERS_PATH) and nothing
		// of ours — no token, no secret, no ST_* (design §2).
		Env: [],
		Cmd: [
			CHROME_PATH,
			"--headless",
			"--remote-debugging-address=127.0.0.1",
			`--remote-debugging-port=${CDP_PORT}`,
			"--user-data-dir=/tmp/profile",
			// Chromium's crash handler needs a database directory; without a
			// writable one it aborts the browser at start ("chrome_crashpad_handler:
			// --database is required", seen on the Session Image runner).
			"--crash-dumps-dir=/tmp/crashpad",
			"--no-first-run",
			"--no-default-browser-check",
			"about:blank",
		],
		Labels: {
			[BROWSER_LABELS.kind]: "1",
			[BROWSER_LABELS.owner]: owner.ownerUserId,
			[BROWSER_LABELS.agent]: owner.agentId,
			[BROWSER_LABELS.session]: owner.sessionId,
			[BROWSER_LABELS.work]: owner.work,
			[BROWSER_LABELS.project]: owner.projectId ?? "",
			[BROWSER_LABELS.profile]: "local",
			[BROWSER_LABELS.ports]: ports.join(","),
			[BROWSER_LABELS.expires]: expiresAt.toISOString(),
		},
		HostConfig: {
			// Only `lo`, no route: no Internet, no backend, no other session,
			// no LAN (measured with Docker in the lab, A's B).
			NetworkMode: "none",
			// 0 binds: a page can read file:// of its own container (lab), so
			// nothing of ours is in it.
			Binds: [],
			Mounts: [],
			ReadonlyRootfs: true,
			// Downloads land in the tmpfs (the client's /tmp/playwright-artifacts-*,
			// or ~/Downloads); `st browser pull` brings them back. The mode is
			// explicit: pwuser must write both, whatever Docker's default is.
			Tmpfs: {
				"/tmp": "rw,nosuid,nodev,size=512m,mode=1777",
				[BROWSER_HOME]: "rw,nosuid,nodev,size=256m,mode=1777",
			},
			ShmSize: SHM_BYTES,
			Memory: BROWSER_MEMORY_BYTES,
			MemorySwap: BROWSER_MEMORY_BYTES,
			PidsLimit: PIDS_LIMIT,
			NanoCpus: NANO_CPUS,
			// docker-init reaps the renderers' orphans (each zombie holds a pid).
			Init: true,
			CapDrop: ["ALL"],
			// No AppArmor option: the host's `docker-default` applies. Never
			// `apparmor=unconfined` — besides dropping the confinement, on this
			// host it BREAKS the sandbox (A's variant 7).
			SecurityOpt: ["no-new-privileges:true", `seccomp=${BROWSER_SECCOMP_JSON}`],
			Privileged: false,
			// Ephemeral: the sweep removes it; a crashed browser stays dead.
			RestartPolicy: { Name: "no" },
			LogConfig: { Type: "json-file", Config: { "max-size": "1m", "max-file": "1" } },
		},
	};
}
