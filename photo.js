// Reads a chess position from a screenshot of a flat 2D board (Chess.com, Lichess, apps…).
// Runs in the browser: no server, no AI. It finds the 8×8 grid, then compares each piece's
// outline with outlines from several common piece sets.

const FILES = "abcdefgh";
const LILA = "https://cdn.jsdelivr.net/gh/lichess-org/lila@master/public/piece/";
const SETS = ["cburnett", "merida", "alpha", "california", "cardinal", "staunty", "maestro", "tatiana", "companion", "chessnut"];
const N = 24;           // outline grid size used for comparing shapes
const TYPES = "kqrbnp";

const loadImg = src => new Promise((res, rej) => {
  const i = new Image(); i.crossOrigin = "anonymous";
  i.onload = () => res(i); i.onerror = rej; i.src = src;
});

/* ---------- shape description ---------- */
function describe(mask, w, h, size) {
  let minX = w, minY = h, maxX = -1, maxY = -1, area = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) {
    area++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (!area) return null;
  const bw = maxX - minX + 1, bh = maxY - minY + 1, side = Math.max(bw, bh);
  const ox = minX - (side - bw) / 2, oy = minY - (side - bh) / 2;
  const grid = new Float32Array(N * N), sub = 3;
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
    let hit = 0;
    for (let sy = 0; sy < sub; sy++) for (let sx = 0; sx < sub; sx++) {
      const x = Math.floor(ox + (gx + (sx + .5) / sub) * side / N), y = Math.floor(oy + (gy + (sy + .5) / sub) * side / N);
      if (x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x]) hit++;
    }
    grid[gy * N + gx] = hit / (sub * sub);
  }
  return { grid, relW: bw / size, relH: bh / size, area: area / (size * size) };
}
function shapeDist(a, b) {
  let d = 0;
  for (let i = 0; i < N * N; i++) d += Math.abs(a.grid[i] - b.grid[i]);
  return d / (N * N) + 1.2 * Math.abs(a.relH - b.relH) + 0.6 * Math.abs(a.relW - b.relW);
}

/* Shapes learned from the user's own corrected pictures (saved in this browser). */
const LEARN_KEY = "chess-move-helper-shapes", LEARN_MAX = 320;
const pack = grid => btoa(String.fromCharCode(...Array.from(grid, v => Math.round(v * 255))));
const unpack = str => Float32Array.from(atob(str), ch => ch.charCodeAt(0) / 255);
function loadLearned() {
  try {
    return (JSON.parse(localStorage.getItem(LEARN_KEY)) || [])
      .map(t => ({ type: t.t, relW: t.w, relH: t.h, grid: unpack(t.g), learned: true }));
  } catch { return []; }
}
let learned = loadLearned();
/** Remember the pieces of a picture the user has checked. `shapes` comes from readBoardImage. */
export function learnShapes(shapes, pieces) {
  for (const [sq, shape] of Object.entries(shapes || {})) {
    const p = pieces[sq];
    if (p) learned.push({ type: p.type, relW: shape.relW, relH: shape.relH, grid: shape.grid, learned: true });
  }
  learned = learned.slice(-LEARN_MAX);
  try {
    localStorage.setItem(LEARN_KEY, JSON.stringify(learned.map(t => ({ t: t.type, w: +t.relW.toFixed(3), h: +t.relH.toFixed(3), g: pack(t.grid) }))));
  } catch { /* storage full: keep the shapes for this visit only */ }
}

let templatesPromise = null;
function getTemplates() {
  if (templatesPromise) return templatesPromise;
  templatesPromise = (async () => {
    const S = 64, c = document.createElement("canvas");
    c.width = c.height = S;
    const ctx = c.getContext("2d", { willReadFrequently: true }), out = [];
    await Promise.all(SETS.flatMap(set => [...TYPES].map(async t => {
      let img;
      try { img = await loadImg(`${LILA}${set}/w${t.toUpperCase()}.svg`); } catch { return; }
      ctx.clearRect(0, 0, S, S); ctx.drawImage(img, 0, 0, S, S);
      const d = ctx.getImageData(0, 0, S, S).data, m = new Uint8Array(S * S);
      for (let i = 0; i < S * S; i++) m[i] = d[i * 4 + 3] > 128 ? 1 : 0;
      const f = describe(m, S, S, S);
      if (f) out.push({ type: t, set, ...f });
    })));
    if (!out.length) { templatesPromise = null; throw new Error("Couldn't load piece shapes (are you offline?)"); }
    return out;
  })();
  return templatesPromise;
}

