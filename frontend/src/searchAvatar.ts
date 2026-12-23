// searchAvatar.ts — an agent's avatar outside a thread (search results, the
// saved list): the thread's own (`acp-avatar` + its hue), decorative.

import { agentHue, agentInitial } from "./acpModel.js";
import { el } from "./ui.js";

export function agentAvatar(name: string): HTMLElement {
	if (!name || name === "owner") {
		const a = el("span", "acp-avatar acp-avatar-me", "V");
		a.setAttribute("aria-hidden", "true");
		return a;
	}
	const a = el("span", "acp-avatar", agentInitial(name));
	a.style.setProperty("--acp-hue", String(agentHue(name)));
	a.setAttribute("aria-hidden", "true");
	return a;
}
