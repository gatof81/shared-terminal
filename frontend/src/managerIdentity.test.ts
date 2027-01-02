// 8B.1-a: the Manager by the name and colour the person gave it, wherever it
// shows (personalSpace.ts, acpModel.ts), and the browser's checks of that name
// (managerWords.ts, ux-8b1a-detalle §1.4, §2).

import { afterEach, describe, expect, it } from "vitest";
import { agentHue, agentInitial } from "./acpModel.js";
import { lineLook, provenanceBlock } from "./managerProvenance.js";
import { MANAGER_PALETTE, nameError, nameProblem } from "./managerWords.js";
import {
	DEFAULT_MANAGER_HUE,
	managerLabel,
	nameInitial,
	resetManager,
	setManager,
	setManagerIdentity,
} from "./personalSpace.js";

const REF = { name: "manager", sessionId: "s-1", spaceId: "p-1" };

afterEach(() => resetManager());

describe("the Manager's identity", () => {
	it("defaults to «Manager» in the rose it always had", () => {
		setManager(REF);
		expect(managerLabel()).toBe("Manager");
		expect(agentHue("manager")).toBe(DEFAULT_MANAGER_HUE);
		expect(agentInitial("manager")).toBe("M");
	});

	it("takes the saved name and hue, only for the Manager; a change is a change", () => {
		expect(setManager(REF)).toBe(true);
		expect(setManager(REF)).toBe(false);
		setManagerIdentity({ displayName: "ñandú", hue: 265 });
		expect(setManager(REF)).toBe(true);
		expect(managerLabel()).toBe("ñandú");
		expect(agentHue("manager")).toBe(265);
		expect(agentInitial("manager")).toBe("Ñ");
		// Any other agent keeps its hue by name.
		expect(agentInitial("dev")).toBe("D");
		expect(agentHue("dev")).not.toBe(265);
	});

	it("forgets it at logout", () => {
		setManagerIdentity({ displayName: "Ada", hue: 35 });
		resetManager();
		expect(managerLabel()).toBe("Manager");
	});

	it("the initial is the first letter or digit, by grapheme", () => {
		expect(nameInitial("Ada")).toBe("A");
		expect(nameInitial("  #2 Ada")).toBe("2");
		// «é» written as e + combining accent is one piece, never half of one.
		expect(nameInitial("élida")).toBe("É");
		expect(nameInitial("🦊 Zorro")).toBe("Z");
		expect(nameInitial("🦊")).toBe("🦊");
	});
});

describe("its name, checked before sending (§1.4)", () => {
	it("one text per case, as the backend's rules", () => {
		expect(nameProblem("  ", [])).toBe("Escribí un nombre.");
		expect(nameProblem("a".repeat(40), [])).toBe("Hasta 32 caracteres (tiene 40).");
		expect(nameProblem("a@b", [])).toBe("Sin «@»: se confundiría con una mención.");
		expect(nameProblem("Ada\nLovelace", [])).toBe(
			"Solo letras, números, espacios y signos, en una línea.",
		);
		expect(nameProblem("A​da", [])).toBe("Solo letras, números, espacios y signos, en una línea.");
		expect(nameProblem("Shared-Terminal", [])).toBe(
			"Shared-Terminal lo usa Shared Terminal. Elegí otro nombre.",
		);
		expect(nameProblem("Dev", ["dev"])).toBe(
			"Ya tenés un agente que se llama así (@dev). Elegí otro nombre.",
		);
		expect(nameProblem("Ada", ["dev"])).toBeNull();
	});

	it("a refusal the browser did not see, by its code", () => {
		expect(nameError("bad-display-name")).toBe(
			"Ese nombre no se puede usar: una línea, hasta 32 caracteres y sin «@».",
		);
		expect(nameError("display-name-taken", "arq")).toBe(
			"Ya tenés un agente que se llama así (@arq). Elegí otro nombre.",
		);
	});

	it("the palette: six hues, the default first", () => {
		expect(MANAGER_PALETTE.map((p) => p.hue)).toEqual([341, 35, 95, 160, 210, 265]);
		expect(MANAGER_PALETTE[0]!.hue).toBe(DEFAULT_MANAGER_HUE);
	});
});

describe("[opinión] (§4.2)", () => {
	it("is always marked, says whose it is, and adds no source", () => {
		setManager(REF);
		setManagerIdentity({ displayName: "Ada", hue: 265 });
		expect(lineLook({ kind: "opinión", length: 0 }, true)).toEqual({
			mark: "opinión",
			prov: "opinión de Ada, no un dato registrado",
		});
		const box = provenanceBlock(
			"- [hecho] Se mergeó el PR #40.\n\n**Mi lectura**\n\n- [opinión] Si respondés #43 hoy, puede estar el viernes.",
		);
		const items = [...box.querySelectorAll("li")];
		expect(items[1]!.querySelector(".mgr-mark")?.textContent).toBe("opinión");
		expect(items[1]!.textContent).toBe(
			"opinión Si respondés #43 hoy, puede estar el viernes. — opinión de Ada, no un dato registrado",
		);
		expect(box.querySelector(".mgr-prov-btn")?.textContent).toBe("Leyó 1 fuente ▾");
		expect(box.querySelector(".mgr-prov-block")?.textContent).toBe("Fuentes: PR #40");
	});
});
