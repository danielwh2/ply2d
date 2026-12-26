import { clamp, packRgba, wrapAngle } from "./math.js";
import type { RgbaImage, Stage, Vec2, Vec3, VfxStrip, VfxStripSpec } from "./types.js";

/**
 * Decode a crisp 1px-outlined opaque VFX strip (horizontal frames of size `fw x fh`).
 */
export function decodeVfxStrip(imgData: RgbaImage, spec: VfxStripSpec): VfxStrip {
  const { frames, fw, fh, anchor = [Math.floor(fw / 2), Math.floor(fh / 2)] } = spec;
  if (imgData.width !== frames * fw || imgData.height !== fh) {
    throw new Error(`VFX strip size mismatch: got ${imgData.width}x${imgData.height}, expected ${frames * fw}x${fh}`);
  }
  const data = imgData.data;
  const sw = imgData.width;
  const list: Array<{ px32: Uint32Array; occ: Uint8Array }> = [];
  for (let f = 0; f < frames; f++) {
    const px32 = new Uint32Array(fw * fh);
    const occ = new Uint8Array(fw * fh);
    const xOff = f * fw;
    for (let y = 0; y < fh; y++) {
      const sRow = y * sw + xOff, dRow = y * fw;
      for (let x = 0; x < fw; x++) {
        const pi = (sRow + x) * 4;
        if (data[pi + 3] > 127) {
          occ[dRow + x] = 1;
          px32[dRow + x] = packRgba(data[pi], data[pi + 1], data[pi + 2]);
        }
      }
    }
    list.push({ px32, occ });
  }
  return { frames, fw, fh, ax: anchor[0], ay: anchor[1], list };
}

/**
 * Blit one opaque pixel-art VFX frame into `stage`, depth-tested against the shared `zBuf`.
 * The frame covers what it hides, so its pixels are not picked. With `ignoreZ` it is an overlay: only colour is
 * written, and picking still finds the entity below.
 */
export function blitVfxFrame(
  stage: Stage,
  sheet: VfxStrip,
  frameIdx: number,
  cx: number,
  cy: number,
  depth: number,
  { scale = 1.0, flipX = false, ignoreZ = false }: { scale?: number; flipX?: boolean; ignoreZ?: boolean } = {},
): void {
  const { aw, ah, buf32, zBuf, idBuf, emiBuf } = stage;
  const fi = clamp(Math.floor(frameIdx), 0, sheet.frames - 1);
  const fr = sheet.list[fi];
  const { fw, fh, ax, ay } = sheet;
  const outW = Math.max(1, Math.round(fw * scale));
  const outH = Math.max(1, Math.round(fh * scale));
  const x0 = Math.round(cx - (flipX ? fw - 1 - ax : ax) * scale);
  const y0 = Math.round(cy - ay * scale);
  if (!(x0 + outW > 0 && y0 + outH > 0 && x0 < aw && y0 < ah)) return;
  const invS = 1.0 / scale;

  for (let dy = 0; dy < outH; dy++) {
    const py = y0 + dy;
    if (py < 0 || py >= ah) continue;
    const sy = Math.min(fh - 1, Math.floor(dy * invS));
    const sRow = sy * fw, dRow = py * aw;
    for (let dx = 0; dx < outW; dx++) {
      const px = x0 + dx;
      if (px < 0 || px >= aw) continue;
      let sx = Math.min(fw - 1, Math.floor(dx * invS));
      if (flipX) sx = fw - 1 - sx;
      const si = sRow + sx;
      if (!fr.occ[si]) continue;
      const di = dRow + px;
      if (!ignoreZ && !(depth > zBuf[di])) continue;
      if (!ignoreZ) { zBuf[di] = depth; idBuf[di] = 0; }
      emiBuf[di] = 0;
      buf32[di] = fr.px32[si];
    }
  }
  if (stage.markDirty) stage.markDirty(x0, y0, x0 + outW - 1, y0 + outH - 1);
}

