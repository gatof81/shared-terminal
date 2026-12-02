// sw.js — Web Push service worker (#355, PR 3/3; ACP notices #893).
//
// Intentionally NOT bundled. Vite copies everything under public/ to the
// build output verbatim, so this file ships at the site root (/sw.js) and
// therefore registers at root scope ("/") — a service worker's scope can
// never be broader than its own URL path, so a bundled worker emitted under
// /assets/ could only ever control /assets/*, never the app. Keeping it here,
// as plain JS with no imports, is the only way it can receive push events for
// the whole origin.
//
// This runs in the ServiceWorkerGlobalScope, not a browser window: `self` is
// the registration, and there is no `window`/`document`. Kept dependency-free.
//
// Which kinds of notice a device takes is decided by the SERVER, per
// subscription (it does not send a kind turned off): a push that arrives
// here and is not shown is a «silent push». The one exception is below — a
// visible window of the app on a push service that allows it.

/* global self, clients */

const FALLBACK_TITLE = "Shared Terminal";
const FALLBACK_BODY = "Tenés un aviso nuevo.";
const ICON_URL = "/icons/icon-192.png";

/**
 * Apple's push service (Safari, iOS/iPadOS web apps) requires every push to
 * show a notification: a push handled without one breaks the promise made at
 * subscribe time (`userVisibleOnly`) and WebKit revokes the subscription —
 * with the app in the foreground too (#893 R-B: WebKit «Meet Web Push»,
 * WWDC22). There it is shown always, collapsed by its tag.
 */
function isApplePush(endpoint) {
	try {
		const host = new URL(endpoint).hostname;
		return host === "push.apple.com" || host.endsWith(".push.apple.com");
	} catch {
		return false;
	}
}

/** Whether a window of the app is visible on this device (the badge and Pendientes already show it). */
async function appVisible() {
	const list = await clients.matchAll({ type: "window", includeUncontrolled: true });
	return list.some((c) => c.visibilityState === "visible");
}

async function mustShow() {
	const sub = await self.registration.pushManager.getSubscription().catch(() => null);
	return sub ? isApplePush(sub.endpoint) : true;
}

self.addEventListener("push", (event) => {
	// Some browsers deliver payload-less pushes (keep-alive / test pings from
	// the push service). `event.data.json()` throws on those, so guard the
	// whole parse and fall back to a generic notification rather than letting
	// the handler reject — a rejected push handler shows the browser's own
	// "This site has been updated in the background" notification instead.
	let payload = {};
	if (event.data) {
		try {
			// `null` / a number parse fine and are no payload either.
			const parsed = event.data.json();
			payload = parsed && typeof parsed === "object" ? parsed : {};
		} catch {
			payload = {};
		}
	}

	const title = payload.title || FALLBACK_TITLE;
	const body = payload.body || FALLBACK_BODY;
	const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : undefined;
	const url = typeof payload.url === "string" ? payload.url : undefined;

	event.waitUntil(
		(async () => {
			// With the app on screen the person sees it there; Chrome shows no
			// generic notice while a window of the site is in the foreground.
			if ((await appVisible()) && !(await mustShow())) return;
			await self.registration.showNotification(title, {
				body,
				icon: ICON_URL,
				// One notification per thing: repeated pushes of a session, a
				// question, an interruption or a goal collapse into one.
				tag: payload.tag || sessionId || "shared-terminal",
				data: { sessionId, url, acp: typeof payload.kind === "string" && payload.kind !== "session" },
			});
		})(),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const data = event.notification.data || {};
	const sessionId = data.sessionId;
	const url = typeof data.url === "string" && data.url.startsWith("#/") ? data.url : undefined;

	event.waitUntil(
		(async () => {
			const windowClients = await clients.matchAll({
				type: "window",
				includeUncontrolled: true,
			});

			// Prefer focusing an already-open app window and letting it go
			// there in place, rather than spawning a duplicate tab.
			for (const client of windowClients) {
				if ("focus" in client) {
					await client.focus();
					if (sessionId) client.postMessage({ type: "open-session", sessionId });
					else if (url) client.postMessage({ type: "open-url", url });
					// An ACP notice with nowhere of its own (a question out of a
					// project): Pendientes, which has no address.
					else if (data.acp) client.postMessage({ type: "open-inbox" });
					return;
				}
			}

			// No window open — open the app. The SW is served from the Pages
			// origin, so this lands on the SPA; the hash (a #session=, or the
			// app's own address) opens the right place on boot.
			const target = sessionId
				? `/#session=${encodeURIComponent(sessionId)}`
				: url
					? `/${url}`
					: "/";
			await clients.openWindow(target);
		})(),
	);
});
