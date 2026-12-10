import { describe, expect, it } from "vitest";
import {
	accessAnnouncement,
	accessCount,
	accessName,
	accessRows,
	accessState,
	accessSummary,
	testedTime,
} from "./accessModel.js";
import type { AccessItem, ProjectAccess } from "./api.js";

const NOW = new Date(2026, 11, 10, 15, 0).getTime();
const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();
const items = (over: Partial<Record<AccessItem["key"], Partial<AccessItem>>> = {}): AccessItem[] =>
	(["repo", "pulls", "actions", "checks", "statuses", "protection", "deployments"] as const).map(
		(key) => ({ key, state: "available", ...over[key] }) as AccessItem,
	);
const access = (a: Partial<ProjectAccess> = {}): ProjectAccess => ({
	projectId: "p",
	testedAt: at(10, 14, 2),
	items: items({ deployments: { state: "not-configured" } }),
	failedAt: null,
	testing: false,
	...a,
});

describe("accessModel (#335, @designer #6555)", () => {
	it("rows: deployments only with a GitHub source, named with its environment", () => {
		const a = access({ items: items({ deployments: { env: "production" } }) });
		expect(accessRows(a, false).map((i) => i.key)).not.toContain("deployments");
		const rows = accessRows(a, true);
		expect(rows.map(accessName)).toEqual([
			"Repositorio visible",
			"Pull requests",
			"Runs de Actions",
			"Checks",
			"Commit statuses",
			"Protección de rama",
			"Deployments · production",
		]);
	});

	it("each state: word, tone and what to do", () => {
		const s = (i: Partial<AccessItem>) =>
			accessState({ key: "checks", state: "available", ...i } as AccessItem);
		expect(s({})).toEqual({ word: "disponible", tone: "ok", help: null });
		expect(s({ state: "via-actions" })).toMatchObject({ word: "vía Actions", tone: "ok" });
		expect(s({ state: "missing-permission", permission: "Actions" })).toEqual({
			word: "falta permiso: Actions",
			tone: "warn",
			help: "Agregá el permiso de lectura “Actions” al token en GitHub › Settings › Fine-grained tokens.",
		});
		expect(s({ state: "token-incompatible" })).toMatchObject({
			word: "token no compatible",
			tone: "warn",
		});
		expect(s({ state: "temporary-error" })).toMatchObject({
			word: "no se pudo consultar",
			tone: "off",
		});
		expect(s({ state: "unavailable", permission: "Actions" })).toEqual({
			word: "no disponible",
			tone: "warn",
			help: "falta permiso: Actions",
		});
		expect(accessState({ key: "deployments", state: "not-configured" }).help).toBe(
			"Elegí GitHub Deployments en “Cómo se verifica un deploy”.",
		);
		expect(s({ state: "untested" })).toEqual({ word: "sin probar", tone: "off", help: null });
	});

	it("summary: count, time today / another day, testing, never tested, a failed test keeps the last result", () => {
		const a = access({
			items: items({
				checks: { state: "via-actions" },
				actions: { state: "missing-permission", permission: "Actions" },
			}),
		});
		const rows = accessRows(a, true);
		expect(accessCount(rows)).toEqual({ up: 6, total: 7, all: false });
		expect(accessSummary(a, rows, NOW)).toEqual({
			text: "Acceso a GitHub · 6 de 7 disponibles · Probado 14:02",
			tone: "warn",
		});
		expect(testedTime(at(9, 14, 2), NOW)).toBe("9 dic 14:02");
		expect(accessSummary({ ...a, testing: true }, rows, NOW).text).toBe("Probando acceso…");
		expect(accessSummary(access({ testedAt: null }), rows, NOW).text).toBe(
			"Acceso a GitHub · Sin probar",
		);
		expect(accessSummary({ ...a, failedAt: at(10, 14, 30) }, rows, NOW)).toEqual({
			text: "No se pudo probar el acceso: GitHub no respondió. Último resultado: 14:02.",
			tone: "warn",
		});
		expect(accessAnnouncement(rows)).toBe("Acceso probado: 6 de 7 disponibles.");
		expect(accessCount(accessRows(access(), false)).all).toBe(true);
	});
});
