// Zero-dependency deterministic 2.5D slice-stacking runtime (generated from src/ via `npm run build`).
// Works identically in Browser Canvas 2D, OffscreenCanvas, Node.js, Bun, and headless Skia workers.

// src/math.ts
var MAT_MATTE = 0;
var MAT_SATIN = 1;
var MAT_CHROME = 2;
var MAT_GLASS = 3;
var BAYER4 = new Uint8Array([
  0,
  8,
  2,
  10,
  12,
  4,
  14,
  6,
  3,
  11,
  1,
  9,
  15,
  7,
  13,
  5
]);
var clamp = (x, lo = 0, hi = 1) => x < lo ? lo : x > hi ? hi : x;
var mix = (a, b, k) => a + (b - a) * k;
var smoothstep = (x) => {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
};
var smootherstep = (x) => {
  const u = clamp(x);
  return u * u * u * (u * (u * 6 - 15) + 10);
};
var packRgba = (r, g, b, a = 255) => ((a & 255) << 24 | (b & 255) << 16 | (g & 255) << 8 | r & 255) >>> 0;
function wrapAngle(a) {
  if (!(Math.abs(a) < 1e4)) a %= Math.PI * 2;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function wrapAngleDiff(target, cur) {
  return cur + wrapAngle(target - cur);
}
function dampedSpring(x, v, target, dt, freq, zeta) {
  const w = 2 * Math.PI * freq;
  const k = w * dt;
  if (k > 0 && k < Infinity && k * (k + 4 * zeta) >= 4) {
    const n = Math.min(1e3, Math.ceil(k * (1 + 2 * zeta)));
    for (let i = 0; i < n; i++) [x, v] = dampedSpring(x, v, target, dt / n, freq, zeta);
    return [x, v];
  }
  const a = w * w * (target - x) - 2 * zeta * w * v;
  const vn = v + a * dt;
  return [x + vn * dt, vn];
}
function rotAxis(axis, rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  if (axis === "x") return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === "y") return [c, 0, s, 0, 1, 0, -s, 0, c];
  if (axis === "z") return [c, -s, 0, s, c, 0, 0, 0, 1];
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}
function rotXYZ(rx, ry, rz) {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cz * cy,
    cz * sy * sx - sz * cx,
    cz * sy * cx + sz * sx,
    sz * cy,
    sz * sy * sx + cz * cx,
    sz * sy * cx - cz * sx,
    -sy,
    cy * sx,
    cy * cx
  ];
}
function rotZXY(turn, pitch, roll) {
  const ct = Math.cos(turn), st = Math.sin(turn);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  return [
    ct * cr - st * sp * sr,
    -st * cp,
    ct * sr + st * sp * cr,
    st * cr + ct * sp * sr,
    ct * cp,
    st * sr - ct * sp * cr,
    -cp * sr,
    sp,
    cp * cr
  ];
}
function mul3(a, b) {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
  ];
}
function mulVec3(m, x, y, z) {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z
  ];
}

