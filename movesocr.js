// Reads a game's moves from screenshots of a move list (Chess.com, Lichess, apps…).
// Free and in the browser: Tesseract.js reads the text, then a chess-aware search keeps
// the sequence of LEGAL moves that best matches what was read, so misread letters,
// piece icons and stray words on the page don't break it.
import { Chess } from "https://cdn.jsdelivr.net/npm/chess.js@1.0.0/+esm";

const TESSERACT = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js";
let workerPromise = null;
function getWorker(onProgress) {
  if (!workerPromise) workerPromise = (async () => {
    const T = (await import(TESSERACT)).default;
    return T.createWorker("eng", 1, { logger: m => onProgress?.(m) });
  })().catch(e => { workerPromise = null; throw e; });
  return workerPromise;
}

/* Bigger, grey, dark text on light background: what the text reader likes best. */
function prepare(bmp, crop = [0, 0, bmp.width, bmp.height], maxSide = 2400) {
  const [cx, cy, cw, ch] = crop;
  const scale = Math.max(1, Math.min(3, maxSide / Math.max(cw, ch)));
  const c = document.createElement("canvas");
  c.width = Math.round(cw * scale); c.height = Math.round(ch * scale);
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(bmp, cx, cy, cw, ch, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height), px = d.data;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  const dark = sum / (px.length / 4) < 128;
  for (let i = 0; i < px.length; i += 4) {
    let L = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    if (dark) L = 255 - L;
    px[i] = px[i + 1] = px[i + 2] = L;
  }
  x.putImageData(d, 0, 0);
  c.scale = scale;
  return c;
}

