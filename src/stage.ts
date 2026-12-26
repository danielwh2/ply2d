import { packRgba } from "./math.js";
import type { CompositeStageOptions, Stage, StagePickResult } from "./types.js";

export function createStage(aw: number, ah: number): Stage {
  if (!Number.isInteger(aw) || !Number.isInteger(ah) || aw < 0 || ah < 0) {
    throw new RangeError(`Stage dimensions must be non-negative integers, got ${aw}x${ah}`);
  }
  const n = aw * ah;
  const buf32 = new Uint32Array(n);
  const zBuf = new Float32Array(n).fill(-1e9);
  const idBuf = new Uint16Array(n);
  const shBuf = new Uint8Array(n);
  const emiBuf = new Uint8Array(n);

  const stage: Stage = {
    aw,
    ah,
    buf32,
    zBuf,
    idBuf,
    shBuf,
    emiBuf,
    dirtyX0: 0,
    dirtyY0: 0,
    dirtyX1: aw - 1,
    dirtyY1: ah - 1,
    _dirtyAll: true,
    markDirty(x0: number, y0: number, x1: number, y1: number) {
      if (!(x0 <= x1 && y0 <= y1 && x1 >= 0 && y1 >= 0 && x0 < aw && y0 < ah)) return;
      const ix0 = Math.floor(x0), iy0 = Math.floor(y0);
      const ix1 = Math.ceil(x1), iy1 = Math.ceil(y1);
      if (ix0 < stage.dirtyX0) stage.dirtyX0 = ix0 < 0 ? 0 : ix0;
      if (iy0 < stage.dirtyY0) stage.dirtyY0 = iy0 < 0 ? 0 : iy0;
      if (ix1 > stage.dirtyX1) stage.dirtyX1 = ix1 >= aw ? aw - 1 : ix1;
      if (iy1 > stage.dirtyY1) stage.dirtyY1 = iy1 >= ah ? ah - 1 : iy1;
    },
    clear(bgCol = packRgba(255, 255, 255)) {
      buf32.fill(bgCol);
      const dw = stage.dirtyX1 - stage.dirtyX0 + 1;
      const dh = stage.dirtyY1 - stage.dirtyY0 + 1;
      if (stage._dirtyAll || (dw > 0 && dh > 0 && dw * dh > n * 0.25)) {
        zBuf.fill(-1e9);
        idBuf.fill(0);
        shBuf.fill(0);
        emiBuf.fill(0);
      } else if (dw > 0 && dh > 0) {
        const x0 = stage.dirtyX0, x1 = stage.dirtyX1 + 1;
        for (let y = stage.dirtyY0; y <= stage.dirtyY1; y++) {
          const r = y * aw;
          zBuf.fill(-1e9, r + x0, r + x1);
          idBuf.fill(0, r + x0, r + x1);
          shBuf.fill(0, r + x0, r + x1);
          emiBuf.fill(0, r + x0, r + x1);
        }
      }
      stage.dirtyX0 = aw;
      stage.dirtyY0 = ah;
      stage.dirtyX1 = -1;
      stage.dirtyY1 = -1;
      stage._dirtyAll = false;
    },
    clearFull(bgCol = 0) {
      buf32.fill(bgCol);
      zBuf.fill(-1e9);
      idBuf.fill(0);
      shBuf.fill(0);
      emiBuf.fill(0);
      stage.dirtyX0 = aw;
      stage.dirtyY0 = ah;
      stage.dirtyX1 = -1;
      stage.dirtyY1 = -1;
      stage._dirtyAll = false;
    },
    setPixel(x: number, y: number, col: number, depth: number, rawId = 0, emissive = 0): boolean {
      const ix = Math.floor(x), iy = Math.floor(y);
      if (!(ix >= 0 && ix < aw && iy >= 0 && iy < ah)) return false;
      const i = iy * aw + ix;
      if (!(depth > zBuf[i])) return false;
      zBuf[i] = depth;
      buf32[i] = col >>> 0;
      idBuf[i] = rawId;
      emiBuf[i] = emissive ? 1 : 0;
      if (ix < stage.dirtyX0) stage.dirtyX0 = ix;
      if (ix > stage.dirtyX1) stage.dirtyX1 = ix;
      if (iy < stage.dirtyY0) stage.dirtyY0 = iy;
      if (iy > stage.dirtyY1) stage.dirtyY1 = iy;
      return true;
    },
    pick(x: number, y: number): StagePickResult | null {
      const ix = Math.floor(x), iy = Math.floor(y);
      if (!(ix >= 0 && ix < aw && iy >= 0 && iy < ah)) return null;
      const i = iy * aw + ix;
      const rawId = idBuf[i];
      if (rawId === 0) return null;
      return {
        partId: rawId >> 7,
        sliceId: rawId & 127,
        rawId,
        depth: zBuf[i],
        emissive: emiBuf[i] !== 0,
        x: ix,
        y: iy,
      };
    },
  };
  return stage;
}

