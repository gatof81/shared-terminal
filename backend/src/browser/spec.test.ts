import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	BROWSER_IMAGE,
	BROWSER_LABELS,
	BROWSER_MEMORY_BYTES,
	BROWSER_SECCOMP_JSON,
	BROWSER_TTL_DEFAULT_MS,
	BROWSER_TTL_MAX_MS,
	type BrowserOwner,
	browserCreateSpec,
	CDP_PORT,
	deriveBrowserSeccomp,
	sha256,
	UPSTREAM_SECCOMP_SHA256,
	validatePorts,
	validateTtl,
} from "./spec.js";

const UPSTREAM_TEXT = readFileSync(join(__dirname, "playwright-seccomp-v1.52.0.json"), "utf8");
const upstream = () => JSON.parse(UPSTREAM_TEXT);

const owner: BrowserOwner = {
	ownerUserId: "u1",
	agentId: "a1",
	sessionId: "s1",
	work: "w-1",
	projectId: "p1",
};
const spec = () =>
	browserCreateSpec("0123456789ab", owner, [20601, 20605], new Date("2026-12-21T19:00:00Z"));

describe("browser seccomp (design §2, variant 10)", () => {
	it("is Playwright v1.52.0's profile, verbatim", () => {
		expect(sha256(UPSTREAM_TEXT)).toBe(UPSTREAM_SECCOMP_SHA256);
	});

	it("differs from it in exactly one thing: chroot no longer needs CAP_SYS_CHROOT", () => {
		const up = upstream();
		const ours = JSON.parse(BROWSER_SECCOMP_JSON);
		const changed = up.syscalls.flatMap((r: unknown, i: number) =>
			JSON.stringify(r) === JSON.stringify(ours.syscalls[i]) ? [] : [i],
		);
		expect(changed).toHaveLength(1);
		const [i] = changed;
		expect(up.syscalls[i]).toMatchObject({
			names: ["chroot"],
			includes: { caps: ["CAP_SYS_CHROOT"] },
		});
		expect(ours.syscalls[i]).toEqual({ ...up.syscalls[i], includes: {} });
		expect({ ...ours, syscalls: [] }).toEqual({ ...up, syscalls: [] });
		expect(ours.syscalls).toHaveLength(up.syscalls.length);
	});

	it("keeps the user-namespace rule the sandbox needs", () => {
		const ours = JSON.parse(BROWSER_SECCOMP_JSON);
		expect(ours.defaultAction).toBe("SCMP_ACT_ERRNO");
		expect(ours.syscalls[0]).toMatchObject({
			names: ["clone", "setns", "unshare"],
			action: "SCMP_ACT_ALLOW",
			includes: {},
		});
	});

	it("refuses a profile whose chroot rule is not the expected one", () => {
		const up = upstream();
		up.syscalls = up.syscalls.filter((r: { names: string[] }) => !r.names.includes("chroot"));
		expect(() => deriveBrowserSeccomp(up)).toThrow(/found 0/);
	});
});

