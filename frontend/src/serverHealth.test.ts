import { describe, expect, it } from "vitest";
import { DISK_WARN_FREE_BYTES, diskLow } from "./serverHealth.js";

const GiB = 1024 ** 3;

describe("diskLow", () => {
	it("warns below 30 GiB free, not at it", () => {
		expect(DISK_WARN_FREE_BYTES).toBe(30 * GiB);
		expect(diskLow({ freeBytes: 30 * GiB - 1, totalBytes: 919 * GiB })).toBe(true);
		expect(diskLow({ freeBytes: 30 * GiB, totalBytes: 919 * GiB })).toBe(false);
		expect(diskLow({ freeBytes: 689 * GiB, totalBytes: 919 * GiB })).toBe(false);
	});

	it("an unread disk warns nothing", () => {
		expect(diskLow(null)).toBe(false);
		expect(diskLow(undefined)).toBe(false);
	});
});
