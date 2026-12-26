import { clamp, MAT_MATTE } from "../math.js";
import type { Color3, RgbaImage, Volume } from "../types.js";
import { bevelOccupancy, createVolume } from "../volume.js";

export interface FourViews {
  top: RgbaImage;
  side: RgbaImage;
  front: RgbaImage;
  back: RgbaImage;
}

export interface CarveOptions {
  name?: string;
  /** Clip solid contiguous rows to an ellipse so round bodies (towers, balloons) do not carve square. Gapped rows stay square. */
  round?: boolean;
  /** Chamfer harsh 3-axis outer box corners while preserving flat faces and thin 1-2px features. */
  bevel?: number;
  /** Subtle ambient side darkening (0..0.4, default 0.15). */
  shade?: number;
  /** Compute smooth 3D normals automatically (default true). */
  normals?: boolean;
}

function resizeNearest(img: RgbaImage, nw: number, nh: number): RgbaImage {
  if (img.width === nw && img.height === nh) return img;
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y * img.height) / nh));
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x * img.width) / nw));
      const si = (sy * img.width + sx) * 4;
      const di = (y * nw + x) * 4;
      out[di] = img.data[si]; out[di + 1] = img.data[si + 1]; out[di + 2] = img.data[si + 2]; out[di + 3] = img.data[si + 3];
    }
  }
  return { width: nw, height: nh, data: out };
}

function mirrorX(img: RgbaImage): RgbaImage {
  const { width, height } = img;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si = (y * width + width - 1 - x) * 4;
      out.set(img.data.subarray(si, si + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data: out };
}

function edgeColor(img: RgbaImage, row: number, i: number): Color3 | null {
  let first = -1, last = -1;
  for (let x = 0; x < img.width; x++) {
    if (img.data[(row * img.width + x) * 4 + 3] > 127) {
      if (first < 0) first = x;
      last = x;
    }
  }
  if (first < 0) return null;
  const cx = clamp(i, first, last);
  const p = (row * img.width + cx) * 4;
  return [img.data[p], img.data[p + 1], img.data[p + 2]];
}

/**
 * Carve four orthographic pixel-art views (`top`, `side`, `front`, `back`) into a 3D `Volume`
 * via visual-hull intersection (`z = 0` on the ground). `top` has its front pointing down, `side` has its
 * front pointing left, and `back` is seen from behind, as in `views_to_slices.py`. Lathe rounding and
 * beveling are optional.
 */
export function carveFourViews(views: FourViews, opts: CarveOptions = {}): Volume {
  const W = views.top.width;
  const L = views.top.height;
  const H = views.side.height;
  if (W <= 0 || L <= 0 || H <= 0) throw new RangeError("View images must have positive dimensions");
  const top = views.top;
  // SIDE has its front on the left and BACK is seen from behind, so both run against the volume's axes.
  const side = mirrorX(resizeNearest(views.side, L, H));
  const front = resizeNearest(views.front, W, H);
  const back = mirrorX(resizeNearest(views.back, W, H));

  const strideZ = L * W;
  let occ = new Uint8Array(H * strideZ);

  for (let z = 0; z < H; z++) {
    const r = H - 1 - z;
    let y0 = L, y1 = -1, x0 = W, x1 = -1;
    let alongCount = 0, acrossCount = 0;
    const along = new Uint8Array(L);
    const across = new Uint8Array(W);
    for (let y = 0; y < L; y++) {
      if (side.data[(r * L + y) * 4 + 3] > 127) { along[y] = 1; alongCount++; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    for (let x = 0; x < W; x++) {
      const f = front.data[(r * W + x) * 4 + 3] > 127;
      const b = back.data[(r * W + x) * 4 + 3] > 127;
      if (f || b) { across[x] = 1; acrossCount++; if (x < x0) x0 = x; if (x > x1) x1 = x; }
    }
    const doRound = !!opts.round && y1 >= y0 && x1 >= x0 && alongCount === y1 - y0 + 1 && acrossCount === x1 - x0 + 1;
    const ry = (y1 - y0) * 0.5 + 0.5, cy = (y0 + y1) * 0.5;
    const rx = (x1 - x0) * 0.5 + 0.5, cx = (x0 + x1) * 0.5;
    const zB = z * strideZ;
    for (let y = 0; y < L; y++) {
      if (!along[y]) continue;
      for (let x = 0; x < W; x++) {
        if (!across[x]) continue;
        if (!(top.data[(y * W + x) * 4 + 3] > 127)) continue;
        if (doRound) {
          const dy = (y - cy) / ry, dx = (x - cx) / rx;
          if (dx * dx + dy * dy >= 1) continue;
        }
        occ[zB + y * W + x] = 1;
      }
    }
  }

  if (opts.bevel && opts.bevel > 0) {
    occ = new Uint8Array(bevelOccupancy(occ, W, L, H, opts.bevel));
  }

  const shade = clamp(opts.shade ?? 0.15, 0, 0.5);
  const covered = new Uint8Array(L * W);
  const vb = createVolume(W, L, H, { name: opts.name ?? "carved" });

  for (let z = H - 1; z >= 0; z--) {
    const r = H - 1 - z;
    const zB = z * strideZ;
    const above = covered.slice();
    for (let i = 0; i < L * W; i++) if (occ[zB + i]) covered[i] = 1;

    for (let y = 0; y < L; y++) {
      for (let x = 0; x < W; x++) {
        const xy = y * W + x;
        if (!occ[zB + xy]) continue;
        let dl = 0, dr = 0, du = 0, dd = 0;
        while (x - dl > 0 && occ[zB + xy - dl - 1]) dl++;
        while (x + dr + 1 < W && occ[zB + xy + dr + 1]) dr++;
        while (y - du > 0 && occ[zB + xy - (du + 1) * W]) du++;
        while (y + dd + 1 < L && occ[zB + xy + (dd + 1) * W]) dd++;
        const depth = Math.min(dl, dr, du, dd);
        const face = dl === depth ? 0 : dr === depth ? 1 : du === depth ? 2 : 3;
        const tp = xy * 4;
        let col: Color3 = [top.data[tp], top.data[tp + 1], top.data[tp + 2]];
        const isAbove = above[xy] !== 0;
        if (isAbove && depth <= 2) {
          const sampled = face < 2 ? edgeColor(side, r, y) : face === 2 ? edgeColor(back, r, x) : edgeColor(front, r, x);
          if (sampled) col = sampled;
        }
        if (shade > 0 && isAbove && depth <= 2) {
          const factor = 1 - shade * (1 - z / Math.max(H - 1, 1)) - shade * 0.35;
          col = [
            clamp(Math.round(col[0] * factor), 0, 255),
            clamp(Math.round(col[1] * factor), 0, 255),
            clamp(Math.round(col[2] * factor), 0, 255),
          ];
        }
        vb.set(x, y, z, col, MAT_MATTE, false);
      }
    }
  }
  return vb.build({ normals: opts.normals ?? true });
}
