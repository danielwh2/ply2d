import type { Color3 } from "../types.js";

/**
 * Quantize a list of RGB colors down to at most `maxColors` representative palette entries
 * using median-cut splitting, returning the quantized color per input entry.
 */
export function quantizeRgb(colors: Color3[], maxColors: number): Color3[] {
  if (maxColors <= 0 || colors.length === 0) return colors;
  const counts = new Map<number, { r: number; g: number; b: number; w: number }>();
  for (const [r, g, b] of colors) {
    const qr = (r >> 3) << 3;
    const qg = (g >> 3) << 3;
    const qb = (b >> 3) << 3;
    const key = (qr << 16) | (qg << 8) | qb;
    const cur = counts.get(key);
    if (cur) {
      cur.r += r; cur.g += g; cur.b += b; cur.w++;
    } else {
      counts.set(key, { r, g, b, w: 1 });
    }
  }
  const unique = Array.from(counts.values()).map((c) => ({
    r: Math.round(c.r / c.w),
    g: Math.round(c.g / c.w),
    b: Math.round(c.b / c.w),
    w: c.w,
  }));
  if (new Set(colors.map(([r, g, b]) => (r << 16) | (g << 8) | b)).size <= maxColors) return colors;

  type Entry = { r: number; g: number; b: number; w: number };
  type Box = { items: Entry[]; range: number; axis: 0 | 1 | 2; weight: number };

  const makeBox = (items: Entry[]): Box => {
    let r0 = 255, r1 = 0, g0 = 255, g1 = 0, b0 = 255, b1 = 0, weight = 0;
    for (const it of items) {
      if (it.r < r0) r0 = it.r; if (it.r > r1) r1 = it.r;
      if (it.g < g0) g0 = it.g; if (it.g > g1) g1 = it.g;
      if (it.b < b0) b0 = it.b; if (it.b > b1) b1 = it.b;
      weight += it.w;
    }
    const dr = r1 - r0, dg = g1 - g0, db = b1 - b0;
    const axis: 0 | 1 | 2 = dg >= dr && dg >= db ? 1 : dr >= db ? 0 : 2;
    return { items, range: Math.max(dr, dg, db), axis, weight };
  };

  const boxes: Box[] = [makeBox(unique)];
  while (boxes.length < maxColors) {
    let bestIdx = -1, bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.items.length < 2 || b.range === 0) continue;
      const score = b.range * Math.sqrt(b.weight);
      if (score > bestScore) { bestScore = score; bestIdx = i; }
    }
    if (bestIdx < 0) break;
    const box = boxes[bestIdx];
    box.items.sort((a, b) => (box.axis === 0 ? a.r - b.r : box.axis === 1 ? a.g - b.g : a.b - b.b));
    let half = box.weight * 0.5, acc = 0, mid = 1;
    for (let i = 0; i < box.items.length - 1; i++) {
      acc += box.items[i].w;
      if (acc >= half) { mid = i + 1; break; }
    }
    boxes.splice(bestIdx, 1, makeBox(box.items.slice(0, mid)), makeBox(box.items.slice(mid)));
  }

  const palette: Color3[] = boxes.map((b) => {
    let rs = 0, gs = 0, bs = 0, ws = 0;
    for (const it of b.items) { rs += it.r * it.w; gs += it.g * it.w; bs += it.b * it.w; ws += it.w; }
    return [Math.round(rs / ws), Math.round(gs / ws), Math.round(bs / ws)];
  });

  const nearestCache = new Map<number, Color3>();
  return colors.map(([r, g, b]) => {
    const key = (r << 16) | (g << 8) | b;
    const cached = nearestCache.get(key);
    if (cached) return cached;
    let best = palette[0], bestD = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const dr = r - p[0], dg = g - p[1], db = b - p[2];
      const d = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
      if (d < bestD) { bestD = d; best = p; }
    }
    nearestCache.set(key, best);
    return best;
  });
}