// src/stage.ts
function createStage(aw, ah) {
  if (!Number.isInteger(aw) || !Number.isInteger(ah) || aw < 0 || ah < 0) {
    throw new RangeError(`Stage dimensions must be non-negative integers, got ${aw}x${ah}`);
  }
  const n = aw * ah;
  const buf32 = new Uint32Array(n);
  const zBuf = new Float32Array(n).fill(-1e9);
  const idBuf = new Uint16Array(n);
  const shBuf = new Uint8Array(n);
  const emiBuf = new Uint8Array(n);
  const stage = {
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
    markDirty(x0, y0, x1, y1) {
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
      if (stage._dirtyAll || dw > 0 && dh > 0 && dw * dh > n * 0.25) {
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
    setPixel(x, y, col, depth, rawId = 0, emissive = 0) {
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
    pick(x, y) {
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
        y: iy
      };
    }
  };
  return stage;
}

// src/volume.ts
function decodeStripVolume(slices, meta, { normals = null, materials = null, emissive = null, yOffset = 0, isAtlas = false } = {}) {
  const { w, l, h } = meta;
  const label = meta.name || "part";
  if (!Number.isInteger(w) || !Number.isInteger(l) || !Number.isInteger(h) || w < 0 || l < 0 || h < 0) {
    throw new RangeError(`Invalid volume dimensions for ${label}: ${w}x${l}x${h}`);
  }
  if (!Number.isInteger(yOffset) || yOffset < 0) {
    throw new RangeError(`Invalid yOffset for ${label}: ${yOffset}`);
  }
  if (!isAtlas && yOffset === 0 && (slices.width !== w * h || slices.height !== l)) {
    throw new Error(`Strip mismatch for ${label}: got ${slices.width}x${slices.height}, expected ${w * h}x${l}`);
  }
  if (!(slices.width >= w * h) || !(yOffset + l <= slices.height)) {
    throw new Error(`Atlas row out of bounds for ${label}: need ${w * h}x(${yOffset}+${l}), atlas is ${slices.width}x${slices.height}`);
  }
  const n = w * l * h;
  const sw = slices.width;
  const minBytes = n > 0 ? (yOffset + l) * sw * 4 : 0;
  const maps = [
    [slices, "slices"],
    [normals, "normals"],
    [materials, "materials"],
    [emissive, "emissive"]
  ];
  for (const [img, tag] of maps) {
    if (!img) continue;
    if (img.width !== sw || !(img.height >= yOffset + l)) {
      throw new Error(`${tag} mismatch for ${label}: got ${img.width}x${img.height}`);
    }
    if (minBytes > 0 && !(img.data && img.data.length >= minBytes)) {
      throw new RangeError(`${tag} buffer too short for ${label}`);
    }
  }
  const sD = slices.data;
  const nD = normals ? normals.data : null;
  const mD = materials ? materials.data : null;
  const eD = emissive ? emissive.data : null;
  const strideZ = l * w;
  const sliceBounds = new Int16Array(h * 4);
  const sliceNonEmpty = new Uint8Array(h);
  const boundsXZ = new Int16Array(l * 4);
  const nonEmptyXZ = new Uint8Array(l);
  const boundsYZ = new Int16Array(w * 4);
  const nonEmptyYZ = new Uint8Array(w);
  for (let y = 0; y < l; y++) {
    const o = y * 4;
    boundsXZ[o] = w;
    boundsXZ[o + 1] = -1;
    boundsXZ[o + 2] = h;
    boundsXZ[o + 3] = -1;
  }
  for (let x = 0; x < w; x++) {
    const o = x * 4;
    boundsYZ[o] = l;
    boundsYZ[o + 1] = -1;
    boundsYZ[o + 2] = h;
    boundsYZ[o + 3] = -1;
  }
  let voxId = new Uint16Array(n);
  let cap = Math.min(n + 1, Math.max(256, (n >> 2) + 16));
  let vPalBuf = new Uint32Array(cap);
  let vNormBuf = nD ? new Int8Array(cap * 3) : null;
  let vMetaBuf = mD || eD ? new Uint8Array(cap) : null;
  const grow = () => {
    const nCap = Math.min(n + 1, cap * 2);
    const np = new Uint32Array(nCap);
    np.set(vPalBuf);
    vPalBuf = np;
    if (vNormBuf) {
      const nn = new Int8Array(nCap * 3);
      nn.set(vNormBuf);
      vNormBuf = nn;
    }
    if (vMetaBuf) {
      const nm = new Uint8Array(nCap);
      nm.set(vMetaBuf);
      vMetaBuf = nm;
    }
    cap = nCap;
  };
  const palMap = /* @__PURE__ */ new Map();
  const palList = [];
  let lastKey = -1, lastPid = 0;
  let nextId = 1;
  let hasSpec = false;
  let hasEmi = false;
  const nScale = 127 / 127.5;
  for (let z = 0; z < h; z++) {
    let x0 = w, x1 = -1, y0 = l, y1 = -1;
    const xOff = z * w, zB = z * strideZ;
    for (let y = 0; y < l; y++) {
      const rImg = (yOffset + y) * sw + xOff, rVol = zB + y * w;
      const xzO = y * 4;
      let rx0 = boundsXZ[xzO], rx1 = boundsXZ[xzO + 1];
      let rz0 = boundsXZ[xzO + 2], rz1 = boundsXZ[xzO + 3];
      for (let x = 0; x < w; x++) {
        const pi = (rImg + x) * 4;
        if (!(sD[pi + 3] > 127)) continue;
        if (nextId === 65535 && voxId instanceof Uint16Array) {
          const wide = new Int32Array(n);
          wide.set(voxId);
          voxId = wide;
        }
        if (nextId >= cap) grow();
        const sid = nextId++;
        voxId[rVol + x] = sid;
        const r8 = sD[pi], g8 = sD[pi + 1], b8 = sD[pi + 2];
        const key = r8 << 16 | g8 << 8 | b8;
        let pid;
        if (key === lastKey) {
          pid = lastPid;
        } else {
          const found = palMap.get(key);
          if (found === void 0) {
            pid = palList.length / 3;
            palMap.set(key, pid);
            palList.push(r8, g8, b8);
          } else {
            pid = found;
          }
          lastKey = key;
          lastPid = pid;
        }
        vPalBuf[sid] = pid;
        if (vNormBuf && nD) {
          const ni = sid * 3;
          vNormBuf[ni] = Math.round(nD[pi] * nScale - 127);
          vNormBuf[ni + 1] = Math.round(nD[pi + 1] * nScale - 127);
          vNormBuf[ni + 2] = Math.round(nD[pi + 2] * nScale - 127);
        }
        if (vMetaBuf) {
          const mv = mD ? mD[pi] < 43 ? 0 : mD[pi] < 128 ? 1 : mD[pi] < 213 ? 2 : 3 : 0;
          const ev = eD && eD[pi + 3] > 127 ? 1 : 0;
          if (mv > 0) hasSpec = true;
          if (ev) hasEmi = true;
          vMetaBuf[sid] = mv | ev << 2;
        }
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (x < rx0) rx0 = x;
        if (x > rx1) rx1 = x;
        if (z < rz0) rz0 = z;
        if (z > rz1) rz1 = z;
        const yzO = x * 4;
        if (y < boundsYZ[yzO]) boundsYZ[yzO] = y;
        if (y > boundsYZ[yzO + 1]) boundsYZ[yzO + 1] = y;
        if (z < boundsYZ[yzO + 2]) boundsYZ[yzO + 2] = z;
        if (z > boundsYZ[yzO + 3]) boundsYZ[yzO + 3] = z;
      }
      boundsXZ[xzO] = rx0;
      boundsXZ[xzO + 1] = rx1;
      boundsXZ[xzO + 2] = rz0;
      boundsXZ[xzO + 3] = rz1;
    }
    const zO = z * 4;
    sliceBounds[zO] = x0;
    sliceBounds[zO + 1] = x1;
    sliceBounds[zO + 2] = y0;
    sliceBounds[zO + 3] = y1;
    sliceNonEmpty[z] = x1 >= x0 ? 1 : 0;
  }
  for (let y = 0; y < l; y++) nonEmptyXZ[y] = boundsXZ[y * 4 + 1] >= boundsXZ[y * 4] ? 1 : 0;
  for (let x = 0; x < w; x++) nonEmptyYZ[x] = boundsYZ[x * 4 + 1] >= boundsYZ[x * 4] ? 1 : 0;
  const occCount = nextId - 1;
  const palCount = palList.length / 3;
  const palRgb = new Uint8Array(palList);
  const vPal = palCount <= 255 ? new Uint8Array(nextId) : palCount <= 65535 ? new Uint16Array(nextId) : new Uint32Array(nextId);
  for (let i = 1; i < nextId; i++) vPal[i] = vPalBuf[i];
  const vNorm = vNormBuf ? vNormBuf.slice(0, nextId * 3) : null;
  const vMeta = vMetaBuf ? vMetaBuf.slice(0, nextId) : null;
  return attachLazyVolumeViews({
    name: meta.name || "part",
    w,
    l,
    h,
    strideZ,
    occCount,
    palCount,
    palRgb,
    offset: meta.offset ? [meta.offset[0], meta.offset[1], meta.offset[2]] : [0, 0, 0],
    pivot: meta.pivot ? [meta.pivot[0], meta.pivot[1], meta.pivot[2]] : [(w - 1) * 0.5, (l - 1) * 0.5, 0],
    voxId,
    vPal,
    vNorm,
    vMeta,
    hasSpec,
    hasEmi,
    sliceBounds,
    sliceNonEmpty,
    boundsXZ,
    nonEmptyXZ,
    boundsYZ,
    nonEmptyYZ,
    _celLut: null,
    _celAmb: NaN,
    _celEmi: NaN,
    _lazyOcc: null,
    _lazyRgb: null,
    _lazyNorm: null,
    _lazyMat: null,
    _lazyEmi: null,
    _lazySurf: null
  });
}
function attachLazyVolumeViews(raw) {
  const vol = raw;
  const { w, l, h, strideZ, voxId, vPal, vMeta, palRgb, sliceBounds, sliceNonEmpty } = vol;
  const n = w * l * h;
  Object.defineProperties(vol, {
    surf: {
      enumerable: true,
      configurable: true,
      get() {
        if (!vol._lazySurf) {
          const sxL = [], syL = [], szL = [], viL = [];
          for (let z = 0; z < h; z++) {
            if (!sliceNonEmpty[z]) continue;
            const zB = z * strideZ, zO = z * 4;
            const x0 = sliceBounds[zO], x1 = sliceBounds[zO + 1], y0 = sliceBounds[zO + 2], y1 = sliceBounds[zO + 3];
            for (let y = y0; y <= y1; y++) {
              const rVol = zB + y * w;
              for (let x = x0; x <= x1; x++) {
                const vi = rVol + x;
                if (!voxId[vi]) continue;
                if (x === 0 || x === w - 1 || y === 0 || y === l - 1 || z === 0 || z === h - 1 || !voxId[vi - 1] || !voxId[vi + 1] || !voxId[vi - w] || !voxId[vi + w] || !voxId[vi - strideZ] || !voxId[vi + strideZ]) {
                  sxL.push(x);
                  syL.push(y);
                  szL.push(z);
                  viL.push(vi);
                }
              }
            }
          }
          vol._lazySurf = { count: sxL.length, x: new Float32Array(sxL), y: new Float32Array(syL), z: new Float32Array(szL), vi: new Int32Array(viL) };
        }
        return vol._lazySurf;
      }
    },
    occ: {
      enumerable: true,
      configurable: true,
      get() {
        if (!vol._lazyOcc) {
          const out = new Uint8Array(n);
          for (let i = 0; i < n; i++) if (voxId[i]) out[i] = 1;
          vol._lazyOcc = out;
        }
        return vol._lazyOcc;
      }
    },
    rgb: {
      enumerable: true,
      configurable: true,
      get() {
        if (!vol._lazyRgb) {
          const out = new Uint8Array(n * 3);
          for (let i = 0; i < n; i++) {
            const sid = voxId[i];
            if (!sid) continue;
            const po = vPal[sid] * 3, ri = i * 3;
            out[ri] = palRgb[po];
            out[ri + 1] = palRgb[po + 1];
            out[ri + 2] = palRgb[po + 2];
          }
          vol._lazyRgb = out;
        }
        return vol._lazyRgb;
      }
    },
    norm: {
      enumerable: true,
      configurable: true,
      get() {
        if (!vol._lazyNorm) {
          const out = new Float32Array(n * 3);
          const vNorm = vol.vNorm;
          for (let i = 0; i < n; i++) {
            const sid = voxId[i];
            if (!sid) continue;
            const ri = i * 3;
            if (vNorm) {
              const ni = sid * 3;
              out[ri] = vNorm[ni] / 127;
              out[ri + 1] = vNorm[ni + 1] / 127;
              out[ri + 2] = vNorm[ni + 2] / 127;
            } else {
              out[ri + 2] = 1;
            }
          }
          vol._lazyNorm = out;
        }
        return vol._lazyNorm;
      }
    },
    mat: {
      enumerable: true,
      configurable: true,
      get() {
        if (!vol._lazyMat) {
          const out = new Uint8Array(n);
          if (vMeta) for (let i = 0; i < n; i++) {
            const sid = voxId[i];
            if (sid) out[i] = vMeta[sid] & 3;
          }
          vol._lazyMat = out;
        }
        return vol._lazyMat;
      }
    },
    emi: {
      enumerable: true,
      configurable: true,
      get() {
        if (!vol._lazyEmi) {
          const out = new Uint8Array(n);
          if (vMeta) for (let i = 0; i < n; i++) {
            const sid = voxId[i];
            if (sid) out[i] = vMeta[sid] >> 2 & 1;
          }
          vol._lazyEmi = out;
        }
        return vol._lazyEmi;
      }
    }
  });
  return vol;
}
function decodeAtlasPart(atlasImages, rigMeta, partMeta) {
  const row = rigMeta.atlas?.parts?.[partMeta.name];
  if (!row) throw new Error(`Part '${partMeta.name}' not found in rig.atlas.parts`);
  return decodeStripVolume(atlasImages.slices, partMeta, {
    normals: atlasImages.normals || null,
    materials: atlasImages.materials || null,
    emissive: atlasImages.emissive || null,
    yOffset: row.y,
    isAtlas: true
  });
}

// src/raster.ts
function buildCelLut(vol, amb, emiBoost) {
  const { palRgb, palCount } = vol;
  const lut = vol._celLut && vol._celLut.length === palCount * 5 ? vol._celLut : new Uint32Array(palCount * 5);
  const b0 = 0.73 * amb, b1 = 0.87 * amb, b2 = 1.01 * amb, b3 = 1.14 * amb;
  for (let p = 0; p < palCount; p++) {
    const r = palRgb[p * 3], g = palRgb[p * 3 + 1], b = palRgb[p * 3 + 2];
    const o = p * 5;
    lut[o] = (255 << 24 | clamp(Math.round(b * b0), 0, 255) << 16 | clamp(Math.round(g * b0), 0, 255) << 8 | clamp(Math.round(r * b0), 0, 255)) >>> 0;
    lut[o + 1] = (255 << 24 | clamp(Math.round(b * b1), 0, 255) << 16 | clamp(Math.round(g * b1), 0, 255) << 8 | clamp(Math.round(r * b1), 0, 255)) >>> 0;
    lut[o + 2] = (255 << 24 | clamp(Math.round(b * b2), 0, 255) << 16 | clamp(Math.round(g * b2), 0, 255) << 8 | clamp(Math.round(r * b2), 0, 255)) >>> 0;
    lut[o + 3] = (255 << 24 | clamp(Math.round(b * b3), 0, 255) << 16 | clamp(Math.round(g * b3), 0, 255) << 8 | clamp(Math.round(r * b3), 0, 255)) >>> 0;
    lut[o + 4] = (255 << 24 | Math.min(255, Math.round(b * emiBoost + 8)) << 16 | Math.min(255, Math.round(g * emiBoost + 12)) << 8 | Math.min(255, Math.round(r * emiBoost + 16))) >>> 0;
  }
  vol._celLut = lut;
  vol._celAmb = amb;
  vol._celEmi = emiBoost;
  return lut;
}
function defaultShadeVoxel(r8, g8, b8, wnx, wny, wnz, matId, isEmi, light) {
  if (isEmi) {
    const boost = light.emissiveBoost ?? 1.12;
    return packRgba(
      Math.min(255, Math.round(r8 * boost + 16)),
      Math.min(255, Math.round(g8 * boost + 12)),
      Math.min(255, Math.round(b8 * boost + 8))
    );
  }
  const ndl = clamp(wnx * light.lx + wny * light.ly + wnz * light.lz, -1, 1);
  const amb = light.ambient ?? 1;
  const cel = (ndl > 0.52 ? 1.14 : ndl > 0.12 ? 1.01 : ndl > -0.34 ? 0.87 : 0.73) * amb;
  const ndh = clamp(wnx * light.hx + wny * light.hy + wnz * light.hz, 0, 1);
  let spec = 0;
  if (matId === MAT_SATIN && ndh > 0.85) spec = 18;
  else if (matId === MAT_CHROME && ndh > 0.8) spec = ndh > 0.9 ? 50 : 22;
  else if (matId === MAT_GLASS && ndh > 0.88) spec = 48;
  return packRgba(
    clamp(Math.round(r8 * cel + spec), 0, 255),
    clamp(Math.round(g8 * cel + spec * 0.98), 0, 255),
    clamp(Math.round(b8 * cel + spec * 1.02), 0, 255)
  );
}
function makeLight(keyDir = [-0.52, -0.4, 0.75], squash = 0.68, { ambient = 1, emissiveBoost = 1.12 } = {}) {
  const elev = Math.asin(clamp(squash, 0.2, 1));
  const sinE = Math.sin(elev), cosE = Math.cos(elev);
  const kl = Math.hypot(keyDir[0], keyDir[1], keyDir[2]) || 1;
  const lx = keyDir[0] / kl, ly = keyDir[1] / kl, lz = keyDir[2] / kl;
  const hx0 = lx, hy0 = ly + cosE, hz0 = lz + sinE;
  const hl = Math.hypot(hx0, hy0, hz0) || 1;
  return { lx, ly, lz, hx: hx0 / hl, hy: hy0 / hl, hz: hz0 / hl, sinE, cosE, ambient, emissiveBoost };
}
function rasterSlicePlane(stage, vol, M, bx, by, bz, partId, originX, originY, squash, lift, light, shadeFn, uCol, vCol, sCol, sLen, sStep, strideU, strideV, strideS, boundsArr, nonEmptyArr, isSpread, spreadZ0, sliceSpread, hasSway, swayX, swayY, swayPow) {
  const { aw, ah, buf32, zBuf, idBuf, emiBuf } = stage;
  const { voxId, vPal, vNorm, vMeta, palRgb, hasSpec, hasEmi } = vol;
  const { sinE, cosE } = light;
  const A11 = M[uCol], A12 = M[vCol];
  const A21 = M[3 + uCol] * squash - M[6 + uCol] * lift;
  const A22 = M[3 + vCol] * squash - M[6 + vCol] * lift;
  const det = A11 * A22 - A12 * A21;
  if (Math.abs(det) < 0.08) return;
  const invDet = 1 / det;
  const duDx = A22 * invDet, duDy = -A12 * invDet;
  const dvDx = -A21 * invDet, dvDy = A11 * invDet;
  const ddDu = M[3 + uCol] * cosE + M[6 + uCol] * sinE;
  const ddDv = M[3 + vCol] * cosE + M[6 + vCol] * sinE;
  const ddDx = ddDu * duDx + ddDv * dvDx;
  const ddDy = ddDu * duDy + ddDv * dvDy;
  const ddDs = M[3 + sCol] * cosE + M[6 + sCol] * sinE;
  const duDxFp = Math.round(duDx * 65536);
  const dvDxFp = Math.round(dvDx * 65536);
  const steps = Math.floor((sLen - 0.01) / sStep);
  const reverse = ddDs >= 0;
  const sStart = reverse ? steps : 0;
  const sEnd = reverse ? -1 : steps + 1;
  const sDir = reverse ? -1 : 1;
  const invS = 1 / Math.max(1, sLen - 1);
  const isDefaultShade = shadeFn === defaultShadeVoxel;
  const amb = light.ambient ?? 1;
  const emiBoost = light.emissiveBoost ?? 1.12;
  const celLut = isDefaultShade ? vol._celAmb === amb && vol._celEmi === emiBoost && vol._celLut ? vol._celLut : buildCelLut(vol, amb, emiBoost) : null;
  const inv127 = 1 / 127;
  const llx = (M[0] * light.lx + M[3] * light.ly + M[6] * light.lz) * inv127;
  const lly = (M[1] * light.lx + M[4] * light.ly + M[7] * light.lz) * inv127;
  const llz = (M[2] * light.lx + M[5] * light.ly + M[8] * light.lz) * inv127;
  const lhx = (M[0] * light.hx + M[3] * light.hy + M[6] * light.hz) * inv127;
  const lhy = (M[1] * light.hx + M[4] * light.hy + M[7] * light.hz) * inv127;
  const lhz = (M[2] * light.hx + M[5] * light.hy + M[8] * light.hz) * inv127;
  const flatNdl = M[2] * light.lx + M[5] * light.ly + M[8] * light.lz;
  const flatNdh = M[2] * light.hx + M[5] * light.hy + M[8] * light.hz;
  const flatBand = flatNdl > 0.52 ? 3 : flatNdl > 0.12 ? 2 : flatNdl > -0.34 ? 1 : 0;
  const padX = 0.5 * (Math.abs(A11) + Math.abs(A12));
  const padY = 0.5 * (Math.abs(A21) + Math.abs(A22));
  let dMinX = aw, dMinY = ah, dMaxX = -1, dMaxY = -1;
  const fastFlatMatte = isDefaultShade && !vNorm && !hasSpec && !hasEmi && celLut !== null;
  const fastMatte = isDefaultShade && !hasSpec && !hasEmi && vNorm !== null && celLut !== null;
  const b0 = 0.73 * amb, b1 = 0.87 * amb, b2 = 1.01 * amb, b3 = 1.14 * amb;
  const mS0 = M[sCol], mS1 = M[3 + sCol], mS2 = M[6 + sCol];
  for (let si = sStart; si !== sEnd; si += sDir) {
    const sf = si * sStep;
    const s = Math.min(sLen - 1, Math.floor(sf));
    if (!nonEmptyArr[s]) continue;
    const bOff = s * 4;
    const u0 = boundsArr[bOff], u1 = boundsArr[bOff + 1];
    const v0 = boundsArr[bOff + 2], v1 = boundsArr[bOff + 3];
    const sBase = s * strideS;
    const depthBias = sStep < 0.9 && sf - s > 0.25 ? -0.25 : 0;
    let swDx = 0, swDy = 0;
    if (hasSway) {
      const kSw = Math.pow(sf * invS, swayPow);
      swDx = swayX * kSw;
      swDy = swayY * kSw;
    }
    const wx0 = bx + mS0 * sf + swDx;
    const wy0 = by + mS1 * sf + swDy;
    let wz0 = bz + mS2 * sf;
    if (isSpread) wz0 = spreadZ0 + (wz0 - spreadZ0) * sliceSpread;
    const sx0 = originX + wx0;
    const sy0 = originY + wy0 * squash - wz0 * lift;
    const d0 = wy0 * cosE + wz0 * sinE + depthBias;
    const c0x = sx0 + A11 * u0 + A12 * v0, c0y = sy0 + A21 * u0 + A22 * v0;
    const c1x = sx0 + A11 * u1 + A12 * v0, c1y = sy0 + A21 * u1 + A22 * v0;
    const c2x = sx0 + A11 * u0 + A12 * v1, c2y = sy0 + A21 * u0 + A22 * v1;
    const c3x = sx0 + A11 * u1 + A12 * v1, c3y = sy0 + A21 * u1 + A22 * v1;
    const minX = Math.max(1, Math.floor(Math.min(c0x, c1x, c2x, c3x) - padX));
    const maxX = Math.min(aw - 2, Math.ceil(Math.max(c0x, c1x, c2x, c3x) + padX));
    const minY = Math.max(1, Math.floor(Math.min(c0y, c1y, c2y, c3y) - padY));
    const maxY = Math.min(ah - 2, Math.ceil(Math.max(c0y, c1y, c2y, c3y) + padY));
    if (minX > maxX || minY > maxY) continue;
    if (minX < dMinX) dMinX = minX;
    if (minY < dMinY) dMinY = minY;
    if (maxX > dMaxX) dMaxX = maxX;
    if (maxY > dMaxY) dMaxY = maxY;
    const fullId = partId << 7 | (isSpread ? s & 127 : 0);
    const uLo = u0 - 0.5, uHi = u1 + 0.5;
    const vLo = v0 - 0.5, vHi = v1 + 0.5;
    const uMinFp = u0 * 65536, uMaxFp = (u1 + 1) * 65536 - 1;
    const vMinFp = v0 * 65536, vMaxFp = (v1 + 1) * 65536 - 1;
    let uRow = duDx * (minX - sx0) + duDy * (minY - sy0);
    let vRow = dvDx * (minX - sx0) + dvDy * (minY - sy0);
    let dRow = d0 + ddDx * (minX - sx0) + ddDy * (minY - sy0);
    for (let py = minY; py <= maxY; py++, uRow += duDy, vRow += dvDy, dRow += ddDy) {
      let xA = minX, xB = maxX;
      if (duDx > 1e-7) {
        const a = minX + Math.ceil((uLo - uRow) / duDx - 1e-9);
        const b = minX + Math.floor((uHi - uRow) / duDx + 1e-9);
        if (a > xA) xA = a;
        if (b < xB) xB = b;
      } else if (duDx < -1e-7) {
        const a = minX + Math.ceil((uHi - uRow) / duDx - 1e-9);
        const b = minX + Math.floor((uLo - uRow) / duDx + 1e-9);
        if (a > xA) xA = a;
        if (b < xB) xB = b;
      } else if (uRow < uLo || uRow > uHi) continue;
      if (xA > xB) continue;
      if (dvDx > 1e-7) {
        const a = minX + Math.ceil((vLo - vRow) / dvDx - 1e-9);
        const b = minX + Math.floor((vHi - vRow) / dvDx + 1e-9);
        if (a > xA) xA = a;
        if (b < xB) xB = b;
      } else if (dvDx < -1e-7) {
        const a = minX + Math.ceil((vHi - vRow) / dvDx - 1e-9);
        const b = minX + Math.floor((vLo - vRow) / dvDx + 1e-9);
        if (a > xA) xA = a;
        if (b < xB) xB = b;
      } else if (vRow < vLo || vRow > vHi) continue;
      if (xA > xB) continue;
      const skip = xA - minX;
      let uFp = Math.floor((uRow + duDx * skip + 0.5) * 65536);
      let vFp = Math.floor((vRow + dvDx * skip + 0.5) * 65536);
      let depth = dRow + ddDx * skip;
      if (!Number.isFinite(uFp) || !Number.isFinite(vFp)) continue;
      while (xA <= xB && (uFp < uMinFp || uFp > uMaxFp || vFp < vMinFp || vFp > vMaxFp)) {
        if (uFp < uMinFp && duDxFp <= 0 || uFp > uMaxFp && duDxFp >= 0 || vFp < vMinFp && dvDxFp <= 0 || vFp > vMaxFp && dvDxFp >= 0) {
          xA = xB + 1;
          break;
        }
        xA++;
        uFp += duDxFp;
        vFp += dvDxFp;
        depth += ddDx;
      }
      while (xB >= xA) {
        const span = xB - xA;
        const uE = uFp + duDxFp * span, vE = vFp + dvDxFp * span;
        if (uE >= uMinFp && uE <= uMaxFp && vE >= vMinFp && vE <= vMaxFp) break;
        xB--;
      }
      if (xA > xB) continue;
      const row = py * aw;
      const idxEnd = row + xB;
      if (fastFlatMatte) {
        for (let idx = row + xA; idx <= idxEnd; idx++, uFp += duDxFp, vFp += dvDxFp, depth += ddDx) {
          if (!(depth > zBuf[idx])) continue;
          const sid = voxId[sBase + (uFp >> 16) * strideU + (vFp >> 16) * strideV];
          if (!sid) continue;
          zBuf[idx] = depth;
          buf32[idx] = celLut[vPal[sid] * 5 + flatBand];
          idBuf[idx] = fullId;
          emiBuf[idx] = 0;
        }
      } else if (fastMatte) {
        for (let idx = row + xA; idx <= idxEnd; idx++, uFp += duDxFp, vFp += dvDxFp, depth += ddDx) {
          if (!(depth > zBuf[idx])) continue;
          const sid = voxId[sBase + (uFp >> 16) * strideU + (vFp >> 16) * strideV];
          if (!sid) continue;
          zBuf[idx] = depth;
          const ni = sid * 3;
          const ndl = vNorm[ni] * llx + vNorm[ni + 1] * lly + vNorm[ni + 2] * llz;
          const band = ndl > 0.52 ? 3 : ndl > 0.12 ? 2 : ndl > -0.34 ? 1 : 0;
          buf32[idx] = celLut[vPal[sid] * 5 + band];
          idBuf[idx] = fullId;
          emiBuf[idx] = 0;
        }
      } else if (isDefaultShade && celLut !== null) {
        for (let idx = row + xA; idx <= idxEnd; idx++, uFp += duDxFp, vFp += dvDxFp, depth += ddDx) {
          if (!(depth > zBuf[idx])) continue;
          const sid = voxId[sBase + (uFp >> 16) * strideU + (vFp >> 16) * strideV];
          if (!sid) continue;
          zBuf[idx] = depth;
          idBuf[idx] = fullId;
          const md = vMeta ? vMeta[sid] : 0;
          const pIdx = vPal[sid];
          if (md & 4) {
            buf32[idx] = celLut[pIdx * 5 + 4];
            emiBuf[idx] = 1;
            continue;
          }
          let band = flatBand;
          let ndh = flatNdh;
          if (vNorm) {
            const ni = sid * 3;
            const nx = vNorm[ni], ny = vNorm[ni + 1], nz = vNorm[ni + 2];
            const ndl = nx * llx + ny * lly + nz * llz;
            band = ndl > 0.52 ? 3 : ndl > 0.12 ? 2 : ndl > -0.34 ? 1 : 0;
            ndh = nx * lhx + ny * lhy + nz * lhz;
          }
          let spec = 0;
          const mv = md & 3;
          if (mv > 0) {
            if (mv === 1 && ndh > 0.85) spec = 18;
            else if (mv === 2 && ndh > 0.8) spec = ndh > 0.9 ? 50 : 22;
            else if (mv === 3 && ndh > 0.88) spec = 48;
          }
          if (spec === 0) {
            buf32[idx] = celLut[pIdx * 5 + band];
          } else {
            const cel = band === 3 ? b3 : band === 2 ? b2 : band === 1 ? b1 : b0;
            const po = pIdx * 3;
            const rr = Math.min(255, Math.max(0, palRgb[po] * cel + spec + 0.5 | 0));
            const gg = Math.min(255, Math.max(0, palRgb[po + 1] * cel + spec * 0.98 + 0.5 | 0));
            const bb = Math.min(255, Math.max(0, palRgb[po + 2] * cel + spec * 1.02 + 0.5 | 0));
            buf32[idx] = (4278190080 | bb << 16 | gg << 8 | rr) >>> 0;
          }
          emiBuf[idx] = 0;
        }
      } else {
        for (let idx = row + xA; idx <= idxEnd; idx++, uFp += duDxFp, vFp += dvDxFp, depth += ddDx) {
          if (!(depth > zBuf[idx])) continue;
          const sid = voxId[sBase + (uFp >> 16) * strideU + (vFp >> 16) * strideV];
          if (!sid) continue;
          zBuf[idx] = depth;
          idBuf[idx] = fullId;
          const po = vPal[sid] * 3;
          let nx = 0, ny = 0, nz = 1;
          if (vNorm) {
            const ni = sid * 3;
            nx = vNorm[ni] * inv127;
            ny = vNorm[ni + 1] * inv127;
            nz = vNorm[ni + 2] * inv127;
          }
          const wnx = M[0] * nx + M[1] * ny + M[2] * nz;
          const wny = M[3] * nx + M[4] * ny + M[5] * nz;
          const wnz = M[6] * nx + M[7] * ny + M[8] * nz;
          const md = vMeta ? vMeta[sid] : 0;
          const ev = md >> 2 & 1;
          buf32[idx] = shadeFn(palRgb[po], palRgb[po + 1], palRgb[po + 2], wnx, wny, wnz, md & 3, ev, light);
          emiBuf[idx] = ev;
        }
      }
    }
  }
  if (dMaxX >= dMinX && stage.markDirty) stage.markDirty(dMinX - 1, dMinY - 1, dMaxX + 1, dMaxY + 1);
}
function drawVolumeInverse(stage, vol, inst, ctx) {
  const { w, l, h, strideZ, sliceBounds, sliceNonEmpty, boundsXZ, nonEmptyXZ, boundsYZ, nonEmptyYZ } = vol;
  const {
    M,
    bx,
    by,
    bz,
    partId = 1,
    sliceSpread = 1,
    spreadZ0 = 0,
    swayX = 0,
    swayY = 0,
    swayPow = 1.85
  } = inst;
  const { originX, originY, squash = 0.68, lift = 1, light, shadeFn = defaultShadeVoxel, planeHysteresis = 0 } = ctx;
  const isSpread = sliceSpread > 1.05 || sliceSpread < 0.95;
  const hasSway = Math.abs(swayX) > 0.02 || Math.abs(swayY) > 0.02;
  const detXY = M[0] * (M[4] * squash - M[7] * lift) - M[1] * (M[3] * squash - M[6] * lift);
  const detXZ = M[0] * (M[5] * squash - M[8] * lift) - M[2] * (M[3] * squash - M[6] * lift);
  const detYZ = M[1] * (M[5] * squash - M[8] * lift) - M[2] * (M[4] * squash - M[7] * lift);
  const aXY = Math.abs(detXY), aXZ = Math.abs(detXZ), aYZ = Math.abs(detYZ);
  const preferXY = planeHysteresis > 0 && aXY >= planeHysteresis;
  const forceXY = (isSpread || hasSway || preferXY) && aXY >= 0.08;
  if (forceXY || aXY >= aXZ && aXY >= aYZ && aXY >= 0.16) {
    const zStep = !isSpread && (preferXY || Math.abs(M[2]) > 0.3 || Math.abs(M[5] * squash - M[8] * lift) > 0.94) ? 0.5 : 1;
    rasterSlicePlane(
      stage,
      vol,
      M,
      bx,
      by,
      bz,
      partId,
      originX,
      originY,
      squash,
      lift,
      light,
      shadeFn,
      0,
      1,
      2,
      h,
      zStep,
      1,
      w,
      strideZ,
      sliceBounds,
      sliceNonEmpty,
      isSpread,
      spreadZ0,
      sliceSpread,
      hasSway,
      swayX,
      swayY,
      swayPow
    );
  } else if (aXZ >= aYZ && aXZ >= 0.16) {
    const yStep = Math.abs(M[1]) > 0.3 || Math.abs(M[4] * squash - M[7] * lift) > 0.94 ? 0.5 : 1;
    rasterSlicePlane(
      stage,
      vol,
      M,
      bx,
      by,
      bz,
      partId,
      originX,
      originY,
      squash,
      lift,
      light,
      shadeFn,
      0,
      2,
      1,
      l,
      yStep,
      1,
      strideZ,
      w,
      boundsXZ,
      nonEmptyXZ,
      false,
      0,
      1,
      false,
      0,
      0,
      1.85
    );
  } else if (aYZ >= 0.16) {
    const xStep = Math.abs(M[0]) > 0.3 || Math.abs(M[3] * squash - M[6] * lift) > 0.94 ? 0.5 : 1;
    rasterSlicePlane(
      stage,
      vol,
      M,
      bx,
      by,
      bz,
      partId,
      originX,
      originY,
      squash,
      lift,
      light,
      shadeFn,
      1,
      2,
      0,
      w,
      xStep,
      w,
      strideZ,
      1,
      boundsYZ,
      nonEmptyYZ,
      false,
      0,
      1,
      false,
      0,
      0,
      1.85
    );
  }
}
function drawProjectedShadow(stage, instances, {
  originX,
  originY,
  squash = 0.68,
  shiftX = 0.4,
  shiftY = 0.22,
  nearCol = packRgba(204, 210, 218),
  farCol = packRgba(228, 232, 238),
  dither = false,
  stride: strideOverride
}) {
  const { aw, ah, buf32, shBuf } = stage;
  shBuf.fill(0);
  let sMinX = aw, sMinY = ah, sMaxX = -1, sMaxY = -1;
  for (let ii = 0; ii < instances.length; ii++) {
    const inst = instances[ii];
    const { vol, M, bx, by, bz, sliceSpread = 1, spreadZ0 = 0, swayX = 0, swayY = 0, swayPow = 1.85 } = inst;
    const surf = vol.surf;
    const stride = strideOverride != null && strideOverride >= 1 ? Math.floor(strideOverride) : surf.count > 2200 ? 2 : 1;
    const hasSway = Math.abs(swayX) > 0.02 || Math.abs(swayY) > 0.02;
    const invH = 1 / Math.max(1, vol.h - 1);
    for (let k = 0; k < surf.count; k += stride) {
      const lx = surf.x[k], ly = surf.y[k], lz = surf.z[k];
      let wx = bx + M[0] * lx + M[1] * ly + M[2] * lz;
      let wy = by + M[3] * lx + M[4] * ly + M[5] * lz;
      let wz = bz + M[6] * lx + M[7] * ly + M[8] * lz;
      if (hasSway) {
        const kSw = Math.pow(lz * invH, swayPow);
        wx += swayX * kSw;
        wy += swayY * kSw;
      }
      if (sliceSpread > 1.05 || sliceSpread < 0.95) wz = spreadZ0 + (wz - spreadZ0) * sliceSpread;
      wz = Math.max(0, wz);
      const sxp = Math.round(originX + wx + wz * shiftX);
      const syp = Math.round(originY + (wy + wz * shiftY) * squash);
      if (sxp >= 0 && sxp < aw && syp >= 0 && syp < ah) {
        const val = wz < 9 ? 2 : 1;
        const idx = syp * aw + sxp;
        if (val > shBuf[idx]) shBuf[idx] = val;
        if (sxp < sMinX) sMinX = sxp;
        if (sxp > sMaxX) sMaxX = sxp;
        if (syp < sMinY) sMinY = syp;
        if (syp > sMaxY) sMaxY = syp;
      }
    }
  }
  if (sMaxX < sMinX) return;
  for (let py = sMinY; py <= sMaxY; py++) {
    const row = py * aw, bRow = (py & 3) << 2;
    for (let px = sMinX; px <= sMaxX; px++) {
      const v = shBuf[row + px];
      if (!v) continue;
      if (dither && BAYER4[bRow | px & 3] >= (v === 2 ? 12 : 8)) continue;
      buf32[row + px] = v === 2 ? nearCol : farCol;
    }
  }
  if (stage.markDirty) stage.markDirty(sMinX, sMinY, sMaxX, sMaxY);
}
function applyOutlines(stage, {
  outlineCol = packRgba(22, 26, 32),
  creaseCol = packRgba(34, 40, 48),
  sliceRimCol = packRgba(52, 60, 74),
  creaseDepth = 3.5,
  isSpread = false
} = {}) {
  const { aw, ah, buf32, zBuf, idBuf } = stage;
  const full = !!stage._dirtyAll || stage.dirtyX0 === void 0;
  if (!full && (stage.dirtyX0 > stage.dirtyX1 || stage.dirtyY0 > stage.dirtyY1)) return;
  const y0 = full ? 1 : Math.max(1, stage.dirtyY0 - 1);
  const y1 = full ? ah - 2 : Math.min(ah - 2, stage.dirtyY1 + 1);
  const x0 = full ? 1 : Math.max(1, stage.dirtyX0 - 1);
  const x1 = full ? aw - 2 : Math.min(aw - 2, stage.dirtyX1 + 1);
  let oMinX = aw, oMinY = ah, oMaxX = -1, oMaxY = -1;
  for (let y = y0; y <= y1; y++) {
    const row = y * aw;
    for (let x = x0; x <= x1; x++) {
      const i = row + x, id = idBuf[i];
      if (id === 0) {
        if ((idBuf[i - 1] || idBuf[i + 1] || idBuf[i - aw] || idBuf[i + aw]) && buf32[i] !== outlineCol) {
          buf32[i] = outlineCol;
          if (x < oMinX) oMinX = x;
          if (x > oMaxX) oMaxX = x;
          if (y < oMinY) oMinY = y;
          if (y > oMaxY) oMaxY = y;
        }
      } else {
        const pid = id >> 7;
        const nr = idBuf[i + 1], nb = idBuf[i + aw];
        if (nr && nr >> 7 !== pid && zBuf[i] - zBuf[i + 1] > creaseDepth || nb && nb >> 7 !== pid && zBuf[i] - zBuf[i + aw] > creaseDepth) {
          buf32[i] = creaseCol;
        } else if (isSpread && nb && nb >> 7 === pid && nb !== id && zBuf[i] > zBuf[i + aw]) {
          buf32[i] = sliceRimCol;
        }
      }
    }
  }
  if (oMaxX >= oMinX && stage.markDirty) stage.markDirty(oMinX, oMinY, oMaxX, oMaxY);
}

// src/cache.ts
function bakeSpanSprite(stage, anchorX, anchorY, baseDepth = 0, beforeOutlines) {
  const { aw, ah, buf32, zBuf, idBuf } = stage;
  const ax = Math.round(anchorX), ay = Math.round(anchorY);
  const full = !!stage._dirtyAll || stage.dirtyX0 === void 0;
  const x0 = full ? 0 : Math.max(0, stage.dirtyX0);
  const y0 = full ? 0 : Math.max(0, stage.dirtyY0);
  const x1 = full ? aw - 1 : Math.min(aw - 1, stage.dirtyX1);
  const y1 = full ? ah - 1 : Math.min(ah - 1, stage.dirtyY1);
  const runsL = [];
  const pxL = [];
  const dzL = [];
  const outlineL = [];
  let minDx = 1e9, minDy = 1e9, maxDx = -1e9, maxDy = -1e9;
  for (let y = y0; y <= y1; y++) {
    const row = y * aw;
    let x = x0;
    while (x <= x1) {
      while (x <= x1 && buf32[row + x] >>> 24 === 0) x++;
      if (x > x1) break;
      const xs = x;
      while (x <= x1 && buf32[row + x] >>> 24 !== 0) {
        const i = row + x;
        pxL.push(buf32[i]);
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
    maxDy: rMaxDy
  };
}
function createTurntableCache(renderFn, { steps = 72, size = 128, anchorX = size >> 1, anchorY = size >> 1, outline = true, outlineOpts } = {}) {
  if (!Number.isInteger(steps) || steps < 1) {
    throw new RangeError(`createTurntableCache steps must be a positive integer, got ${steps}`);
  }
  const tau = Math.PI * 2;
  const scratch = createStage(size, size);
  const slots = new Array(steps).fill(null);
  const invStep = steps / tau;
  let misses = 0, hits = 0;
  return {
    steps,
    get(angleRad) {
      if (!Number.isFinite(angleRad)) {
        throw new RangeError(`createTurntableCache.get angleRad must be finite, got ${angleRad}`);
      }
      let bi = Math.round(angleRad % tau * invStep) % steps;
      if (bi < 0) bi += steps;
      let sp = slots[bi];
      if (sp) {
        hits++;
        return sp;
      }
      misses++;
      scratch.clear(0);
      const qAngle = bi * tau / steps;
      renderFn(scratch, qAngle, anchorX, anchorY);
      const beforeOutlines = outline ? scratch.buf32.slice() : void 0;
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
    stats() {
      return { hits, misses, steps };
    }
  };
}
function blitCachedSprite(stage, sp, x, y, baseDepth = 0, { ignoreZ = false } = {}) {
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
        if (d > zBuf[di]) {
          zBuf[di] = d;
          buf32[di] = px[off + k];
          idBuf[di] = 0;
          emiBuf[di] = 0;
        }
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
            if (d > zBuf[di]) {
              zBuf[di] = d;
              buf32[di] = px[off + k];
              idBuf[di] = 0;
              emiBuf[di] = 0;
            }
          }
        }
      }
      off += len;
    }
  }
  if (stage.markDirty) stage.markDirty(bx0, by0, bx1, by1);
}

