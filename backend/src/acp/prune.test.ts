/**
 * acp/prune.test.ts — what slot 1 prunes from /tmp when it starts
 * (acp-runtime/prune.mjs, #539): first-level entries untouched for a week,
 * never a protected one, never anything outside the folder.
 */
import {
	existsSync,
	lstatSync,
	lutimesSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Prune = (
	root: string,
	opts: { keepMs: number; protect?: Set<string>; now?: number },
) => { entries: number; bytes: number; errors: number };
// A path in a variable: the module is the runner's plain JS, with no types.
const PRUNE = path.resolve(__dirname, "../../../acp-runtime/prune.mjs");
const load = async () => ((await import(PRUNE)) as { pruneOld: Prune }).pruneOld;

const WEEK = 7 * 24 * 60 * 60 * 1000;
const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
let base = "";
let root = "";
let outside = "";

/** An entry of the root with a 5-byte file, its mtimes `age` (default: old). */
function entry(name: string, age: Date | null = old) {
	const e = path.join(root, name);
	mkdirSync(e, { recursive: true });
	writeFileSync(path.join(e, "f"), "12345");
	if (age) for (const f of [path.join(e, "f"), e]) utimesSync(f, age, age);
	return e;
}

beforeEach(() => {
	base = mkdtempSync(path.join(os.tmpdir(), "st-prune-"));
	root = path.join(base, "st-tmp");
	outside = path.join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	writeFileSync(path.join(outside, "keep.txt"), "x");
	utimesSync(path.join(outside, "keep.txt"), old, old);
	utimesSync(outside, old, old);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("pruneOld (/tmp/st-tmp, /tmp/st-attach)", () => {
	it("an entry untouched for a week goes and its bytes are counted; a recent one stays", async () => {
		const pruneOld = await load();
		const gone = entry("old");
		const recent = entry("recent", null);
		expect(pruneOld(root, { keepMs: WEEK })).toEqual({ entries: 1, bytes: 5, errors: 0 });
		expect(existsSync(gone)).toBe(false);
		expect(existsSync(recent)).toBe(true);
	});

	it("an old directory with one recent file deep inside is still in use", async () => {
		const pruneOld = await load();
		const e = entry("busy");
		mkdirSync(path.join(e, "a", "b"), { recursive: true });
		writeFileSync(path.join(e, "a", "b", "new"), "y");
		utimesSync(path.join(e, "a"), old, old);
		utimesSync(e, old, old);
		expect(pruneOld(root, { keepMs: WEEK }).entries).toBe(0);
		expect(existsSync(e)).toBe(true);
	});

	it("an open work's or a running message's entry stays, however old", async () => {
		const pruneOld = await load();
		const work = entry("w-open");
		const msg = entry("7744");
		const other = entry("7700");
		expect(pruneOld(root, { keepMs: WEEK, protect: new Set(["w-open", "7744"]) }).entries).toBe(1);
		expect(existsSync(work)).toBe(true);
		expect(existsSync(msg)).toBe(true);
		expect(existsSync(other)).toBe(false);
	});

	it("a symlink to outside is removed as a link: neither followed nor its target touched", async () => {
		const pruneOld = await load();
		const link = path.join(root, "link");
		symlinkSync(outside, link);
		lutimesSync(link, old, old);
		const e = entry("with-link");
		symlinkSync(outside, path.join(e, "out"));
		lutimesSync(path.join(e, "out"), old, old);
		utimesSync(e, old, old);
		const r = pruneOld(root, { keepMs: WEEK });
		expect(r).toEqual({ entries: 2, bytes: 5, errors: 0 });
		expect(existsSync(link)).toBe(false);
		expect(existsSync(e)).toBe(false);
		expect(readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("x");
	});

	it("a root that is a symlink is left alone, and one that does not exist prunes nothing", async () => {
		const pruneOld = await load();
		const linkRoot = path.join(base, "linked");
		symlinkSync(outside, linkRoot);
		expect(pruneOld(linkRoot, { keepMs: WEEK })).toEqual({ entries: 0, bytes: 0, errors: 0 });
		expect(lstatSync(path.join(outside, "keep.txt")).isFile()).toBe(true);
		expect(pruneOld(path.join(base, "none"), { keepMs: WEEK })).toEqual({
			entries: 0,
			bytes: 0,
			errors: 0,
		});
	});
});