export interface FxBuffer {
  aw: number;
  ah: number;
  kind: Uint8Array;
  val: Uint8Array;
  z: Float32Array;
  clear(): void;
}

export function createFxBuffer(aw: number, ah: number): FxBuffer {
  const n = aw * ah;
  const kind = new Uint8Array(n);
  const val = new Uint8Array(n);
  const z = new Float32Array(n);
  z.fill(-1e9);
  return {
    aw,
    ah,
    kind,
    val,
    z,
    clear() {
      kind.fill(0);
      val.fill(0);
      z.fill(-1e9);
    },
  };
}

/**
 * Splat a 3D spherical-bulge smoke/fire/dust puff into `fx`, rejecting pixels behind closer
 * solid voxels in `stage.zBuf` and merging overlapping puffs by max density (no concentric rings).
 */
export function splatFxDiscZ(
  fx: FxBuffer,
  stage: Stage,
  cx: number,
  cy: number,
  rad: number,
  intensity: number,
  kindId: number,
  zDepth: number,
  { bulge = 0.55, priorityKind = 2 }: { bulge?: number; priorityKind?: number } = {},
): void {
  if (!(rad >= 0.6) || !(intensity > 0)) return;
  const { aw, ah } = fx;
  const x0 = Math.max(0, Math.floor(cx - rad));
  const x1 = Math.min(aw - 1, Math.ceil(cx + rad));
  const y0 = Math.max(0, Math.floor(cy - rad));
  const y1 = Math.min(ah - 1, Math.ceil(cy + rad));
  if (x0 > x1 || y0 > y1) return;
  const invR2 = 1 / (rad * rad);
  const { zBuf } = stage;

  for (let py = y0; py <= y1; py++) {
    const dy = py + 0.5 - cy;
    const dy2 = dy * dy;
    const row = py * aw;
    for (let px = x0; px <= x1; px++) {
      const dx = px + 0.5 - cx;
      const d2 = (dx * dx + dy2) * invR2;
      if (d2 >= 1) continue;
      const i = row + px;
      const front = Math.sqrt(1 - d2);
      const pd = zDepth + front * rad * bulge;
      if (pd < zBuf[i]) continue;
      const v = clamp(Math.round(intensity * (0.28 + 0.72 * front)), 1, 255);
      const curK = fx.kind[i];
      const curV = fx.val[i];
      const takePriority = kindId === priorityKind && curK !== priorityKind && v > 48;
      const losePriority = curK === priorityKind && kindId !== priorityKind && curV > 48;
      if (curK === 0 || takePriority || (!losePriority && v > curV)) {
        fx.kind[i] = kindId;
        fx.val[i] = v;
      }
      if (pd > fx.z[i]) fx.z[i] = pd;
    }
  }
}

/**
 * Quantize `fx` scalar density puffs into `stage.buf32` using per-kind packed-RGBA color ramps
 * (darkest -> brightest), with a depth-aware 1px outline that never bleeds onto closer voxels.
 * Puffs hide the glow below them but write no depth or ID, so picking reaches through them.
 */
