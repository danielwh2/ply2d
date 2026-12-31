import { rotZXY } from "./math.js";
import { applyOutlines, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { createStage } from "./stage.js";
import type {
  Light,
  OutlineOptions,
  RgbaImage,
  SpanSprite,
  Stage,
  TurntableCache,
  TurntableCacheOptions,
  Volume,
} from "./types.js";

/**
 * Pack the non-transparent pixels of `stage` into tight contiguous horizontal spans
 * with relative depths so cached sprites still depth-interleave with other actors.
 */
export function bakeSpanSprite(stage: Stage, anchorX: number, anchorY: number, baseDepth = 0, beforeOutlines?: Uint32Array): SpanSprite {
  const { aw, ah, buf32, zBuf, idBuf } = stage;
  const ax = Math.round(anchorX), ay = Math.round(anchorY);
  const full = !!stage._dirtyAll || stage.dirtyX0 === undefined;
  const x0 = full ? 0 : Math.max(0, stage.dirtyX0);
  const y0 = full ? 0 : Math.max(0, stage.dirtyY0);
  const x1 = full ? aw - 1 : Math.min(aw - 1, stage.dirtyX1);
  const y1 = full ? ah - 1 : Math.min(ah - 1, stage.dirtyY1);
  const runsL: number[] = [];
  const pxL: number[] = [];
  const dzL: number[] = [];
  const outlineL: number[] = [];
  let minDx = 1e9, minDy = 1e9, maxDx = -1e9, maxDy = -1e9;
  for (let y = y0; y <= y1; y++) {
    const row = y * aw;
    let x = x0;
    while (x <= x1) {
      while (x <= x1 && (buf32[row + x] >>> 24) === 0) x++;
      if (x > x1) break;
      const xs = x;
      while (x <= x1 && (buf32[row + x] >>> 24) !== 0) {
        const i = row + x;
        pxL.push(buf32[i]);
        // Recoloured by the pass with no ID: an outline, also over a shadow. Creases keep their ID.
        outlineL.push(beforeOutlines && idBuf[i] === 0 && beforeOutlines[i] !== buf32[i] ? 1 : 0);
        let z = zBuf[i];
        if (idBuf[i] === 0 && z < -1e8) {
          let nz = -Infinity;
          if (x > 0 && idBuf[i - 1] !== 0 && zBuf[i - 1] > nz) nz = zBuf[i - 1];
          if (x + 1 < aw && idBuf[i + 1] !== 0 && zBuf[i + 1] > nz) nz = zBuf[i + 1];
          if (y > 0 && idBuf[i - aw] !== 0 && zBuf[i - aw] > nz) nz = zBuf[i - aw];
          if (y + 1 < ah && idBuf[i + aw] !== 0 && zBuf[i + aw] > nz) nz = zBuf[i + aw];
          z = nz > -1e8 ? nz : baseDepth;
        }
        dzL.push(z - baseDepth);
        x++;
      }
      const len = x - xs;
      const dy = y - ay, dx = xs - ax;
      runsL.push(dy, dx, len);
      if (dx < minDx) minDx = dx;
      if (dx + len - 1 > maxDx) maxDx = dx + len - 1;
      if (dy < minDy) minDy = dy;
      if (dy > maxDy) maxDy = dy;
    }
  }
  const empty = minDx > maxDx;
  const rMinDx = empty ? 0 : minDx, rMinDy = empty ? 0 : minDy;
  const rMaxDx = empty ? -1 : maxDx, rMaxDy = empty ? -1 : maxDy;
  const wide = aw > 32767 || ah > 32767 || rMinDx < -32768 || rMaxDx > 32767 || rMinDy < -32768 || rMaxDy > 32767;
  return {
    runCount: runsL.length / 3,
    runs: wide ? new Int32Array(runsL) : new Int16Array(runsL),
    px: new Uint32Array(pxL),
    dz: new Float32Array(dzL),
    outline: new Uint8Array(outlineL),
    minDx: rMinDx,
    minDy: rMinDy,
    maxDx: rMaxDx,
    maxDy: rMaxDy,
  };
}

/**
 * Lazy quantized-yaw sprite cache backed by span-packed RLE sprites.
 */
export function createTurntableCache(
  renderFn: (stage: Stage, angleRad: number, anchorX: number, anchorY: number) => void,
  { steps = 72, size = 128, anchorX = size >> 1, anchorY = size >> 1, outline = true, outlineOpts }: TurntableCacheOptions = {},
): TurntableCache {
  if (!Number.isInteger(steps) || steps < 1) {
    throw new RangeError(`createTurntableCache steps must be a positive integer, got ${steps}`);
  }
  const tau = Math.PI * 2;
  const scratch = createStage(size, size);
  const slots: Array<SpanSprite | null> = new Array(steps).fill(null);
  const invStep = steps / tau;
  let misses = 0, hits = 0;
  return {
    steps,
    get(angleRad: number) {
      if (!Number.isFinite(angleRad)) {
        throw new RangeError(`createTurntableCache.get angleRad must be finite, got ${angleRad}`);
      }
      let bi = Math.round((angleRad % tau) * invStep) % steps;
      if (bi < 0) bi += steps;
      let sp = slots[bi];
      if (sp) { hits++; return sp; }
      misses++;
      scratch.clear(0);
      const qAngle = (bi * tau) / steps;
      renderFn(scratch, qAngle, anchorX, anchorY);
      // ponytail: outlines of a sprite blitted into another cache stay pickable; carry flags through blits if that matters.
      const beforeOutlines = outline ? scratch.buf32.slice() : undefined;
      if (outline) applyOutlines(scratch, outlineOpts);
      scratch._dirtyAll = true;
      sp = bakeSpanSprite(scratch, anchorX, anchorY, 0, beforeOutlines);
      slots[bi] = sp;
      return sp;
    },
    clear() {
      slots.fill(null);
      hits = 0;
      misses = 0;
    },
    stats() { return { hits, misses, steps }; },
  };
}

/**
 * Blit a span-packed sprite into `stage` at integer `(x, y)`. Set `ignoreZ: true` when instances
 * are already Y-sorted for pure opaque-run writes with zero depth reads/writes.
 */
export function blitCachedSprite(
  stage: Stage,
  sp: SpanSprite,
  x: number,
  y: number,
  baseDepth = 0,
  { ignoreZ = false }: { ignoreZ?: boolean } = {},
): void {
  const { aw, ah, buf32, zBuf, idBuf, emiBuf } = stage;
  const cx = Math.round(x), cy = Math.round(y);
  const bx0 = cx + sp.minDx, by0 = cy + sp.minDy, bx1 = cx + sp.maxDx, by1 = cy + sp.maxDy;
  if (sp.runCount === 0 || !(bx1 >= 0 && by1 >= 0 && bx0 < aw && by0 < ah)) return;
  const { runCount, runs, px, dz } = sp;
  const inside = bx0 >= 0 && by0 >= 0 && bx1 < aw && by1 < ah;
  let off = 0;
  if (inside && ignoreZ) {
    for (let r = 0; r < runCount; r++) {
      const ro = r * 3;
      const dst = (cy + runs[ro]) * aw + cx + runs[ro + 1];
      const len = runs[ro + 2];
      for (let k = 0; k < len; k++) buf32[dst + k] = px[off + k];
      off += len;
    }
  } else if (inside) {
    for (let r = 0; r < runCount; r++) {
      const ro = r * 3;
      const dst = (cy + runs[ro]) * aw + cx + runs[ro + 1];
      const len = runs[ro + 2];
      for (let k = 0; k < len; k++) {
        const d = baseDepth + dz[off + k];
        const di = dst + k;
        if (d > zBuf[di]) { zBuf[di] = d; buf32[di] = px[off + k]; idBuf[di] = 0; emiBuf[di] = 0; }
      }
      off += len;
    }
  } else {
    for (let r = 0; r < runCount; r++) {
      const ro = r * 3;
      const py = cy + runs[ro], len = runs[ro + 2];
      if (py >= 0 && py < ah) {
        const xs = cx + runs[ro + 1];
        const k0 = xs < 0 ? -xs : 0;
        const k1 = xs + len > aw ? aw - xs : len;
        const row = py * aw + xs;
        if (ignoreZ) {
          for (let k = k0; k < k1; k++) buf32[row + k] = px[off + k];
        } else {
          for (let k = k0; k < k1; k++) {
            const d = baseDepth + dz[off + k];
            const di = row + k;
            if (d > zBuf[di]) { zBuf[di] = d; buf32[di] = px[off + k]; idBuf[di] = 0; emiBuf[di] = 0; }
          }
        }
      }
      off += len;
    }
  }
  // ignoreZ skips depth and ID writes, not dirty tracking: bakeSpanSprite scans only the dirty rect.
  if (stage.markDirty) stage.markDirty(bx0, by0, bx1, by1);
}

/**
 * Render an N-direction horizontal turntable sprite sheet from a `Volume` for traditional
 * 2D engines (Godot, Unity, Phaser, CSS sprites, or static thumbnails).
 */
export function renderSpriteSheet(
  vol: Volume,
  {
    directions = 16,
    frameSize,
    squash = 0.68,
    lift = 1.0,
    pitch = 0,
    roll = 0,
    light,
    outline = true,
    outlineOpts,
    shadow = false,
  }: {
    directions?: number;
    frameSize?: number;
    squash?: number;
    lift?: number;
    pitch?: number;
    roll?: number;
    light?: Light;
    outline?: boolean;
    outlineOpts?: OutlineOptions;
    shadow?: boolean;
  } = {},
): RgbaImage & { frameSize: number; directions: number } {
  if (!Number.isInteger(directions) || directions < 1) {
    throw new RangeError(`directions must be a positive integer, got ${directions}`);
  }
  const fs = frameSize ?? fitFrameSize();
  const stage = createStage(fs, fs);
  const lit = light ?? makeLight([-0.52, -0.40, 0.75], squash);
  const outW = fs * directions;
  const data = new Uint8ClampedArray(outW * fs * 4);
  const out32 = new Uint32Array(data.buffer);
  const ox = fs * 0.5;
  const oy = fs * 0.5 + vol.h * lift * 0.35;
  const [px, py, pz] = vol.pivot;

  for (let d = 0; d < directions; d++) {
    const yaw = (d * Math.PI * 2) / directions;
    const M = rotZXY(yaw, pitch, roll);
    stage.clear(0);
    // The pivot turns with the model, so it stays on the frame's anchor in every direction.
    const bx = -(M[0] * px + M[1] * py + M[2] * pz);
    const by = -(M[3] * px + M[4] * py + M[5] * pz);
    const bz = -(M[6] * px + M[7] * py + M[8] * pz);
    const inst = { vol, M, bx, by, bz, partId: 1 };
    if (shadow) drawProjectedShadow(stage, [inst], { originX: ox, originY: oy, squash });
    drawVolumeInverse(stage, vol, inst, { originX: ox, originY: oy, squash, lift, light: lit });
    if (outline) applyOutlines(stage, outlineOpts);
    const xOff = d * fs;
    for (let y = 0; y < fs; y++) {
      out32.set(stage.buf32.subarray(y * fs, (y + 1) * fs), y * outW + xOff);
    }
  }
  return { width: outW, height: fs, data, frameSize: fs, directions };

  /** Smallest square that holds every direction, its outline and its shadow. */
  function fitFrameSize(): number {
    const diag = Math.ceil(Math.hypot(vol.w, vol.l, vol.h));
    const oyShift = vol.h * lift * 0.35;
    let half = 0;
    for (let d = 0; d < directions; d++) {
      const M = rotZXY((d * Math.PI * 2) / directions, pitch, roll);
      for (let c = 0; c < 8; c++) {
        const x = (c & 1 ? vol.w - 0.5 : -0.5) - vol.pivot[0];
        const y = (c & 2 ? vol.l - 0.5 : -0.5) - vol.pivot[1];
        const z = (c & 4 ? vol.h - 0.5 : -0.5) - vol.pivot[2];
        const wx = M[0] * x + M[1] * y + M[2] * z;
        const wy = M[3] * x + M[4] * y + M[5] * z;
        const wz = M[6] * x + M[7] * y + M[8] * z;
        half = Math.max(half, Math.abs(wx), Math.abs(wy * squash - wz * lift + oyShift));
        if (shadow) {
          const sz = Math.max(0, wz);
          half = Math.max(half, Math.abs(wx + sz * 0.4), Math.abs((wy + sz * 0.22) * squash + oyShift));
        }
      }
    }
    // 3 px each side: one for the outline, one the rasterizer never writes, one for rounding.
    return Math.max(16, diag + 12, 2 * Math.ceil(half + 3));
  }
}