const MOVE_LIKE = /^(\W?[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|[O0o]-[O0o])/;
/* Find the parts of the screenshot that may hold the move list: clusters of move-like words, biggest first. */
function moveListAreas(data, scale, W, H) {
  const boxes = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) for (const w of l.words)
    if (MOVE_LIKE.test(w.text.replace(/^\d{1,3}\.+/, ""))) boxes.push(w.bbox);
  if (boxes.length < 4) return [];
  const lh = boxes.map(b => b.y1 - b.y0).sort((a, b) => a - b)[boxes.length >> 1];
  // join boxes that are close to each other
  const parent = boxes.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const near = (a, b) => a.x0 - 10 * lh < b.x1 && b.x0 - 10 * lh < a.x1 && a.y0 - 8 * lh < b.y1 && b.y0 - 8 * lh < a.y1;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (near(boxes[i], boxes[j])) parent[find(i)] = find(j);
  const groups = new Map();
  for (let i = 0; i < boxes.length; i++) { const k = find(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(boxes[i]); }
  // the move list: the group with the most move-like words, preferring tall columns over a few long lines
  const rows = g => new Set(g.map(b => Math.round(b.y0 / lh))).size;
  const ranked = [...groups.values()].filter(g => g.length >= 3).sort((a, b) => (b.length + 2 * rows(b)) - (a.length + 2 * rows(a))).slice(0, 3);
  // Each list is cut out twice: closely (reads cleaner), and with room above and below, because the first or
  // last row is often too badly read to be counted here. The search keeps whichever gives the better game.
  const cut = (best, room) => {
    const x0 = Math.min(...best.map(b => b.x0)) - 4 * lh, x1 = Math.max(...best.map(b => b.x1)) + 1.5 * lh;
    const y0 = Math.min(...best.map(b => b.y0)) - room * lh, y1 = Math.max(...best.map(b => b.y1)) + room * lh;
    const c = v => Math.max(0, v / scale);
    return [c(x0), c(y0), Math.min(W, x1 / scale) - c(x0), Math.min(H, y1 / scale) - c(y0)];
  };
  const areas = ranked.flatMap(g => [cut(g, 1.2), cut(g, 4)]);
  // a picture that is mostly move list: read all of it too
  if (areas.length && areas[1][2] > 0.5 * W && areas[1][3] > 0.6 * H) areas.push([0, 0, W, H]);
  return areas.filter(c => c[2] > 20 && c[3] > 20);
}

/* ---------- comparing a read word with a move ---------- */
// Pairs the text reader often mixes up in move lists.
const LOOKALIKE = new Set(["4a", "4d", "5b", "5d", "6e", "8a",  "4A", "5s", "5S", "6b", "6é", "6G", "1l", "1I", "1i", "1|", "0O", "0o", "oO",
  "c¢", "8B", "3s", "g9", "2z", "2Z", "7T", "e6", "hn", "xX", "xk", "+t"].flatMap(p => [p, p[1] + p[0]]));
function dist(a, b) {
  const m = a.length, n = b.length, D = Array.from({ length: m + 1 }, (_, i) => [i]);
  for (let j = 1; j <= n; j++) D[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    const x = a[i - 1], y = b[j - 1];
    const sub = x === y ? 0 : x.toLowerCase() === y.toLowerCase() ? 0.25 : LOOKALIKE.has(x + y) ? 0.3 : 1;
    D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + sub);
  }
  return D[m][n];
}
const sim = (a, b) => 1 - dist(a, b) / Math.max(a.length, b.length);
// What the text reader usually turns each piece icon into (Lichess / Chess.com icon move lists).
const ICON = { "&": "n", "@": "n", "£": "n", "H": "n", "©": "n", "a": "n", "®": "b", "R": "b", "Q": "b", "E": "r", "B": "r", "W": "q", "Y": "q", "¥": "q", "w": "q", "K": "k", "&": "n" };
function quality(tok, move, icons = false) {
  if (tok.endsWith("?")) return Math.max(quality1(tok.replace(/\?+$/, "7"), move, icons), quality1(tok.replace(/\?+$/, ""), move, icons));
  return quality1(tok, move, icons);
}
function quality1(tok, move, icons) {
  if (icons && move.piece !== "p" && !/^O-O/.test(move.san) && !/^[KQRBN][a-h1-8x]/.test(tok)) {
    // letters in front of the square are unreliable here: compare only what follows the icon
    const bare = move.san.replace(/[+#]/g, "").slice(1);
    let q = Math.max(sim(tok, bare) - 0.08, tok.length > 1 ? sim(tok.slice(1), bare) : 0);
    if (tok.length > bare.length && ICON[tok[0]]) q += ICON[tok[0]] === move.piece ? 0.04 : -0.04;
    return q;
  }
  const san = move.san.replace(/[+#]/g, "");
  if (/^O-O/.test(san)) {
    const t = tok.replace(/[0oQ]/g, "O").replace(/[—–_]/g, "-");
    return sim(t, san);
  }
  let best = sim(tok, san);
  if (move.piece !== "p") {
    const bare = san.slice(1);                        // "Nf3" → "f3"
    best = Math.max(best, sim(tok, bare) - 0.08);     // piece icon not read at all
    // icon read as a random sign; a real piece letter that differs means a different move
    if (tok.length > 1) best = Math.max(best, sim(tok.slice(1), bare) - (/[KQRBN]/.test(tok[0]) && tok[0] !== san[0] ? 0.4 : 0.03));
  }
  return best;
}

/* ---------- words → moves ---------- */
function words(text, image, seg = 0) {
  const out = [];
  // a list drawn with piece icons shows up as many words starting with a symbol
  const all = text.split(/\s+/).filter(w => /[a-h][1-8]/.test(w));
  const icons = all.filter(w => /^[^A-Za-z0-9]|^[&@£©®¥WYEH]/.test(w)).length >= Math.max(3, all.length * 0.2);
  for (const line of text.split(/\n/)) {
    let hint = null, k = 0;
    const parts = line.split(/\s+/).filter(Boolean);
    const lead = parts[0]?.match(/^(\d{1,3})\.*$/) || parts[0]?.match(/^(\d{1,3})\.+(?=\S)/);
    if (lead) hint = 2 * (+lead[1] - 1);
    for (let raw of parts) {
      raw = raw.replace(/^\d{1,3}\.+(?=\S)/, "");                 // "12.Nf3" → "Nf3"
      if (/^\d{1,3}\.*$/.test(raw)) continue;                      // move numbers
      if (/^\.{2,}$|^…$/.test(raw)) { k++; continue; }             // "..." stands for White's move
      const w = raw.replace(/^[^\wO¢&@®©£]+|[.,;:!'"|)\]}]+$/g, "");
      if (!w || w.length > 9) continue;
      out.push({ w, image, seg, icons, hint: hint == null ? null : hint + k });
      k++;
    }
  }
  return out;
}

/* Find the best-matching run of legal moves through the words.
   Goes word by word, keeping the best few games that end at each word. */
function bestGame(tokens, startFen) {
  const ply0 = (() => { const f = startFen.split(" "); return 2 * (+f[5] - 1) + (f[1] === "b" ? 1 : 0); })();
  const MIN = 0.55, SKIP = 0.35, JUMP = 0.5, WILD = -0.3, KEEP = 24, WINDOW = 5;
  const legalCache = new Map(), optionCache = new Map();
  const legal = fen => {
    let l = legalCache.get(fen);
    if (!l) legalCache.set(fen, l = new Chess(fen).moves().map(san => ({ san, piece: /^[KQRBN]/.test(san) ? san[0].toLowerCase() : /^O/.test(san) ? "k" : "p" })));
    return l;
  };
  // the moves a word could stand for in a position, with what each adds to the score
  const optionsFor = (fen, t, first) => {
    const key = fen + "|" + t.w + "|" + t.icons + "|" + first;
    if (optionCache.has(key)) return optionCache.get(key);
    const ranked = legal(fen).map(m => [m, quality(t.w, m, t.icons)]).sort((a, b) => b[1] - a[1]);
    const good = ranked.filter(x => x[1] >= MIN).slice(0, 4);
    // twin: another legal move fits the word about as well, so it is worth a check by the user
    const out = good.map(([m, q]) => ({ san: m.san, q, g: q - (q < 0.8 ? 0.45 : 0), twin: q < 0.95 && good.some(o => o[0] !== m && o[1] > q - 0.03) }));
    // A badly read word can stand for any move, at a cost; the moves after it decide which.
    if (!first && t.w.length <= 6 && /[a-h1-8]/.test(t.w) && !(good.length && good[0][1] >= 0.95))
      for (const [m, q] of ranked.slice(0, 6))
        if (!out.some(o => o.san === m.san)) out.push({ san: m.san, q: Math.min(q, 0.5), g: WILD + 0.25 * Math.min(0.6, Math.max(0, q)), twin: false });
    optionCache.set(key, out);
    return out;
  };
  // How many words in a row, ending just before j, repeat the words ending at i (rows that two screenshots both show).
  const inPart = (a, b) => b >= 0 && tokens[a].image === tokens[b].image && tokens[a].seg === tokens[b].seg;
  const overlap = (i, j) => {
    let k = 0;
    while (k < 10 && inPart(i, i - k) && inPart(j, j - 1 - k) && sim(tokens[i - k].w, tokens[j - 1 - k].w) >= 0.6) k++;
    return k;
  };
  const sharedRows = new Map();   // screenshot → the longest overlap with the one before it
  const partStart = [], states = [];
  let best = { fen: startFen, score: 0, n: 0, prev: null };
  const seed = best;
  for (const [j, t] of tokens.entries()) {
    const samePart = j > 0 && tokens[j - 1].image === t.image && tokens[j - 1].seg === t.seg;
    partStart[j] = samePart ? partStart[j - 1] : j;
    const from = [];
    // start here (first screenshot only): a game should start near the top of a list
    if (t.image === tokens[0].image) from.push([seed, Math.min(2.5, 0.3 * (j - partStart[j]))]);
    // go on from a word just before it in the same list
    for (let i = Math.max(partStart[j], j - WINDOW); i < j; i++) for (const st of states[i]) from.push([st, SKIP * (j - i - 1)]);
    // go on from the screenshot before, past the rows both show
    let prevImage = -1;
    for (let i = j - 1; i >= 0; i--) if (tokens[i].image < t.image) { prevImage = tokens[i].image; break; }
    if (prevImage >= 0) {
      if (!sharedRows.has(t.image)) {
        let most = 0;
        for (let i = 0; i < tokens.length; i++) if (tokens[i].image === prevImage)
          for (let k = 0; k < tokens.length; k++) if (tokens[k].image === t.image) most = Math.max(most, overlap(i, k));
        sharedRows.set(t.image, most);
      }
      for (let i = 0; i < j; i++) if (tokens[i].image === prevImage && states[i].length) {
        const k = overlap(i, j);
        // lined up on shared rows: reward it. Otherwise the new list should go on from its top row.
        const cost = k >= 3 ? -0.5 * k : JUMP + Math.min(3, 0.4 * (j - partStart[j])) + (sharedRows.get(t.image) >= 4 ? 6 : 0);
        for (const st of states[i]) from.push([st, cost]);
      }
    }
    const all = [];
    for (const [st, cost] of from) for (const o of optionsFor(st.fen, t, st === seed)) {
      const onCue = t.hint === ply0 + st.n && o.q >= 0.7 ? 0.2 : 0;
      all.push({ st, o, score: st.score + o.g + onCue - cost });
    }
    all.sort((a, b) => b.score - a.score);
    const kept = [], seen = new Set();
    for (const { st, o, score } of all) {
      if (kept.length >= KEEP) break;
      const c = new Chess(st.fen); c.move(o.san);
      const fen = c.fen();
      if (seen.has(fen)) continue;      // same position: keep only the best way of reaching it
      seen.add(fen);
      kept.push({ fen, score, n: st.n + 1, prev: st, move: { san: o.san, q: o.q, word: t.w, twin: o.twin } });
    }
    states[j] = kept;
    if (kept.length && kept[0].score > best.score) best = kept[0];
  }
  const moves = [];
  for (let s = best; s.prev; s = s.prev) moves.unshift(s.move);
  return moves;
}

/**
 * Read moves from one or more screenshots, in order.
 * Returns { moves: [{san, q, word}], unsure: [indexes] } or throws.
 */
export async function readMovesFromImages(files, { startFen = new Chess().fen(), onProgress } = {}) {
  const worker = await getWorker(m => {
    if (m.status === "recognizing text") return;
    onProgress?.({ stage: "loading", progress: m.progress || 0 });
  });
  const tokens = [];
  for (const [i, f] of files.entries()) {
    onProgress?.({ stage: "reading", image: i + 1, of: files.length });
    const bmp = await createImageBitmap(f);
    // 1st look: the whole picture, to find where the moves are
    await worker.setParameters({ tessedit_pageseg_mode: "11" });   // sparse text: find every word, ignore layout
    const full = prepare(bmp, undefined, 2000);
    const first = (await worker.recognize(full, {}, { blocks: true, text: true })).data;
    const areas = moveListAreas(first, full.scale, bmp.width, bmp.height);
    // 2nd look: each likely move list on its own, read as rows. The chess search later keeps what forms a real game.
    if (!areas.length) tokens.push(...words(first.text, i));
    await worker.setParameters({ tessedit_pageseg_mode: "6" });
    for (const [k, area] of areas.entries()) tokens.push(...words((await worker.recognize(prepare(bmp, area, 1800))).data.text, i, k));
  }
  const moves = bestGame(tokens, startFen);
  return { moves, unsure: moves.map((m, i) => (m.q < 0.8 || m.twin ? i : -1)).filter(i => i >= 0) };
}