// src/rig.ts
function composeHierarchy(parts, stateByName = {}, center = [0, 0, 0], explode = 0) {
  const [rcx, rcy, rcz] = center;
  const byName = new Map(parts.map((p) => [p.name, p]));
  const resolved = /* @__PURE__ */ new Map();
  const visiting = /* @__PURE__ */ new Set();
  function solve(p) {
    const cached = resolved.get(p.name);
    if (cached) return cached;
    if (visiting.has(p.name)) {
      return { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], base: [0, 0, 0], visible: true };
    }
    visiting.add(p.name);
    const st = stateByName[p.name] || {};
    const visSelf = st.visible !== void 0 ? !!st.visible : true;
    const deg = st.angleDeg !== void 0 ? st.angleDeg : p.initialAngle || 0;
    let Rloc = p.axis ? rotAxis(p.axis, deg * Math.PI / 180) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (st.rx || st.ry || st.rz) {
      Rloc = mul3(Rloc, rotXYZ(st.rx || 0, st.ry || 0, st.rz || 0));
    }
    const [px, py, pz] = p.pivot;
    const rp = mulVec3(Rloc, px, py, pz);
    const midX = p.offset[0] + p.w * 0.5;
    const midY = p.offset[1] + p.l * 0.5;
    const midZ = p.offset[2] + p.h * 0.5;
    const tloc = [
      px - rp[0] + (st.dx || 0) + (midX - rcx) * explode * 0.55,
      py - rp[1] + (st.dy || 0) + (midY - rcy) * explode * 0.55,
      pz - rp[2] + (st.dz || 0) + midZ * explode * 0.65
    ];
    let R = Rloc, t = tloc, vis = visSelf;
    const parentMeta = p.parent ? byName.get(p.parent) : void 0;
    if (parentMeta) {
      const par = solve(parentMeta);
      vis = vis && par.visible;
      R = mul3(par.R, Rloc);
      const rt = mulVec3(par.R, tloc[0], tloc[1], tloc[2]);
      t = [rt[0] + par.t[0], rt[1] + par.t[1], rt[2] + par.t[2]];
    }
    const ro = mulVec3(R, p.offset[0], p.offset[1], p.offset[2]);
    const base = [ro[0] + t[0] - rcx, ro[1] + t[1] - rcy, ro[2] + t[2] - rcz];
    const res = { R, t, base, visible: vis };
    resolved.set(p.name, res);
    visiting.delete(p.name);
    return res;
  }
  for (const p of parts) solve(p);
  return resolved;
}
function pitchInPlane(a, b, cy, sy) {
  return Math.atan2(b[2] - a[2], (b[0] - a[0]) * cy + (b[1] - a[1]) * sy);
}
function solveLimbIK2(hip, foot, L1, L2, { nomYaw = null, maxYawDelta = 0.58, coxaLen = 0, kneeUp = true } = {}) {
  const dx = foot[0] - hip[0], dy = foot[1] - hip[1], dz = foot[2] - hip[2];
  let yaw = Math.atan2(dy, dx);
  let clamped = false;
  if (nomYaw != null) {
    const delta = wrapAngle(yaw - nomYaw);
    if (Math.abs(delta) > maxYawDelta) {
      yaw = nomYaw + clamp(delta, -maxYawDelta, maxYawDelta);
      clamped = true;
    }
  }
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const rawHoriz = Math.hypot(dx, dy);
  const horiz = Math.max(0.5, rawHoriz - coxaLen);
  if (rawHoriz - coxaLen < 0.5) clamped = true;
  const rawDist = Math.hypot(horiz, dz);
  const maxReach = L1 + L2 - 0.4;
  const minReach = Math.max(1, Math.abs(L1 - L2) + 0.4);
  const dist = clamp(rawDist, minReach, maxReach);
  const phi = Math.atan2(dz, horiz);
  const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const femurPitch = kneeUp ? phi + Math.acos(cosA) : phi - Math.acos(cosA);
  const femX = hip[0] + cy * coxaLen, femY = hip[1] + sy * coxaLen, femZ = hip[2];
  const knee = [
    femX + cy * L1 * Math.cos(femurPitch),
    femY + sy * L1 * Math.cos(femurPitch),
    femZ + L1 * Math.sin(femurPitch)
  ];
  const ankle = [
    femX + cy * dist * Math.cos(phi),
    femY + sy * dist * Math.cos(phi),
    femZ + dist * Math.sin(phi)
  ];
  const tibiaPitch = pitchInPlane(knee, ankle, cy, sy);
  return {
    yaw,
    femurPitch,
    tibiaPitch,
    femurOrigin: [femX, femY, femZ],
    knee,
    ankle,
    reachRatio: rawDist / (L1 + L2),
    clamped: clamped || rawDist > maxReach || rawDist < minReach
  };
}
function solveLimbIK3(hip, foot, L1, L2, L3, { nomYaw = null, maxYawDelta = 0.24, tarsusPitchNear = -1.14, tarsusPitchFar = -0.68 } = {}) {
  const dx = foot[0] - hip[0], dy = foot[1] - hip[1], dz = foot[2] - hip[2];
  let yaw = Math.atan2(dy, dx);
  let clamped = false;
  if (nomYaw != null) {
    const delta = wrapAngle(yaw - nomYaw);
    if (Math.abs(delta) > maxYawDelta) {
      yaw = nomYaw + clamp(delta, -maxYawDelta, maxYawDelta);
      clamped = true;
    }
  }
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const rawHoriz = Math.hypot(dx, dy);
  const horiz = Math.max(1, rawHoriz);
  const rawDist = Math.hypot(horiz, dz);
  const reachRatio = rawDist / (L1 + L2 + L3);
  const tarsusPitch = mix(tarsusPitchNear, tarsusPitchFar, clamp((reachRatio - 0.65) / 0.3, 0, 1));
  const rawAr = horiz - L3 * Math.cos(tarsusPitch);
  const ar = Math.max(1, rawAr);
  if (rawHoriz < 1 || rawAr < 1) clamped = true;
  const az = dz - L3 * Math.sin(tarsusPitch);
  const rawAnkleDist = Math.hypot(ar, az);
  const dist = clamp(rawAnkleDist, Math.max(1, Math.abs(L1 - L2) + 0.4), L1 + L2 - 0.5);
  if (dist !== rawAnkleDist) clamped = true;
  const phi = Math.atan2(az, ar);
  const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const femurPitch = phi + Math.acos(cosA);
  const knee = [
    hip[0] + cy * L1 * Math.cos(femurPitch),
    hip[1] + sy * L1 * Math.cos(femurPitch),
    hip[2] + L1 * Math.sin(femurPitch)
  ];
  const ankle = [
    hip[0] + cy * dist * Math.cos(phi),
    hip[1] + sy * dist * Math.cos(phi),
    hip[2] + dist * Math.sin(phi)
  ];
  const tibiaPitch = pitchInPlane(knee, ankle, cy, sy);
  return { yaw, femurPitch, tibiaPitch, tarsusPitch, knee, ankle, reachRatio, clamped };
}
function smoothSwingArc(u) {
  if (u < 0.32) return smootherstep(u / 0.32);
  if (u > 0.68) return 1 - smootherstep((u - 0.68) / 0.32);
  return 1;
}
function alternatingGroups(legs) {
  const groups = [[], []];
  for (const side of [0, 1]) {
    legs.map((leg, li) => ({ li, x: leg.stanceLocal[0], y: leg.stanceLocal[1] })).filter((leg) => (leg.x < 0 ? 0 : 1) === side).sort((a, b) => a.y - b.y).forEach((leg, rank) => groups[(rank + side) % 2].push(leg.li));
  }
  return groups.filter((g) => g.length > 0);
}
function createGaitController(legs, {
  groups = null,
  stepDur = 0.13,
  stepHeight = 8,
  strideThresh = 5.4,
  stagger = 0.019,
  lead = 0.08,
  flare = 2.4,
  groundZ = () => 0,
  swingCurve = "smooth"
} = {}) {
  const n = legs.length;
  const gaitGroups = groups || (n === 8 ? [[4, 1, 6, 3], [0, 5, 2, 7]] : n === 4 ? [[0, 3], [1, 2]] : n === 2 ? [[0], [1]] : alternatingGroups(legs));
  const fx = new Float64Array(n), fy = new Float64Array(n), fz = new Float64Array(n);
  const active = new Uint8Array(n);
  const startT = new Float64Array(n);
  const fromX = new Float64Array(n), fromY = new Float64Array(n), fromZ = new Float64Array(n);
  const toX = new Float64Array(n), toY = new Float64Array(n), toZ = new Float64Array(n);
  const flareX = new Float64Array(n), flareY = new Float64Array(n);
  const queuedT = new Float64Array(n).fill(-1e9);
  const stepEvents = [];
  let lastGroup = gaitGroups.length - 1;
  function idealFoot(li, bx, by, turn, stanceScale = 1) {
    const c = Math.cos(turn), s = Math.sin(turn);
    const lx = legs[li].stanceLocal[0] * stanceScale;
    const ly = legs[li].stanceLocal[1] * stanceScale;
    return [bx + c * lx - s * ly, by + s * lx + c * ly];
  }
  function reset(bx, by, turn, stanceScale = 1) {
    lastGroup = gaitGroups.length - 1;
    active.fill(0);
    queuedT.fill(-1e9);
    stepEvents.length = 0;
    for (let li = 0; li < n; li++) {
      const [ix, iy] = idealFoot(li, bx, by, turn, stanceScale);
      fx[li] = ix;
      fy[li] = iy;
      fz[li] = groundZ(ix, iy);
    }
  }
  function launch(li, tNow, tx, ty, bx, by, useFlare = true) {
    active[li] = 1;
    startT[li] = tNow;
    fromX[li] = fx[li];
    fromY[li] = fy[li];
    fromZ[li] = fz[li];
    toX[li] = tx;
    toY[li] = ty;
    toZ[li] = groundZ(tx, ty);
    if (useFlare && flare > 0) {
      const rx = tx - bx, ry = ty - by, rl = Math.hypot(rx, ry) || 1;
      flareX[li] = rx / rl * flare;
      flareY[li] = ry / rl * flare;
    } else {
      flareX[li] = 0;
      flareY[li] = 0;
    }
    stepEvents.push({ tLand: +(tNow + stepDur).toFixed(4), leg: li, x: +tx.toFixed(2), y: +ty.toFixed(2), z: +toZ[li].toFixed(2) });
  }
  function step(t, { bx, by, turn, vx = 0, vy = 0, angV = 0, walkMode = 1, stanceScale = 1 }) {
    for (let li = 0; li < n; li++) {
      if (queuedT[li] > -1e8 && t >= queuedT[li]) {
        queuedT[li] = -1e9;
        if (!active[li]) {
          const [lx, ly] = idealFoot(li, bx + vx * lead, by + vy * lead, turn + angV * lead, stanceScale);
          launch(li, t, lx, ly, bx, by, true);
        }
      }
    }
    const anyBusy = gaitGroups.some((g) => g.some((li) => active[li] || queuedT[li] > -1e8));
    if (walkMode === 1 && !anyBusy && n > 0) {
      const nextG = (lastGroup + 1) % gaitGroups.length;
      const errOf = (grp) => {
        let m = 0;
        for (const li of grp) {
          const [ix, iy] = idealFoot(li, bx, by, turn, stanceScale);
          const d = Math.hypot(fx[li] - ix, fy[li] - iy);
          if (d > m) m = d;
        }
        return m;
      };
      const pick = errOf(gaitGroups[nextG]) > strideThresh ? nextG : errOf(gaitGroups[lastGroup]) > strideThresh * 1.55 ? lastGroup : -1;
      if (pick >= 0) {
        lastGroup = pick;
        const grp = gaitGroups[pick];
        for (let k = 0; k < grp.length; k++) {
          const li = grp[k];
          if (k === 0) {
            const [lx, ly] = idealFoot(li, bx + vx * lead, by + vy * lead, turn + angV * lead, stanceScale);
            launch(li, t, lx, ly, bx, by, true);
          } else {
            queuedT[li] = t + k * stagger;
          }
        }
      }
    } else if (walkMode === 2 && !anyBusy) {
      let bestLi = -1, bestErr = strideThresh * 0.65;
      for (let li = 0; li < n; li++) {
        const [ix, iy] = idealFoot(li, bx, by, turn, stanceScale);
        const d = Math.hypot(fx[li] - ix, fy[li] - iy);
        if (d > bestErr) {
          bestErr = d;
          bestLi = li;
        }
      }
      if (bestLi >= 0) {
        const [ix, iy] = idealFoot(bestLi, bx, by, turn, stanceScale);
        launch(bestLi, t, ix, iy, bx, by, false);
      }
    }
    for (let li = 0; li < n; li++) {
      if (active[li]) {
        const u = clamp((t - startT[li]) / stepDur, 0, 1);
        const su = swingCurve === "smooth" ? smootherstep((u - 0.06) / 0.88) : smoothstep(u);
        const arc = Math.sin(u * Math.PI);
        fx[li] = mix(fromX[li], toX[li], su) + flareX[li] * arc;
        fy[li] = mix(fromY[li], toY[li], su) + flareY[li] * arc;
        const zLin = mix(fromZ[li], toZ[li], su);
        const zClear = Math.max(fromZ[li], toZ[li]) - zLin;
        const liftK = swingCurve === "smooth" ? smoothSwingArc(u) : Math.pow(arc, 0.78);
        fz[li] = zLin + (zClear + stepHeight) * liftK;
        if (u >= 1) {
          active[li] = 0;
          fx[li] = toX[li];
          fy[li] = toY[li];
          fz[li] = toZ[li];
        }
      }
    }
    return { fx, fy, fz, active };
  }
  return { reset, step, idealFoot, fx, fy, fz, active, stepEvents };
}
function auditGait(frames) {
  let maxReach = 0;
  let minClearanceDeg = 180;
  let maxStanceSlide = 0;
  let maxRenderedSlide = 0;
  let prev = null;
  for (const fr of frames) {
    const yaws = [];
    for (let li = 0; li < fr.legs.length; li++) {
      const lg = fr.legs[li];
      if (lg.reachRatio > maxReach) maxReach = lg.reachRatio;
      yaws.push(lg.yaw);
      if (prev && !lg.active && !prev.legs[li].active) {
        const slide = Math.hypot(lg.foot[0] - prev.legs[li].foot[0], lg.foot[1] - prev.legs[li].foot[1]);
        if (slide > maxStanceSlide) maxStanceSlide = slide;
        const pAnkle = prev.legs[li].ankle;
        if (lg.ankle && pAnkle) {
          const rSlide = Math.hypot(lg.ankle[0] - pAnkle[0], lg.ankle[1] - pAnkle[1]);
          if (rSlide > maxRenderedSlide) maxRenderedSlide = rSlide;
        }
      }
    }
    for (let i = 0; i < yaws.length; i++) {
      for (let j = i + 1; j < yaws.length; j++) {
        const sep = Math.abs(wrapAngle(yaws[i] - yaws[j])) * (180 / Math.PI);
        if (sep < minClearanceDeg) minClearanceDeg = sep;
      }
    }
    prev = fr;
  }
  return { maxReach, minClearanceDeg, maxStanceSlide, maxRenderedSlide };
}
function createMonotoneSpline(keys, channels) {
  const n = keys.length;
  if (n < 2) throw new Error("createMonotoneSpline needs at least 2 keyframes");
  const ts = keys.map((k) => k.t);
  const tangents = {};
  for (const ch of channels) {
    const ys = keys.map((k) => k[ch]);
    const d = new Float64Array(n - 1);
    const m = new Float64Array(n);
    for (let i = 0; i < n - 1; i++) {
      const h = Math.max(1e-6, ts[i + 1] - ts[i]);
      d[i] = (ys[i + 1] - ys[i]) / h;
    }
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      m[i] = d[i - 1] * d[i] <= 0 ? 0 : 0.5 * (d[i - 1] + d[i]);
    }
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-9) {
        m[i] = 0;
        m[i + 1] = 0;
      } else {
        const a = m[i] / d[i], b = m[i + 1] / d[i];
        const s2 = a * a + b * b;
        if (s2 > 9) {
          const tau = 3 / Math.sqrt(s2);
          m[i] = tau * a * d[i];
          m[i + 1] = tau * b * d[i];
        }
      }
    }
    tangents[ch] = { ys, m };
  }
  return function evalAt(t) {
    const val = {};
    const vel = {};
    if (t <= ts[0]) {
      for (const ch of channels) {
        val[ch] = tangents[ch].ys[0];
        vel[ch] = 0;
      }
      return { val, vel };
    }
    if (t >= ts[n - 1]) {
      for (const ch of channels) {
        val[ch] = tangents[ch].ys[n - 1];
        vel[ch] = 0;
      }
      return { val, vel };
    }
    let i = 0;
    while (i < n - 2 && t > ts[i + 1]) i++;
    const h = Math.max(1e-6, ts[i + 1] - ts[i]);
    const u = (t - ts[i]) / h;
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const d00 = 6 * u2 - 6 * u;
    const d10 = 3 * u2 - 4 * u + 1;
    const d01 = -6 * u2 + 6 * u;
    const d11 = 3 * u2 - 2 * u;
    for (const ch of channels) {
      const { ys, m } = tangents[ch];
      val[ch] = h00 * ys[i] + h10 * h * m[i] + h01 * ys[i + 1] + h11 * h * m[i + 1];
      vel[ch] = (d00 * ys[i] + d01 * ys[i + 1]) / h + d10 * m[i] + d11 * m[i + 1];
    }
    return { val, vel };
  };
}
function stepRotorcraftCoupled(state, target, dt, {
  posFreq = 1.4,
  posZeta = 0.94,
  altFreq = 1.8,
  altZeta = 0.9,
  yawFreq = 1.25,
  yawZeta = 0.92,
  maxTurnRate = 1.55,
  attFreq = 2,
  attZeta = 0.85,
  pitchAccelGain = 24e-4,
  pitchDragGain = 14e-4,
  rollAccelGain = 38e-4,
  maxPitch = 0.28,
  maxRoll = 0.38
} = {}) {
  if (!(dt > 0)) return state;
  const prevVx = state.vx, prevVy = state.vy;
  [state.x, state.vx] = dampedSpring(state.x, state.vx, target.x, dt, posFreq, posZeta);
  [state.y, state.vy] = dampedSpring(state.y, state.vy, target.y, dt, posFreq, posZeta);
  [state.alt, state.vz] = dampedSpring(state.alt, state.vz, target.alt, dt, altFreq, altZeta);
  if (state.alt < 0) {
    state.alt = 0;
    state.vz = 0;
  }
  const wantTurn = wrapAngleDiff(target.turn, state.turn);
  const wY = 2 * Math.PI * yawFreq;
  const aY = wY * wY * (wantTurn - state.turn) - 2 * yawZeta * wY * state.turnV;
  state.turnV = clamp(state.turnV + aY * dt, -maxTurnRate, maxTurnRate);
  state.turn += state.turnV * dt;
  const ax = (state.vx - prevVx) / dt;
  const ay = (state.vy - prevVy) / dt;
  const fwdX = Math.sin(state.turn), fwdY = -Math.cos(state.turn);
  const rgtX = Math.cos(state.turn), rgtY = Math.sin(state.turn);
  const aFwd = ax * fwdX + ay * fwdY;
  const vFwd = state.vx * fwdX + state.vy * fwdY;
  const aLat = ax * rgtX + ay * rgtY;
  const airK = clamp(state.alt / 4, 0, 1);
  const tPitch = airK * clamp(aFwd * pitchAccelGain + vFwd * pitchDragGain + (target.pitchBias || 0), -maxPitch, maxPitch);
  const tRoll = airK * clamp(-aLat * rollAccelGain + (target.rollBias || 0), -maxRoll, maxRoll);
  [state.pitch, state.pitchV] = dampedSpring(state.pitch, state.pitchV, tPitch, dt, attFreq, attZeta);
  [state.roll, state.rollV] = dampedSpring(state.roll, state.rollV, tRoll, dt, attFreq, attZeta);
  return state;
}
function stepFlexibleProps(props, {
  t = 0,
  dt = 1 / 240,
  downwash = null,
  wind = [0.6, 0.2],
  blasts = []
} = {}) {
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    if (!p.flex) continue;
    let fx = wind[0] * (0.7 + 0.3 * Math.sin(t * 1.4 + i * 1.7));
    let fy = wind[1] * (0.7 + 0.3 * Math.cos(t * 1.1 + i * 2.3));
    if (downwash && downwash.strength > 0.01) {
      const dx = p.x - downwash.x, dy = p.y - downwash.y;
      const dist = Math.hypot(dx, dy);
      const R = downwash.radius || 95;
      const Hge = downwash.geHeight || 24;
      const ge = 1 / (1 + (Math.max(0, downwash.alt) / Hge) ** 2);
      const mag = downwash.strength * ge * Math.exp(-((dist / R) ** 2)) * (dist > 2 ? 1 : dist / 2);
      const flutter = 1 + 0.16 * Math.sin(t * 28 + i * 1.9);
      const invD = 1 / Math.max(1, dist);
      fx += dx * invD * mag * flutter * p.flex;
      fy += dy * invD * mag * flutter * p.flex;
    }
    for (let bi = 0; bi < blasts.length; bi++) {
      const b = blasts[bi];
      const age = t - b.t;
      if (age < 0 || age > 1.2) continue;
      const dx = p.x - b.x, dy = p.y - b.y;
      const dist = Math.hypot(dx, dy);
      const waveR = age * (b.speed || 320);
      const ring = Math.exp(-(((dist - waveR) / 26) ** 2)) * Math.exp(-age * 2.8);
      if (ring > 0.01) {
        const invD = 1 / Math.max(4, dist);
        fx += dx * invD * ring * b.power * 18 * p.flex;
        fy += dy * invD * ring * b.power * 18 * p.flex;
      }
    }
    [p.bx, p.vbx] = dampedSpring(p.bx || 0, p.vbx || 0, fx, dt, p.freq || 1.65, p.zeta || 0.56);
    [p.by, p.vby] = dampedSpring(p.by || 0, p.vby || 0, fy, dt, p.freq || 1.65, p.zeta || 0.56);
  }
}
function auditKinematics(samples, dt) {
  let maxSpeed = 0, maxAccel = 0, maxTurnRateDeg = 0, maxPitchRateDeg = 0, maxRollRateDeg = 0;
  let prevVx = 0, prevVy = 0;
  const r2d = 180 / Math.PI;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
    const spd = Math.hypot(vx, vy);
    if (spd > maxSpeed) maxSpeed = spd;
    if (i > 1) {
      const acc = Math.hypot(vx - prevVx, vy - prevVy) / dt;
      if (acc > maxAccel) maxAccel = acc;
    }
    const tr = Math.abs(wrapAngle(b.turn - a.turn)) / dt * r2d;
    const pr = Math.abs((b.pitch || 0) - (a.pitch || 0)) / dt * r2d;
    const rr = Math.abs((b.roll || 0) - (a.roll || 0)) / dt * r2d;
    if (tr > maxTurnRateDeg) maxTurnRateDeg = tr;
    if (pr > maxPitchRateDeg) maxPitchRateDeg = pr;
    if (rr > maxRollRateDeg) maxRollRateDeg = rr;
    prevVx = vx;
    prevVy = vy;
  }
  return { maxSpeed, maxAccel, maxTurnRateDeg, maxPitchRateDeg, maxRollRateDeg };
}