/**
 * Safely composite a private actor stage into a world stage with depth-masking,
 * self-ID culling guard (for scaled < 1 write-back), and dirty-rect tracking.
 */
export function compositeStage(
  dst: Stage,
  src: Stage,
  dstX: number,
  dstY: number,
  baseDepth = 0,
  { selfId = 0, writeDepth = true, depthTest = true, scale = 1 }: CompositeStageOptions = {},
): void {
  if (!(scale > 0)) return;
  const outW = Math.round(src.aw * scale);
  const outH = Math.round(src.ah * scale);
  if (outW <= 0 || outH <= 0) return;
  const ox = Math.round(dstX);
  const oy = Math.round(dstY);
  const x0 = Math.max(0, ox);
  const y0 = Math.max(0, oy);
  const x1 = Math.min(dst.aw - 1, ox + outW - 1);
  const y1 = Math.min(dst.ah - 1, oy + outH - 1);
  if (x0 > x1 || y0 > y1) return;
  const invS = 1 / scale;
  let dMinX = dst.aw, dMinY = dst.ah, dMaxX = -1, dMaxY = -1;

  for (let py = y0; py <= y1; py++) {
    const sy = Math.min(src.ah - 1, Math.floor((py - oy) * invS));
    const sRow = sy * src.aw;
    const dRow = py * dst.aw;
    for (let px = x0; px <= x1; px++) {
      const sx = Math.min(src.aw - 1, Math.floor((px - ox) * invS));
      const si = sRow + sx;
      const col = src.buf32[si];
      if ((col >>> 24) === 0) continue;
      let sz = src.zBuf[si];
      const sId = src.idBuf[si];
      if (sId === 0 && sz < -1e8) {
        let nz = -Infinity;
        if (sx > 0 && src.idBuf[si - 1] !== 0 && src.zBuf[si - 1] > nz) nz = src.zBuf[si - 1];
        if (sx + 1 < src.aw && src.idBuf[si + 1] !== 0 && src.zBuf[si + 1] > nz) nz = src.zBuf[si + 1];
        if (sy > 0 && src.idBuf[si - src.aw] !== 0 && src.zBuf[si - src.aw] > nz) nz = src.zBuf[si - src.aw];
        if (sy + 1 < src.ah && src.idBuf[si + src.aw] !== 0 && src.zBuf[si + src.aw] > nz) nz = src.zBuf[si + src.aw];
        sz = nz > -1e8 ? nz : 0;
      }
      const wd = baseDepth + sz;
      const di = dRow + px;
      const curId = dst.idBuf[di];
      // Pixels without an ID can still have depth, such as a cached sprite or a VFX frame.
      if (wd < dst.zBuf[di] && (depthTest || (selfId !== 0 && curId === selfId))) continue;
      dst.buf32[di] = col;
      dst.emiBuf[di] = src.emiBuf[si];
      if (writeDepth) {
        // Drawn over something closer (depthTest off), the pixel is the actor's but keeps the closer depth.
        if (curId === 0 || wd >= dst.zBuf[di]) dst.zBuf[di] = wd;
        dst.idBuf[di] = selfId !== 0 ? selfId : sId;
      }
      if (px < dMinX) dMinX = px;
      if (px > dMaxX) dMaxX = px;
      if (py < dMinY) dMinY = py;
      if (py > dMaxY) dMaxY = py;
    }
  }
  if (dMaxX >= dMinX) dst.markDirty(dMinX, dMinY, dMaxX, dMaxY);
}
