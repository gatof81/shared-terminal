/**
 * Rack: a cabinet of six session blades on a plinth, one already half out.
 * The blade under the pointer slides out on the 700ms lift curve; its
 * neighbours follow a little, staggered outwards from it. Each blade has a
 * handle and one status light; the chosen blade's light is the bright mark.
 * The slider is the stagger, in ms.
 *
 * The pattern: one of many. Tweens, a stagger by distance, and a hit test
 * on the blades' REST fronts, so a blade sliding out cannot flip the choice.
 * Blades are painted bottom to top: a higher blade covers the top of the one
 * under it, and a lower blade pulled out lies below it on screen.
 */
const {
  Cam, clamp, facing, fit, poly, proj, rings, rrect, prism,
  tdone, tset, tval, tween, disposer, mk, place, pointer, put, solid, register,
} = HL;

const N = 6, DX = 70, W = 118, BH = 12, GAP = 2, OUT = 34, NEAR = [OUT, 9, 3];
const REST = [0, 3, 0, 20, 0, 2], LIT = 3;
const Z0 = 0, ZTOP = N * (BH + GAP);

const zOf = (i) => Z0 + i * (BH + GAP);

/** One blade's front, at depth x: the handle's two outlines and where its light sits. */
function front(P, x, z) {
  const on = (ring) => ring.map((q) => P(x, q.u, q.v));
  const zm = z + BH / 2;
  return {
    handle: poly(on(rrect(W / 2 - 16, zm - 2.6, W / 2 + 16, zm + 2.6, 2.6, 4))),
    grip: poly(on(rrect(W / 2 - 13, zm - 1, W / 2 + 13, zm + 1, 1, 4))),
    led: P(x, W - 12, zm),
  };
}

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  let stag = value;

  // Fitted to the cabinet with the nearest blade fully out, so no pose leaves the frame.
  const C = Cam(45, 0.5, 1.5);
  fit(C, [[-5, -5, -8], [DX + OUT, W + 5, 0], [DX + 5, W + 5, -8], [-5, W + 5, ZTOP + 6], [DX + 5, -5, ZTOP + 6]], 200, 166);
  const P = proj(C), fr = facing(C);

  const g = mk("g", {}, svg);
  const [pR, pI] = rings(-5, -6, DX + 5, W + 6, 5, 1.6);
  put(solid(g), prism(P, fr, pR, pI, -8, 0));

  // the far post stands behind every blade; the near one is painted after them
  const post = (y0, y1) => { const [r, n] = rings(DX - 1, y0, DX + 5, y1, 1.6, 0.8); return prism(P, fr, r, n, 0, ZTOP); };
  put(solid(g), post(-6, -1));
  const blades = [];
  for (let i = 0; i < N; i++) {
    const grp = mk("g", {}, g);
    const s = solid(grp);
    s.sil.classList.add("sil");
    const handle = mk("path", { class: "nf" }, grp), grip = mk("path", { class: "nf lo" }, grp);
    const led = mk("circle", { r: 1.6, class: "dot " + (i === LIT ? "" : "off") }, grp);
    blades.push({ s, handle, grip, led, x: tween(REST[i]), last: null });
  }
  put(solid(g), post(W + 1, W + 6));
  const [cR, cI] = rings(-5, -6, DX + 5, W + 6, 5, 1.6);
  put(solid(g), prism(P, fr, cR, cI, ZTOP, ZTOP + 3));

  function draw(i, d) {
    const b = blades[i];
    if (b.last === d) return;
    b.last = d;
    const z = zOf(i), [ring, inner] = rings(d, 0, d + DX, W, 3, 1.2);
    put(b.s, prism(P, fr, ring, inner, z, z + BH));
    const f = front(P, d + DX, z);
    b.handle.setAttribute("d", f.handle);
    b.grip.setAttribute("d", f.grip);
    place(b.led, f.led);
  }

  // Hit: the screen centre of each blade's REST front. They never move, and nothing draws them.
  const centre = REST.map((d, i) => P(d + DX, W / 2, zOf(i) + BH / 2));
  const xs = [P(-5, W + 5, 0)[0], P(DX + 5, -5, 0)[0]];
  const step = Math.abs(centre[1][1] - centre[0][1]);
  function hit([x, y]) {
    if (x < Math.min(...xs) || x > Math.max(...xs) + 30) return -1;
    let best = -1, dist = Infinity;
    centre.forEach((c, i) => { const e = Math.abs(y - c[1]); if (e < dist) { dist = e; best = i; } });
    return dist <= step * 0.75 ? best : -1;
  }

  const B = register(stage, (_dt, now) => {
    let moving = false;
    blades.forEach((b, i) => { draw(i, tval(b.x, now)); if (!tdone(b.x, now)) moving = true; });
    return moving;
  });
  bag.add(B.unregister);

  let act = -1;
  /** Slides blade a out (-1 puts them back to rest); the stagger spreads out from the blade chosen, or the one let go. */
  function setActive(a) {
    if (a === act) return;
    const now = performance.now(), from = a >= 0 ? a : act;
    act = a;
    blades.forEach((b, i) => {
      const k = Math.abs(i - from), to = a < 0 ? REST[i] : NEAR[clamp(Math.abs(i - a), 0, 3)] ?? 0;
      tset(b.x, to, now, k * stag);
      b.s.sil.classList.toggle("hi", i === a);
      b.led.setAttribute("class", "dot" + ((a < 0 ? i === LIT : i === a) ? "" : " off"));
    });
    read.textContent = a < 0 ? "rest" : "sesión " + (N - a);
    B.wake();
  }

  bag.add(pointer(stage, { move: (p) => setActive(hit(p)), leave: () => setActive(-1) }));
  bag.add(() => svg.replaceChildren());

  return {
    set: (v) => { stag = v; },
    destroy: bag.dispose,
  };
}

hairline({
  name: "rack",
  means: "A cabinet of session blades: the one under the pointer slides out, and its neighbours follow a little in turn.",
  rules: [1, 2, 5, 8],
  range: [0, 45, 90],
  tour: [[150, 150], [170, 205], [170, 120], null],
  mount,
});