/* ---------- finding the board grid ---------- */
const lineAt = (P, x) => { const i = Math.round(x); return Math.max(P[i - 1] || 0, P[i] || 0, P[i + 1] || 0); };
function searchGrid(P, len, smin, smax, oMin = 0, oMax = Infinity) {
  const found = [];
  for (let s = smin; s <= smax; s += 0.5) {
    for (let o = Math.max(0, oMin); o + 8 * s <= len + 1 && o <= oMax; o++) {
      // all 9 lines (the outer edge too) should be strong, the middles of squares weak
      let on = 0, off = 0;
      for (let k = 0; k <= 8; k++) on += lineAt(P, o + k * s);
      for (let k = 1; k <= 8; k++) off += lineAt(P, o + (k - .5) * s);
      found.push({ o, s, score: on - off * 9 / 8 });
    }
  }
  found.sort((a, b) => b.score - a.score);
  // keep a few clearly different candidates
  const top = [];
  for (const f of found) {
    if (top.every(t => Math.abs(t.o - f.o) > t.s / 2 || Math.abs(t.s - f.s) > t.s * .1)) top.push(f);
    if (top.length >= 6) break;
  }
  return top;
}
function projections(px, W, H, x0 = 0, x1 = W, y0 = 0, y1 = H) {
  const P = new Float32Array(W), Q = new Float32Array(H), T = 30;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1 - 1; x++) {
    const i = (y * W + x) * 4, j = i + 4;
    if (Math.abs(px[i] - px[j]) + Math.abs(px[i + 1] - px[j + 1]) + Math.abs(px[i + 2] - px[j + 2]) > T) P[x]++;
  }
  for (let y = y0; y < y1 - 1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4, j = i + W * 4;
    if (Math.abs(px[i] - px[j]) + Math.abs(px[i + 1] - px[j + 1]) + Math.abs(px[i + 2] - px[j + 2]) > T) Q[y]++;
  }
  return { P, Q };
}
/* How much a grid looks like a chessboard: neighbouring squares differ, every other square matches. */
function checkerScore(px, W, H, x, y, sx, sy) {
  if (x < 0 || y < 0 || x + 8 * sx > W + 1 || y + 8 * sy > H + 1) return -Infinity;
  const col = [];
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    // sample just inside a corner of the square: usually background even when a piece is there
    const c = [0, 0, 0];
    for (const [fx, fy] of [[.1, .1], [.9, .1], [.1, .9], [.9, .9]]) {
      const k = (Math.min(H - 1, Math.floor(y + (j + fy) * sy)) * W + Math.min(W - 1, Math.floor(x + (i + fx) * sx))) * 4;
      c[0] += px[k] / 4; c[1] += px[k + 1] / 4; c[2] += px[k + 2] / 4;
    }
    col.push(c);
  }
  const d = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  let diff = 0, same = 0;
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const c = col[j * 8 + i];
    if (i < 7) diff += d(c, col[j * 8 + i + 1]);
    if (j < 7) diff += d(c, col[(j + 1) * 8 + i]);
    if (i < 7 && j < 7) same += d(c, col[(j + 1) * 8 + i + 1]);
  }
  return diff / 112 - same / 49;
}
function findBoard(px, W, H) {
  const smin = Math.max(10, Math.min(W, H) * 0.15 / 8), smax = Math.min(W, H) / 8;
  const { P, Q } = projections(px, W, H);
  let best = null;
  for (const cx of searchGrid(P, W, smin, smax)) {
    for (const cy of searchGrid(Q, H, Math.max(smin, cx.s * .97), Math.min(smax, cx.s * 1.03)).slice(0, 3)) {
      const lines = (cx.score + cy.score) / (9 * 8 * (cx.s + cy.s) / 2);       // 0..~1
      const checker = checkerScore(px, W, H, cx.o, cy.o, cx.s, cy.s) / 255;   // 0..~1
      const score = lines + 2 * checker;
      if (!best || score > best.score) best = { x: cx.o, y: cy.o, sx: cx.s, sy: cy.s, score, checker };
    }
  }
  if (!best) return null;
  // refine using only the board area
  const x0 = Math.max(0, Math.floor(best.x - best.sx / 2)), x1 = Math.min(W, Math.ceil(best.x + 8.5 * best.sx));
  const y0 = Math.max(0, Math.floor(best.y - best.sy / 2)), y1 = Math.min(H, Math.ceil(best.y + 8.5 * best.sy));
  const r = projections(px, W, H, x0, x1, y0, y1);
  const [rx] = searchGrid(r.P, W, best.sx * .97, best.sx * 1.03, best.x - best.sx / 2, best.x + best.sx / 2);
  const [ry] = searchGrid(r.Q, H, best.sy * .97, best.sy * 1.03, best.y - best.sy / 2, best.y + best.sy / 2);
  const out = { x: rx ? rx.o : best.x, y: ry ? ry.o : best.y, sx: rx ? rx.s : best.sx, sy: ry ? ry.s : best.sy };
  // a real board shows strong lines between squares: reject weak matches
  const strength = (rx ? rx.score : 0) / (9 * 8 * out.sy);
  return strength > 0.2 && checkerScore(px, W, H, out.x, out.y, out.sx, out.sy) > 12 ? out : null;
}

