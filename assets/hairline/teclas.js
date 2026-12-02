/**
 * Teclas: the terminal's key bar as a small board of keycaps on a plate,
 * esc · tab · ctrl · alt over shift and a long space, and the arrows in their
 * inverted T. Keys near the pointer go down, the nearest most, the press
 * falling off with distance to a floor; the key under the pointer gets the
 * bright edge and goes to the read-out. At rest ↓ is half pressed and lit.
 * The slider is the reach of the press, in world units.
 *
 * The pattern: a field. A spring per key, the pointer read on the ground
 * plane (which never moves), keys told apart by their widths and places,
 * never by a letter. Caps taper: a top smaller than the foot.
 */
const {
  Cam, clamp, facing, fit, hull, lerp, open, poly, proj, unproj, rrect, ringAt, run,
  spring, stepS, disposer, mk, pointer, solid, register,
} = HL;

const H = 9, PLATE = 4, DEPTH = 6, B = 2.4;
// [name, x0, x1, row]; row 0 is the far row
const KEYS = [
  ["esc", 0, 16, 0], ["tab", 18, 42, 0], ["ctrl", 44, 68, 0], ["alt", 70, 86, 0], ["↑", 106, 122, 0],
  ["shift", 0, 30, 1], ["space", 32, 86, 1], ["←", 88, 104, 1], ["↓", 106, 122, 1], ["→", 124, 140, 1],
];
const REST = [0, 0.8, 0, 0, 0, 0, 1.4, 0.6, 4.5, 0.4], LIT = 8;
const Y = [[0, 16], [18, 34]];

/** Terrain's falloff: 1 at the pointer, .31 at 42% of the reach, a floor of .09 beyond it. */
function falloff(d, R) {
  const t = d / R;
  if (t <= 0.42) return lerp(1, 0.31, t / 0.42);
  return t <= 1 ? lerp(0.31, 0.09, (t - 0.42) / 0.58) : 0.09;
}

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  let reach = value;

  const C = Cam(45, 0.5, 2.1);
  fit(C, [[-6, -6, 0], [146, 40, 0], [146, -6, PLATE + H], [-6, 40, PLATE + H]], 200, 170);
  const P = proj(C), fr = facing(C);

  const g = mk("g", {}, svg);
  const plate = solid(g), pRing = rrect(-6, -6, 146, 40, 6, 6), pIn = rrect(-4.4, -4.4, 144.4, 38.4, 4.4, 6);
  plate.sil.setAttribute("d", poly(hull(ringAt(P, pRing, 0).concat(ringAt(P, pRing, PLATE)))));
  plate.cr.setAttribute("d", open(ringAt(P, run(pIn, fr), PLATE)));

  const keys = KEYS.map(([name, x0, x1, row], i) => {
    const [y0, y1] = Y[row];
    const s = solid(g);
    return {
      name, s, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, x0, x1, y0, y1,
      foot: rrect(x0, y0, x1, y1, 3, 4), top: rrect(x0 + 2, y0 + 2, x1 - 2, y1 - 2, 2.4, 4),
      inner: rrect(x0 + 2 + B, y0 + 2 + B, x1 - 2 - B, y1 - 2 - B, 1.2, 4),
      sp: spring(REST[i]), last: null,
    };
  });

  function draw(k) {
    const p = Math.round(k.sp.x * 20) / 20;
    if (k.last === p) return;
    k.last = p;
    const z1 = PLATE + H - p;
    k.s.sil.setAttribute("d", poly(hull(ringAt(P, k.foot, PLATE).concat(ringAt(P, k.top, z1)))));
    k.s.cr.setAttribute("d", open(ringAt(P, run(k.inner, fr), z1)));
  }

  const R = register(stage, (dt) => {
    let moving = false;
    for (const k of keys) { if (stepS(k.sp, dt)) moving = true; draw(k); }
    return moving;
  });
  bag.add(R.unregister);

  let lit = LIT;
  /** Lights one key's silhouette (-1 lights none). */
  function light(i) {
    if (i === lit) return;
    keys.forEach((k, j) => k.s.sil.classList.toggle("hi", j === i));
    lit = i;
  }
  light(-2);
  light(LIT);

  // The pointer is read on the ground plane, which never moves: pressing a key cannot move it from under the pointer.
  function move([sx, sy]) {
    const [x, y] = unproj(C, sx, sy, 0);
    let under = -1;
    keys.forEach((k, i) => {
      k.sp.t = clamp(DEPTH * falloff(Math.hypot(x - k.cx, y - k.cy), reach), 0, DEPTH);
      if (x >= k.x0 && x <= k.x1 && y >= k.y0 && y <= k.y1) under = i;
    });
    light(under);
    read.textContent = under < 0 ? "rest" : keys[under].name;
    R.wake();
  }
  function leave() {
    keys.forEach((k, i) => { k.sp.t = REST[i]; });
    light(LIT);
    read.textContent = "rest";
    R.wake();
  }

  bag.add(pointer(stage, { move, leave }));
  bag.add(() => svg.replaceChildren());

  return {
    set: (v) => { reach = v; },
    destroy: bag.dispose,
  };
}

hairline({
  name: "teclas",
  means: "The terminal's key bar: keys near the pointer go down, the nearest most, and the one under it lights.",
  rules: [1, 3, 8, 9],
  range: [14, 28, 48],
  tour: [[150, 140], [215, 185], [290, 190], null],
  mount,
});