describe("browserCreateSpec — the fixed container (design §2)", () => {
	it("uses the CI image by digest, as pwuser, running Chromium with CDP on loopback", () => {
		const s = spec();
		expect(s.name).toBe("stb-0123456789ab");
		expect(s.Image).toBe(BROWSER_IMAGE);
		expect(BROWSER_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
		expect(s.User).toBe("pwuser");
		expect(s.Cmd).toContain("--remote-debugging-address=127.0.0.1");
		expect(s.Cmd).toContain(`--remote-debugging-port=${CDP_PORT}`);
		expect(s.Cmd).not.toContain("--no-sandbox");
		expect((s.Cmd ?? []).some((a) => a.startsWith("--remote-allow-origins"))).toBe(false);
	});

	it("has no network, no binds, no variables of ours, a read-only root", () => {
		const s = spec();
		const h = s.HostConfig ?? {};
		expect(h.NetworkMode).toBe("none");
		expect(h.Binds).toEqual([]);
		expect(h.Mounts).toEqual([]);
		expect(s.Env).toEqual([]);
		expect(h.ReadonlyRootfs).toBe(true);
		expect(Object.keys(h.Tmpfs ?? {}).sort()).toEqual(["/home/pwuser", "/tmp"]);
		expect(h.PortBindings).toBeUndefined();
		expect(s.ExposedPorts).toBeUndefined();
		expect(h.VolumesFrom).toBeUndefined();
		expect(h.Devices).toBeUndefined();
	});

	it("holds no capability, no new privileges, the derived seccomp, and the host's AppArmor", () => {
		const h = spec().HostConfig ?? {};
		expect(h.CapDrop).toEqual(["ALL"]);
		expect(h.CapAdd).toBeUndefined();
		expect(h.Privileged).toBe(false);
		expect(h.SecurityOpt).toEqual(["no-new-privileges:true", `seccomp=${BROWSER_SECCOMP_JSON}`]);
		expect((h.SecurityOpt ?? []).some((o) => o.startsWith("apparmor"))).toBe(false);
		expect(h.Init).toBe(true);
		expect(h.RestartPolicy).toEqual({ Name: "no" });
	});

	it("is capped: 1.5 GiB (shm and tmpfs inside), 512 pids, 2 CPU, no swap", () => {
		const h = spec().HostConfig ?? {};
		expect(h.Memory).toBe(BROWSER_MEMORY_BYTES);
		expect(BROWSER_MEMORY_BYTES).toBe(1.5 * 1024 ** 3);
		expect(h.MemorySwap).toBe(h.Memory);
		expect(h.ShmSize).toBe(256 * 1024 ** 2);
		expect(h.PidsLimit).toBe(512);
		expect(h.NanoCpus).toBe(2e9);
	});

	it("labels the owner, the work, the ports and the expiry — the only state there is", () => {
		expect(spec().Labels).toEqual({
			[BROWSER_LABELS.kind]: "1",
			[BROWSER_LABELS.owner]: "u1",
			[BROWSER_LABELS.agent]: "a1",
			[BROWSER_LABELS.session]: "s1",
			[BROWSER_LABELS.work]: "w-1",
			[BROWSER_LABELS.project]: "p1",
			[BROWSER_LABELS.profile]: "local",
			[BROWSER_LABELS.ports]: "20601,20605",
			[BROWSER_LABELS.expires]: "2026-12-21T19:00:00.000Z",
		});
	});

	it("refuses an id that is not 12 hex characters", () => {
		expect(() => browserCreateSpec("../x", owner, [], new Date())).toThrow(/bad browser id/);
	});
});

describe("validatePorts / validateTtl — the agent's only inputs", () => {
	it("accepts ports inside the work's range, sorted and deduplicated", () => {
		expect(validatePorts([20605, 20600, 20605, 20699], 20600)).toEqual({
			ports: [20600, 20605, 20699],
		});
		expect(validatePorts(undefined, 20600)).toEqual({ ports: [] });
	});

	it("refuses ports outside the range, CDP's, and anything not an integer list", () => {
		expect(validatePorts([20700], 20600)).toEqual({ error: "port-outside-work" });
		expect(validatePorts([20599], 20600)).toEqual({ error: "port-outside-work" });
		expect(validatePorts([CDP_PORT], 9200)).toEqual({ error: "port-outside-work" });
		expect(validatePorts(["20601"], 20600)).toEqual({ error: "bad-ports" });
		expect(validatePorts([20601.5], 20600)).toEqual({ error: "bad-ports" });
		expect(validatePorts("20601", 20600)).toEqual({ error: "bad-ports" });
	});

	it("bounds the lifetime: 30 min by default, 1 min to 2 h", () => {
		expect(validateTtl(undefined)).toEqual({ ttlMs: BROWSER_TTL_DEFAULT_MS });
		expect(validateTtl(BROWSER_TTL_MAX_MS)).toEqual({ ttlMs: BROWSER_TTL_MAX_MS });
		expect(validateTtl(BROWSER_TTL_MAX_MS + 1)).toEqual({ error: "bad-ttl" });
		expect(validateTtl(59_999)).toEqual({ error: "bad-ttl" });
		expect(validateTtl("30m")).toEqual({ error: "bad-ttl" });
	});
});
