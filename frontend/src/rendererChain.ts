/**
 * rendererChain.ts — the terminal's GPU renderer (WebGL addon) with a
 * bounded way back after a lost context.
 *
 * What the addon does on its own (@xterm/addon-webgl 0.19,
 * WebglRenderer.ts): on `webglcontextlost` it calls preventDefault and
 * waits 3 s; if `webglcontextrestored` arrives in that window it rebuilds
 * its GL state itself and nothing reaches us. Only when the context is
 * NOT back after 3 s does it fire `onContextLoss`, and then the addon is
 * useless: we dispose it and xterm draws with its DOM renderer, which
 * needs no addon. Dispose removes the addon's canvas from the DOM.
 *
 * Measured in Chromium (headless, 2026-12-06): a context evicted by the
 * live-context cap is never restored — not while its canvas stays in the
 * DOM, not after the other contexts are released, and a detached canvas
 * only gets `webglcontextrestored` when the page itself calls
 * `WEBGL_lose_context.restoreContext()`. So waiting for the browser's
 * restore event is not a way back; loading a NEW addon (a new context) is.
 *
 * When to try again is the caller's call (the tab became visible, the
 * terminal tab was activated): never right after a loss, because a new
 * context may evict another terminal's — retrying only for the terminal
 * the person is looking at keeps that from ping-ponging. The count of
 * consecutive failures bounds a driver that always fails: after
 * `maxRetries` reloads that died again we stop and say so once. A context
 * that lived `healthyMs` before dying was not the driver failing (the
 * phone backgrounded the app, a long session) and resets the count.
 *
 * A leaf module (no xterm import) so the policy is unit-testable.
 */

export interface GpuRenderer {
	dispose(): void;
	onContextLoss(listener: () => void): unknown;
}

export interface RendererChainOptions<A extends GpuRenderer> {
	/** Construct the addon (may throw: no WebGL2). */
	create: () => A;
	/** Activate it on the terminal (may throw after construction). */
	load: (addon: A) => void;
	/** The renderer changed (GPU ⇄ DOM): the device cell may differ, refit. */
	onChange: () => void;
	/** We stopped trying: the terminal stays on the DOM renderer. Once. */
	onGiveUp: (reason: string) => void;
	maxRetries?: number;
	healthyMs?: number;
	now?: () => number;
}

export interface RendererChain<A extends GpuRenderer> {
	/** The live addon, or null on the DOM renderer. */
	current(): A | null;
	/** Load a new addon if we're on DOM and still allowed to. True if one is live after the call. */
	retry(): boolean;
	/** The live addon proved unusable (e.g. atlas clear threw): same as a loss. */
	drop(reason: string): void;
	dispose(): void;
}

export const MAX_GPU_RETRIES = 3;
export const GPU_HEALTHY_MS = 60_000;

export function createRendererChain<A extends GpuRenderer>(
	opts: RendererChainOptions<A>,
): RendererChain<A> {
	const maxRetries = opts.maxRetries ?? MAX_GPU_RETRIES;
	const healthyMs = opts.healthyMs ?? GPU_HEALTHY_MS;
	const now = opts.now ?? Date.now;
	let live: A | null = null;
	let loadedAt = 0;
	let failures = 0;
	let gaveUp = false;
	let disposed = false;

	const giveUp = (reason: string) => {
		if (gaveUp) return;
		gaveUp = true;
		opts.onGiveUp(reason);
	};

	// A failure of the live addon (loss, unusable atlas). Bound to the
	// addon itself so a late loss of an already-replaced addon is ignored.
	const fail = (addon: A, reason: string) => {
		if (live !== addon) return;
		addon.dispose();
		live = null;
		if (now() - loadedAt >= healthyMs) failures = 0;
		failures++;
		console.info(`[terminal] GPU renderer dropped: ${reason} (${failures}/${maxRetries + 1})`);
		opts.onChange();
		if (failures > maxRetries) giveUp(reason);
	};

	// Invariant: at most one addon is ever live — the addon's activation
	// swaps xterm's render service, so a second one must never be loaded.
	const load = (initial: boolean): boolean => {
		if (disposed || gaveUp) return false;
		if (live) return true;
		let addon: A | undefined;
		try {
			const created = opts.create();
			addon = created;
			created.onContextLoss(() => fail(created, "context lost"));
			opts.load(created);
			live = created;
			loadedAt = now();
			if (!initial) {
				console.info("[terminal] GPU renderer re-enabled");
				opts.onChange();
			}
			return true;
		} catch (err) {
			// loadAddon may throw after construction: dispose the half-live
			// addon so its GL context doesn't leak.
			addon?.dispose();
			console.warn("[terminal] WebGL renderer unavailable:", err);
			// Never worked here (no WebGL2, blocklisted GPU): retrying
			// can't change that, so say it once now. A retry that fails
			// counts against the cap like a loss does.
			failures++;
			if (initial || failures > maxRetries) giveUp(initial ? "addon init failed" : "retry failed");
			return false;
		}
	};

	load(true);

	return {
		current: () => live,
		retry: () => load(false),
		drop: (reason) => {
			if (live) fail(live, reason);
		},
		dispose: () => {
			disposed = true;
			live?.dispose();
			live = null;
		},
	};
}