/* ---------- one square ---------- */
const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
function readSquare(px, W, bx, by, bw, bh, full, other) {
  const w = Math.max(8, Math.round(bw)), h = Math.max(8, Math.round(bh));
  const rgb = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((Math.floor(by + y * bh / h)) * W + Math.floor(bx + x * bw / w)) * 4, o = (y * w + x) * 3;
    rgb[o] = px[i]; rgb[o + 1] = px[i + 1]; rgb[o + 2] = px[i + 2];
  }
  // background = most common colour on the square's edge
  const ring = Math.max(2, Math.round(w * .06)), counts = new Map();
  const onRing = (x, y) => x < ring || y < ring || x >= w - ring || y >= h - ring;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (onRing(x, y)) {
    const o = (y * w + x) * 3, k = (rgb[o] >> 4) << 8 | (rgb[o + 1] >> 4) << 4 | (rgb[o + 2] >> 4);
    const c = counts.get(k) || [0, 0, 0, 0]; c[0]++; c[1] += rgb[o]; c[2] += rgb[o + 1]; c[3] += rgb[o + 2]; counts.set(k, c);
  }
  let bg = null;
  for (const c of counts.values()) if (!bg || c[0] > bg[0]) bg = c;
  const bgc = [bg[1] / bg[0], bg[2] / bg[0], bg[3] / bg[0]];
  // Coordinates (a–h, 1–8) sit in square corners, drawn in the other square colour: count them as background there.
  const cz = 0.27;
  const isBg = o => {
    if (Math.abs(rgb[o] - bgc[0]) + Math.abs(rgb[o + 1] - bgc[1]) + Math.abs(rgb[o + 2] - bgc[2]) < 55) return true;
    if (!other) return false;
    const p = o / 3, x = p % w, y = (p - x) / w;
    const corner = (x < w * cz || x >= w * (1 - cz)) && (y < h * cz || y >= h * (1 - cz));
    return corner && Math.abs(rgb[o] - other[0]) + Math.abs(rgb[o + 1] - other[1]) + Math.abs(rgb[o + 2] - other[2]) < 60;
  };
  // flood the background in from the edges; whatever it can't reach is a piece (holes filled)
  const seen = new Uint8Array(w * h), stack = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && isBg((y * w + x) * 3)) { seen[y * w + x] = 1; stack.push(y * w + x); }
  while (stack.length) {
    const p = stack.pop(), x = p % w, y = (p - x) / w;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (!seen[q] && isBg(q * 3)) { seen[q] = 1; stack.push(q); }
    }
  }
  // keep only the biggest blob (drops coordinate letters and dots)
  const label = new Int32Array(w * h).fill(-1);
  let bestLabel = -1, bestSize = 0, n = 0;
  for (let p = 0; p < w * h; p++) {
    if (seen[p] || label[p] >= 0) continue;
    let size = 0; const st = [p]; label[p] = n;
    while (st.length) {
      const c = st.pop(), x = c % w, y = (c - x) / w; size++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (!seen[q] && label[q] < 0) { label[q] = n; st.push(q); }
      }
    }
    if (size > bestSize) { bestSize = size; bestLabel = n; }
    n++;
  }
  const result = { bg: bgc };
  if (bestSize < w * h * 0.05) return result;
  const mask = new Uint8Array(w * h);
  let light = 0;
  for (let p = 0; p < w * h; p++) if (label[p] === bestLabel) {
    mask[p] = 1;
    if (lum(rgb[p * 3], rgb[p * 3 + 1], rgb[p * 3 + 2]) > 150) light++;
  }
  const f = describe(mask, w, h, full * w / bw);
  // ignore thin frames left by square edges, and specks
  if (!f || f.relH < 0.3 || f.relW < 0.2 || bestSize / (f.relW * f.relH * (full * w / bw) ** 2) < 0.15) return result;
  result.shape = f;
  result.light = light / bestSize;
  return result;
}

