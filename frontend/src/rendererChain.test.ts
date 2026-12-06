import { describe, expect, it, vi } from "vitest";
import {
	createRendererChain,
	GPU_HEALTHY_MS,
	type GpuRenderer,
	MAX_GPU_RETRIES,
} from "./rendererChain.js";

class FakeAddon implements GpuRenderer {
	disposed = false;
	private listener: (() => void) | null = null;
	dispose() {
		this.disposed = true;
	}
	onContextLoss(l: () => void) {
		this.listener = l;
	}
	lose() {
		this.listener?.();
	}
}

function setup(opts: { failCreate?: () => boolean; failLoad?: () => boolean } = {}) {
	let t = 0;
	const created: FakeAddon[] = [];
	const loaded: FakeAddon[] = [];
	const onChange = vi.fn();
	const onGiveUp = vi.fn();
	const chain = createRendererChain<FakeAddon>({
		create: () => {
			if (opts.failCreate?.()) throw new Error("no webgl2");
			const a = new FakeAddon();
			created.push(a);
			return a;
		},
		load: (a) => {
			if (opts.failLoad?.()) throw new Error("load failed");
			loaded.push(a);
		},
		onChange,
		onGiveUp,
		now: () => t,
	});
	const live = () => loaded.filter((a) => !a.disposed);
	return { chain, created, loaded, live, onChange, onGiveUp, advance: (ms: number) => (t += ms) };
}

describe("rendererChain", () => {
	it("loads one addon at start without a change or a notice", () => {
		const s = setup();
		expect(s.live()).toHaveLength(1);
		expect(s.chain.current()).toBe(s.loaded[0]);
		expect(s.onChange).not.toHaveBeenCalled();
		expect(s.onGiveUp).not.toHaveBeenCalled();
	});

	it("loss → DOM silently; retry → a new addon, GPU again", () => {
		const s = setup();
		s.loaded[0].lose();
		expect(s.loaded[0].disposed).toBe(true);
		expect(s.chain.current()).toBeNull();
		expect(s.onChange).toHaveBeenCalledTimes(1);
		expect(s.onGiveUp).not.toHaveBeenCalled();

		expect(s.chain.retry()).toBe(true);
		expect(s.live()).toHaveLength(1);
		expect(s.chain.current()).toBe(s.loaded[1]);
		expect(s.onChange).toHaveBeenCalledTimes(2);
		expect(s.onGiveUp).not.toHaveBeenCalled();
	});

	it("never more than one live addon: retry while live loads nothing", () => {
		const s = setup();
		expect(s.chain.retry()).toBe(true);
		expect(s.chain.retry()).toBe(true);
		expect(s.created).toHaveLength(1);
		expect(s.live()).toHaveLength(1);
		expect(s.onChange).not.toHaveBeenCalled();
	});

	it("a late loss of a replaced addon is ignored", () => {
		const s = setup();
		const first = s.loaded[0];
		first.lose();
		s.chain.retry();
		first.lose();
		expect(s.chain.current()).toBe(s.loaded[1]);
		expect(s.live()).toHaveLength(1);
	});

	it("stops after MAX_GPU_RETRIES quick deaths and says so once", () => {
		const s = setup();
		for (let i = 0; i < MAX_GPU_RETRIES; i++) {
			s.chain.current()?.lose();
			expect(s.chain.retry()).toBe(true);
		}
		s.chain.current()?.lose();
		expect(s.onGiveUp).toHaveBeenCalledTimes(1);
		expect(s.chain.retry()).toBe(false);
		expect(s.chain.retry()).toBe(false);
		expect(s.created).toHaveLength(MAX_GPU_RETRIES + 1);
		expect(s.live()).toHaveLength(0);
		expect(s.onGiveUp).toHaveBeenCalledTimes(1);
	});

	it("a context that lived healthyMs resets the count (backgrounded phone)", () => {
		const s = setup();
		for (let i = 0; i < MAX_GPU_RETRIES * 3; i++) {
			s.advance(GPU_HEALTHY_MS);
			s.chain.current()?.lose();
			expect(s.chain.retry()).toBe(true);
		}
		expect(s.onGiveUp).not.toHaveBeenCalled();
		expect(s.live()).toHaveLength(1);
	});

	it("WebGL unavailable at start: DOM, one notice, no retries", () => {
		const s = setup({ failCreate: () => true });
		expect(s.chain.current()).toBeNull();
		expect(s.onGiveUp).toHaveBeenCalledTimes(1);
		expect(s.onGiveUp).toHaveBeenCalledWith("addon init failed");
		expect(s.chain.retry()).toBe(false);
		expect(s.onGiveUp).toHaveBeenCalledTimes(1);
	});

	it("a load that throws disposes the half-live addon", () => {
		let fail = false;
		const s = setup({ failLoad: () => fail });
		s.loaded[0].lose();
		fail = true;
		expect(s.chain.retry()).toBe(false);
		expect(s.created[1].disposed).toBe(true);
		expect(s.chain.current()).toBeNull();
		// Failed retries count against the cap too.
		for (let i = 0; i < MAX_GPU_RETRIES; i++) s.chain.retry();
		expect(s.onGiveUp).toHaveBeenCalledTimes(1);
		const before = s.created.length;
		s.chain.retry();
		expect(s.created).toHaveLength(before);
	});

	it("drop() is a loss of the live addon", () => {
		const s = setup();
		s.chain.drop("atlas clear failed");
		expect(s.loaded[0].disposed).toBe(true);
		expect(s.chain.current()).toBeNull();
		expect(s.chain.retry()).toBe(true);
	});

	it("dispose() releases the addon and stops retries", () => {
		const s = setup();
		s.chain.dispose();
		expect(s.loaded[0].disposed).toBe(true);
		expect(s.chain.retry()).toBe(false);
		expect(s.created).toHaveLength(1);
	});
});