export function compositeFxZ(
  fx: FxBuffer,
  stage: Stage,
  ramps: Record<number, ArrayLike<number>>,
  { outlineCol = packRgba(20, 22, 28), outline = true }: { outlineCol?: number; outline?: boolean } = {},
): void {
  const { aw, ah, kind, val, z } = fx;
  const { buf32, zBuf, emiBuf } = stage;
  let dMinX = aw, dMinY = ah, dMaxX = -1, dMaxY = -1;

  for (let y = 0; y < ah; y++) {
    const row = y * aw;
    for (let x = 0; x < aw; x++) {
      const i = row + x;
      const k = kind[i];
      if (k > 0) {
        const ramp = ramps[k];
        if (!ramp || ramp.length === 0) continue;
        const ri = Math.min(ramp.length - 1, Math.floor((val[i] / 255) * ramp.length));
        buf32[i] = ramp[ri] >>> 0;
        emiBuf[i] = 0;
        if (x < dMinX) dMinX = x;
        if (x > dMaxX) dMaxX = x;
        if (y < dMinY) dMinY = y;
        if (y > dMaxY) dMaxY = y;
      } else if (outline) {
        let nz = -Infinity;
        if (x > 0 && kind[i - 1] > 0) nz = z[i - 1];
        if (x + 1 < aw && kind[i + 1] > 0) nz = Math.max(nz, z[i + 1]);
        if (y > 0 && kind[i - aw] > 0) nz = Math.max(nz, z[i - aw]);
        if (y + 1 < ah && kind[i + aw] > 0) nz = Math.max(nz, z[i + aw]);
        if (nz > -Infinity && nz >= zBuf[i]) {
          buf32[i] = outlineCol >>> 0;
          emiBuf[i] = 0;
          if (x < dMinX) dMinX = x;
          if (x > dMaxX) dMaxX = x;
          if (y < dMinY) dMinY = y;
          if (y > dMaxY) dMaxY = y;
        }
      }
    }
  }
  if (dMaxX >= dMinX) stage.markDirty(dMinX, dMinY, dMaxX, dMaxY);
}

/**
 * Render a smooth full-resolution taut wire/cable onto a 2D display canvas, depth-masked
 * per sample against the low-res `stage.zBuf` so thin cables stay crisp without 12px staircases.
 */
export function drawDepthWire(
  ctx: CanvasRenderingContext2D,
  stage: Stage,
  points: Vec3[],
  project: (p: Vec3) => { sx: number; sy: number; ax: number; ay: number; depth: number },
  {
    casingWidth = 3.5,
    coreWidth = 1.8,
    casingColor = "#141820",
    coreColor = "#aeb7c4",
    substeps = 3,
  }: {
    casingWidth?: number;
    coreWidth?: number;
    casingColor?: string;
    coreColor?: string;
    substeps?: number;
  } = {},
): void {
  if (points.length < 2) return;
  const { aw, ah, zBuf } = stage;
  const runs: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  const nSub = Math.max(1, Math.floor(substeps));

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const start = i === 0 ? 0 : 1;
    for (let s = start; s <= nSub; s++) {
      const t = s / nSub;
      const p: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const pr = project(p);
      const ix = Math.round(pr.ax), iy = Math.round(pr.ay);
      let vis = true;
      if (ix >= 0 && ix < aw && iy >= 0 && iy < ah) {
        const wi = iy * aw + ix;
        if (pr.depth < zBuf[wi]) vis = false;
      }
      if (vis) {
        cur.push([pr.sx, pr.sy]);
      } else if (cur.length >= 2) {
        runs.push(cur);
        cur = [];
      } else {
        cur.length = 0;
      }
    }
  }
  if (cur.length >= 2) runs.push(cur);
  if (runs.length === 0) return;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [color, width] of [[casingColor, casingWidth], [coreColor, coreWidth]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const run of runs) {
      ctx.moveTo(run[0][0], run[0][1]);
      for (let i = 1; i < run.length; i++) ctx.lineTo(run[i][0], run[i][1]);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Check whether a taut cable leaving `prevPost` toward `target` has swept past the tangent kiss
 * on `nextPost` in the chosen winding direction (`+1` CCW, `-1` CW). Returns `true` when collinear.
 */
export function hasTangentCrossed(prevPost: Vec2, nextPost: Vec2, target: Vec2, winding: 1 | -1 = 1): boolean {
  const phiSeg = Math.atan2(nextPost[1] - prevPost[1], nextPost[0] - prevPost[0]);
  const phiTarget = Math.atan2(target[1] - nextPost[1], target[0] - nextPost[0]);
  const delta = wrapAngle(phiTarget - phiSeg);
  return winding === 1 ? delta >= 0 : delta <= 0;
}