/* ---------- whole board ---------- */
export async function readBoardImage(img) {
  const templates = await getTemplates();
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const sc = Math.min(1, 1000 / Math.max(iw, ih)), W = Math.round(iw * sc), H = Math.round(ih * sc);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;
  const g = findBoard(px, W, H);
  if (!g) return null;

  // the two square colours, from just inside the corners of every square
  const parity = [[], []];
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++)
    for (const [fx, fy] of [[.12, .5], [.88, .5], [.5, .12]]) {
      const k = (Math.floor(g.y + (j + fy) * g.sy) * W + Math.floor(g.x + (i + fx) * g.sx)) * 4;
      parity[(i + j) % 2].push([px[k], px[k + 1], px[k + 2]]);
    }
  const median = list => [0, 1, 2].map(c => list.map(v => v[c]).sort((a, b) => a - b)[list.length >> 1]);
  const squareColor = parity.map(median);

  const cells = [];
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const inX = Math.max(2, g.sx * .04), inY = Math.max(2, g.sy * .04);
    const r = readSquare(px, W, g.x + i * g.sx + inX, g.y + j * g.sy + inY, g.sx - 2 * inX, g.sy - 2 * inY, g.sx, squareColor[(i + j + 1) % 2]);
    r.i = i; r.j = j;
    if (r.shape) {
      const byType = {};
      for (const t of [...templates, ...learned]) { const d = shapeDist(r.shape, t) * (t.learned ? 0.8 : 1); if (!(t.type in byType) || d < byType[t.type]) byType[t.type] = d; }
      r.ranked = Object.entries(byType).sort((a, b) => a[1] - b[1]);
      r.type = r.ranked[0][0];
    }
    cells.push(r);
  }
  const pieces = cells.filter(c => c.type);
  if (pieces.length < 2 || pieces.length > 32) return null;

  // White or black: split the pieces into a lighter and a darker group.
  const vals = pieces.map(p => p.light).sort((a, b) => a - b);
  let lo = vals[0], hi = vals[vals.length - 1];
  for (let it = 0; it < 20; it++) {
    const mid = (lo + hi) / 2, a = vals.filter(v => v <= mid), b = vals.filter(v => v > mid);
    if (!a.length || !b.length) break;
    lo = a.reduce((s, v) => s + v, 0) / a.length; hi = b.reduce((s, v) => s + v, 0) / b.length;
  }
  const cut = hi - lo > 0.12 ? Math.min(0.5, Math.max(0.2, (lo + hi) / 2)) : 0.27;
  for (const p of pieces) p.color = p.light > cut ? "w" : "b";

  // Which way up? White pieces usually sit at the bottom unless the board is flipped.
  let up = 0;
  for (const p of pieces) up += (p.j >= 4 ? 1 : -1) * (p.color === "w" ? 1 : -1) * (p.type === "k" ? 3 : 1);
  const flipped = up < 0;
  const sqName = c => flipped ? FILES[7 - c.i] + (c.j + 1) : FILES[c.i] + (8 - c.j);

  // Make the result possible: one king each, no pawns on the first or last row.
  for (const col of ["w", "b"]) {
    const mine = pieces.filter(p => p.color === col), kings = mine.filter(p => p.type === "k");
    const kingScore = p => p.ranked.find(r => r[0] === "k")[1];
    if (kings.length !== 1 && mine.length) {
      const k = (kings.length ? kings : mine).sort((a, b) => kingScore(a) - kingScore(b))[0];
      for (const p of kings) if (p !== k) p.type = p.ranked.find(r => r[0] !== "k")[0];
      k.type = "k";
    }
  }
  for (const p of pieces) {
    const rank = +sqName(p)[1];
    if (p.type === "p" && (rank === 1 || rank === 8)) p.type = p.ranked.find(r => r[0] !== "p" && r[0] !== "k")[0];
  }

  // Whose turn: the highlighted last-move square that holds a piece shows who just moved.
  let turn = null;
  const typical = [0, 1].map(par => {
    const cols = cells.filter(c => (c.i + c.j) % 2 === par).map(c => c.bg);
    return [0, 1, 2].map(k => cols.map(c => c[k]).sort((a, b) => a - b)[cols.length >> 1]);
  });
  const lit = cells.filter(c => {
    const t = typical[(c.i + c.j) % 2];
    return Math.abs(c.bg[0] - t[0]) + Math.abs(c.bg[1] - t[1]) + Math.abs(c.bg[2] - t[2]) > 45;
  });
  const litPieces = lit.filter(c => c.type);
  if (lit.length >= 1 && lit.length <= 3 && litPieces.length === 1) turn = litPieces[0].color === "w" ? "b" : "w";

  const out = {}, shapes = {};
  for (const p of pieces) { out[sqName(p)] = { type: p.type, color: p.color }; shapes[sqName(p)] = p.shape; }
  return { pieces: out, shapes, flipped, turn, grid: g, scale: sc };
}
