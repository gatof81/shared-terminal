// savedPage.ts — a project's «Guardados» (#147, design #141 §4) at
// `#/projects/<pid>/saved`, the rail's row under «Biblioteca»: the saved
// list (savedList.ts) of that project, with the header every project page
// has (‹ back to the project, title, the project's name).

import { projectName } from "./projectDirectory.js";
import { navigateProject, projectRouteHash } from "./router.js";
import { SavedList } from "./savedList.js";
import { openSaved } from "./searchDialog.js";
import { el, syncChildren } from "./ui.js";

export const savedHeader = el("div", "pv-header ps-topic-head saved-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver al proyecto");
back.title = "Volver al proyecto";
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title", "Guardados");
titleEl.id = "ps-saved-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub");
titles.append(titleEl, subEl);
savedHeader.append(back, titles);
back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid }, { replace: true });
});

const root = el("div", "pset saved-page");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", titleEl.id);
const scroller = el("div", "pset-scroll");
const column = el("div", "pset-col");
scroller.append(column);
const list = new SavedList((m) => openSaved(m));
column.append(list.root);

let pid: string | null = null;
let headerInPage = true;

export function savedPage(projectId: string): HTMLElement {
	if (pid !== projectId) {
		pid = projectId;
		back.href = projectRouteHash({ projectId });
		list.show(projectId);
	}
	render();
	return root;
}

export function suspendSaved(): void {
	if (pid === null) return;
	pid = null;
	list.hide();
}

/** The header on a phone goes into the app's header (placeSpace). */
export function placeSavedHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && savedHeader.parentElement === root) savedHeader.remove();
	if (pid) render();
}

function render(): void {
	if (!pid) return;
	const name = projectName(pid) ?? "";
	if (subEl.textContent !== name) subEl.textContent = name;
	syncChildren(root, [...(headerInPage ? [savedHeader] : []), scroller]);
}