// src/fx.ts
function decodeVfxStrip(imgData, spec) {
  const { frames, fw, fh, anchor = [Math.floor(fw / 2), Math.floor(fh / 2)] } = spec;
  if (imgData.width !== frames * fw || imgData.height !== fh) {
    throw new Error(`VFX strip size mismatch: got ${imgData.width}x${imgData.height}, expected ${frames * fw}x${fh}`);
  }
  const data = imgData.data;
  const sw = imgData.width;
  const list = [];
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
function blitVfxFrame(stage, sheet, frameIdx, cx, cy, depth, { scale = 1, flipX = false, ignoreZ = false } = {}) {
  const { aw, ah, buf32, zBuf, idBuf, emiBuf } = stage;
  const fi = clamp(Math.floor(frameIdx), 0, sheet.frames - 1);
  const fr = sheet.list[fi];
  const { fw, fh, ax, ay } = sheet;
  const outW = Math.max(1, Math.round(fw * scale));
  const outH = Math.max(1, Math.round(fh * scale));
  const x0 = Math.round(cx - (flipX ? fw - 1 - ax : ax) * scale);
  const y0 = Math.round(cy - ay * scale);
  if (!(x0 + outW > 0 && y0 + outH > 0 && x0 < aw && y0 < ah)) return;
  const invS = 1 / scale;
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
      if (!ignoreZ) {
        zBuf[di] = depth;
        idBuf[di] = 0;
      }
      emiBuf[di] = 0;
      buf32[di] = fr.px32[si];
    }
  }
  if (stage.markDirty) stage.markDirty(x0, y0, x0 + outW - 1, y0 + outH - 1);
}
export {
  BAYER4,
  MAT_CHROME,
  MAT_GLASS,
  MAT_MATTE,
  MAT_SATIN,
  applyOutlines,
  auditGait,
  auditKinematics,
  bakeSpanSprite,
  blitCachedSprite,
  blitVfxFrame,
  clamp,
  composeHierarchy,
  createGaitController,
  createMonotoneSpline,
  createStage,
  createTurntableCache,
  dampedSpring,
  decodeAtlasPart,
  decodeStripVolume,
  decodeVfxStrip,
  defaultShadeVoxel,
  drawProjectedShadow,
  drawVolumeInverse,
  makeLight,
  mix,
  mul3,
  mulVec3,
  packRgba,
  rotAxis,
  rotXYZ,
  rotZXY,
  smootherstep,
  smoothstep,
  solveLimbIK2,
  solveLimbIK3,
  stepFlexibleProps,
  stepRotorcraftCoupled,
  wrapAngle,
  wrapAngleDiff
};
