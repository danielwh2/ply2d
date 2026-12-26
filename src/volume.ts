import { clamp, MAT_MATTE } from "./math.js";
import type {
  AtlasImages,
  Color3,
  DecodeStripOptions,
  EncodedStrip,
  MaterialId,
  RgbaImage,
  RigAtlasMeta,
  SurfaceVoxels,
  Vec3,
  Volume,
  VolumeMeta,
} from "./types.js";

/**
 * Decode RGBA pixel buffer(s) of a horizontal slice strip into a compact typed 3D voxel volume.
 * Occupied voxels live in a palette-indexed table with Int8 normals; legacy `.occ`/`.rgb`/`.norm`/
 * `.mat`/`.emi`/`.surf` views are materialized lazily on demand.
 */
export function decodeStripVolume(
  slices: RgbaImage,
  meta: VolumeMeta,
  { normals = null, materials = null, emissive = null, yOffset = 0, isAtlas = false }: DecodeStripOptions = {},
): Volume {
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
  const maps: Array<[RgbaImage | null | undefined, string]> = [
    [slices, "slices"],
    [normals, "normals"],
    [materials, "materials"],
    [emissive, "emissive"],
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
  for (let y = 0; y < l; y++) { const o = y * 4; boundsXZ[o] = w; boundsXZ[o + 1] = -1; boundsXZ[o + 2] = h; boundsXZ[o + 3] = -1; }
  for (let x = 0; x < w; x++) { const o = x * 4; boundsYZ[o] = l; boundsYZ[o + 1] = -1; boundsYZ[o + 2] = h; boundsYZ[o + 3] = -1; }

  let voxId: Uint16Array | Int32Array = new Uint16Array(n);
  let cap = Math.min(n + 1, Math.max(256, (n >> 2) + 16));
  let vPalBuf = new Uint32Array(cap);
  let vNormBuf: Int8Array | null = nD ? new Int8Array(cap * 3) : null;
  let vMetaBuf: Uint8Array | null = (mD || eD) ? new Uint8Array(cap) : null;
  const grow = () => {
    const nCap = Math.min(n + 1, cap * 2);
    const np = new Uint32Array(nCap); np.set(vPalBuf); vPalBuf = np;
    if (vNormBuf) { const nn = new Int8Array(nCap * 3); nn.set(vNormBuf); vNormBuf = nn; }
    if (vMetaBuf) { const nm = new Uint8Array(nCap); nm.set(vMetaBuf); vMetaBuf = nm; }
    cap = nCap;
  };
  const palMap = new Map<number, number>();
  const palList: number[] = [];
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
          const wide = new Int32Array(n); wide.set(voxId); voxId = wide;
        }
        if (nextId >= cap) grow();
        const sid = nextId++;
        voxId[rVol + x] = sid;
        const r8 = sD[pi], g8 = sD[pi + 1], b8 = sD[pi + 2];
        const key = (r8 << 16) | (g8 << 8) | b8;
        let pid: number;
        if (key === lastKey) {
          pid = lastPid;
        } else {
          const found = palMap.get(key);
          if (found === undefined) {
            pid = palList.length / 3;
            palMap.set(key, pid);
            palList.push(r8, g8, b8);
          } else {
            pid = found;
          }
          lastKey = key; lastPid = pid;
        }
        vPalBuf[sid] = pid;
        if (vNormBuf && nD) {
          const ni = sid * 3;
          vNormBuf[ni] = Math.round(nD[pi] * nScale - 127);
          vNormBuf[ni + 1] = Math.round(nD[pi + 1] * nScale - 127);
          vNormBuf[ni + 2] = Math.round(nD[pi + 2] * nScale - 127);
        }
        if (vMetaBuf) {
          const mv = mD ? (mD[pi] < 43 ? 0 : mD[pi] < 128 ? 1 : mD[pi] < 213 ? 2 : 3) : 0;
          const ev = (eD && eD[pi + 3] > 127) ? 1 : 0;
          if (mv > 0) hasSpec = true;
          if (ev) hasEmi = true;
          vMetaBuf[sid] = mv | (ev << 2);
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
      boundsXZ[xzO] = rx0; boundsXZ[xzO + 1] = rx1; boundsXZ[xzO + 2] = rz0; boundsXZ[xzO + 3] = rz1;
    }
    const zO = z * 4;
    sliceBounds[zO] = x0; sliceBounds[zO + 1] = x1; sliceBounds[zO + 2] = y0; sliceBounds[zO + 3] = y1;
    sliceNonEmpty[z] = x1 >= x0 ? 1 : 0;
  }
  for (let y = 0; y < l; y++) nonEmptyXZ[y] = boundsXZ[y * 4 + 1] >= boundsXZ[y * 4] ? 1 : 0;
  for (let x = 0; x < w; x++) nonEmptyYZ[x] = boundsYZ[x * 4 + 1] >= boundsYZ[x * 4] ? 1 : 0;

  const occCount = nextId - 1;
  const palCount = palList.length / 3;
  const palRgb = new Uint8Array(palList);
  const vPal = palCount <= 255 ? new Uint8Array(nextId) : (palCount <= 65535 ? new Uint16Array(nextId) : new Uint32Array(nextId));
  for (let i = 1; i < nextId; i++) vPal[i] = vPalBuf[i];
  const vNorm = vNormBuf ? vNormBuf.slice(0, nextId * 3) : null;
  const vMeta = vMetaBuf ? vMetaBuf.slice(0, nextId) : null;

  return attachLazyVolumeViews({
    name: meta.name || "part",
    w, l, h, strideZ, occCount, palCount, palRgb,
    offset: meta.offset ? [meta.offset[0], meta.offset[1], meta.offset[2]] : [0, 0, 0],
    pivot: meta.pivot ? [meta.pivot[0], meta.pivot[1], meta.pivot[2]] : [(w - 1) * 0.5, (l - 1) * 0.5, 0],
    voxId, vPal, vNorm, vMeta, hasSpec, hasEmi,
    sliceBounds, sliceNonEmpty, boundsXZ, nonEmptyXZ, boundsYZ, nonEmptyYZ,
    _celLut: null, _celAmb: NaN, _celEmi: NaN,
    _lazyOcc: null, _lazyRgb: null, _lazyNorm: null, _lazyMat: null, _lazyEmi: null, _lazySurf: null,
  });
}

type RawVolume = Omit<Volume, "surf" | "occ" | "rgb" | "norm" | "mat" | "emi">;

// Kept out of decodeStripVolume so V8's shared closure context cannot retain decode scratch buffers.
export function attachLazyVolumeViews(raw: RawVolume): Volume {
  const vol = raw as Volume;
  const { w, l, h, strideZ, voxId, vPal, vMeta, palRgb, sliceBounds, sliceNonEmpty } = vol;
  const n = w * l * h;
  Object.defineProperties(vol, {
    surf: {
      enumerable: true,
      configurable: true,
      get(): SurfaceVoxels {
        if (!vol._lazySurf) {
          const sxL: number[] = [], syL: number[] = [], szL: number[] = [], viL: number[] = [];
          for (let z = 0; z < h; z++) {
            if (!sliceNonEmpty[z]) continue;
            const zB = z * strideZ, zO = z * 4;
            const x0 = sliceBounds[zO], x1 = sliceBounds[zO + 1], y0 = sliceBounds[zO + 2], y1 = sliceBounds[zO + 3];
            for (let y = y0; y <= y1; y++) {
              const rVol = zB + y * w;
              for (let x = x0; x <= x1; x++) {
                const vi = rVol + x;
                if (!voxId[vi]) continue;
                if (
                  x === 0 || x === w - 1 || y === 0 || y === l - 1 || z === 0 || z === h - 1 ||
                  !voxId[vi - 1] || !voxId[vi + 1] || !voxId[vi - w] || !voxId[vi + w] ||
                  !voxId[vi - strideZ] || !voxId[vi + strideZ]
                ) {
                  sxL.push(x); syL.push(y); szL.push(z); viL.push(vi);
                }
              }
            }
          }
          vol._lazySurf = { count: sxL.length, x: new Float32Array(sxL), y: new Float32Array(syL), z: new Float32Array(szL), vi: new Int32Array(viL) };
        }
        return vol._lazySurf;
      },
    },
    occ: {
      enumerable: true,
      configurable: true,
      get(): Uint8Array {
        if (!vol._lazyOcc) {
          const out = new Uint8Array(n);
          for (let i = 0; i < n; i++) if (voxId[i]) out[i] = 1;
          vol._lazyOcc = out;
        }
        return vol._lazyOcc;
      },
    },
    rgb: {
      enumerable: true,
      configurable: true,
      get(): Uint8Array {
        if (!vol._lazyRgb) {
          const out = new Uint8Array(n * 3);
          for (let i = 0; i < n; i++) {
            const sid = voxId[i];
            if (!sid) continue;
            const po = vPal[sid] * 3, ri = i * 3;
            out[ri] = palRgb[po]; out[ri + 1] = palRgb[po + 1]; out[ri + 2] = palRgb[po + 2];
          }
          vol._lazyRgb = out;
        }
        return vol._lazyRgb;
      },
    },
    norm: {
      enumerable: true,
      configurable: true,
      get(): Float32Array {
        if (!vol._lazyNorm) {
          const out = new Float32Array(n * 3);
          const vNorm = vol.vNorm;
          for (let i = 0; i < n; i++) {
            const sid = voxId[i];
            if (!sid) continue;
            const ri = i * 3;
            if (vNorm) {
              const ni = sid * 3;
              out[ri] = vNorm[ni] / 127; out[ri + 1] = vNorm[ni + 1] / 127; out[ri + 2] = vNorm[ni + 2] / 127;
            } else {
              out[ri + 2] = 1;
            }
          }
          vol._lazyNorm = out;
        }
        return vol._lazyNorm;
      },
    },
    mat: {
      enumerable: true,
      configurable: true,
      get(): Uint8Array {
        if (!vol._lazyMat) {
          const out = new Uint8Array(n);
          if (vMeta) for (let i = 0; i < n; i++) { const sid = voxId[i]; if (sid) out[i] = vMeta[sid] & 3; }
          vol._lazyMat = out;
        }
        return vol._lazyMat;
      },
    },
    emi: {
      enumerable: true,
      configurable: true,
      get(): Uint8Array {
        if (!vol._lazyEmi) {
          const out = new Uint8Array(n);
          if (vMeta) for (let i = 0; i < n; i++) { const sid = voxId[i]; if (sid) out[i] = (vMeta[sid] >> 2) & 1; }
          vol._lazyEmi = out;
        }
        return vol._lazyEmi;
      },
    },
  });
  return vol;
}

export function decodeAtlasPart(atlasImages: AtlasImages, rigMeta: RigAtlasMeta, partMeta: VolumeMeta & { name: string }): Volume {
  const row = rigMeta.atlas?.parts?.[partMeta.name];
  if (!row) throw new Error(`Part '${partMeta.name}' not found in rig.atlas.parts`);
  return decodeStripVolume(atlasImages.slices, partMeta, {
    normals: atlasImages.normals || null,
    materials: atlasImages.materials || null,
    emissive: atlasImages.emissive || null,
    yOffset: row.y,
    isAtlas: true,
  });
}

/**
 * Estimate crisp outward 3D unit normals per occupied voxel by blending 6-neighbor gradients
 * with a 3x3x3 Sobel kernel, storing quantized Int8 triples on `vol.vNorm`.
 */
export function computeNormals(vol: Volume): Volume {
  const { w, l, h, strideZ, voxId, occCount } = vol;
  const vNorm = new Int8Array((occCount + 1) * 3);
  const at = (x: number, y: number, z: number): number =>
    x >= 0 && x < w && y >= 0 && y < l && z >= 0 && z < h && voxId[z * strideZ + y * w + x] !== 0 ? 1 : 0;

  for (let z = 0; z < h; z++) {
    const zB = z * strideZ;
    for (let y = 0; y < l; y++) {
      const rB = zB + y * w;
      for (let x = 0; x < w; x++) {
        const sid = voxId[rB + x];
        if (!sid) continue;
        const gnx = at(x - 1, y, z) - at(x + 1, y, z);
        const gny = at(x, y - 1, z) - at(x, y + 1, z);
        const gnz = at(x, y, z - 1) - at(x, y, z + 1);
        let snx = 0, sny = 0, snz = 0;
        for (let dz = -1; dz <= 1; dz++) {
          const wz = dz === 0 ? 2 : 1;
          for (let dy = -1; dy <= 1; dy++) {
            const wy = dy === 0 ? 2 : 1;
            const wzy = wz * wy;
            snx += wzy * (at(x - 1, y + dy, z + dz) - at(x + 1, y + dy, z + dz));
            sny += wzy * (at(x + dy, y - 1, z + dz) - at(x + dy, y + 1, z + dz));
            snz += wzy * (at(x + dy, y + dz, z - 1) - at(x + dy, y + dz, z + 1));
          }
        }
        let nx = snx * 0.125 + gnx * 0.75;
        let ny = sny * 0.125 + gny * 0.75;
        let nz = snz * 0.125 + gnz * 0.75;
        const mag = Math.hypot(nx, ny, nz);
        if (mag < 1e-4) {
          const openZ = !at(x, y, z - 1) && !at(x, y, z + 1);
          const openX = !at(x - 1, y, z) && !at(x + 1, y, z);
          const openY = !at(x, y - 1, z) && !at(x, y + 1, z);
          if (openZ) { nx = 0; ny = 0; nz = 1; }
          else if (openX) { nx = 0.7071; ny = 0; nz = 0.7071; }
          else if (openY) { nx = 0; ny = 0.7071; nz = 0.7071; }
          else { nx = 0; ny = 0; nz = 1; }
        } else {
          const inv = 1 / mag;
          nx *= inv; ny *= inv; nz *= inv;
        }
        const ni = sid * 3;
        vNorm[ni] = clamp(Math.round(nx * 127), -127, 127);
        vNorm[ni + 1] = clamp(Math.round(ny * 127), -127, 127);
        vNorm[ni + 2] = clamp(Math.round(nz * 127), -127, 127);
      }
    }
  }
  vol.vNorm = vNorm;
  vol._lazyNorm = null;
  return vol;
}

export function bevelOccupancy(occ: Uint8Array, w: number, l: number, h: number, passes = 1): Uint8Array {
  const strideZ = l * w;
  let cur = occ.slice();
  const next = new Uint8Array(occ.length);
  for (let p = 0; p < Math.max(0, Math.floor(passes)); p++) {
    next.set(cur);
    for (let z = 0; z < h; z++) {
      const zB = z * strideZ;
      for (let y = 0; y < l; y++) {
        const rB = zB + y * w;
        for (let x = 0; x < w; x++) {
          const i = rB + x;
          if (!cur[i]) continue;
          const xm = x > 0 ? cur[i - 1] : 0;
          const xp = x + 1 < w ? cur[i + 1] : 0;
          const ym = y > 0 ? cur[i - w] : 0;
          const yp = y + 1 < l ? cur[i + w] : 0;
          const zm = z > 0 ? cur[i - strideZ] : 0;
          const zp = z + 1 < h ? cur[i + strideZ] : 0;
          const missX = !xm || !xp;
          const missY = !ym || !yp;
          const missZ = !zm || !zp;
          if (missX && missY && missZ && xm + xp + ym + yp + zm + zp >= 3) {
            next[i] = 0;
          }
        }
      }
    }
    cur = next.slice();
  }
  return cur;
}

export interface VoxelSample {
  color: Color3;
  material: MaterialId;
  emissive: boolean;
}

export interface VolumeBuilder {
  readonly w: number;
  readonly l: number;
  readonly h: number;
  set(x: number, y: number, z: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
  clear(x: number, y: number, z: number): this;
  get(x: number, y: number, z: number): VoxelSample | null;
  fillBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
  fillSphere(cx: number, cy: number, cz: number, r: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
  fillCylinder(cx: number, cy: number, z0: number, z1: number, r: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
  mirrorX(): this;
  bevel(passes?: number): this;
  recolor(fn: (x: number, y: number, z: number, sample: VoxelSample) => Partial<VoxelSample> | void): this;
  build(opts?: { normals?: boolean; name?: string; pivot?: Vec3; offset?: Vec3 }): Volume;
}

export function createVolume(
  w: number,
  l: number,
  h: number,
  meta: Omit<VolumeMeta, "w" | "l" | "h"> = {},
): VolumeBuilder {
  if (!Number.isInteger(w) || !Number.isInteger(l) || !Number.isInteger(h) || w < 0 || l < 0 || h < 0) {
    throw new RangeError(`Volume dimensions must be non-negative integers, got ${w}x${l}x${h}`);
  }
  const strideZ = l * w;
  const n = w * l * h;
  let occ = new Uint8Array(n);
  const rgb = new Uint8Array(n * 3);
  const mat = new Uint8Array(n);
  const emi = new Uint8Array(n);

  const builder: VolumeBuilder = {
    w, l, h,
    set(x, y, z, color, material = MAT_MATTE, emissive = false) {
      const xi = Math.round(x), yi = Math.round(y), zi = Math.round(z);
      if (xi < 0 || xi >= w || yi < 0 || yi >= l || zi < 0 || zi >= h) return this;
      const i = zi * strideZ + yi * w + xi;
      occ[i] = 1;
      const ri = i * 3;
      rgb[ri] = clamp(Math.round(color[0]), 0, 255);
      rgb[ri + 1] = clamp(Math.round(color[1]), 0, 255);
      rgb[ri + 2] = clamp(Math.round(color[2]), 0, 255);
      mat[i] = material & 3;
      emi[i] = emissive ? 1 : 0;
      return this;
    },
    clear(x, y, z) {
      const xi = Math.round(x), yi = Math.round(y), zi = Math.round(z);
      if (xi < 0 || xi >= w || yi < 0 || yi >= l || zi < 0 || zi >= h) return this;
      occ[zi * strideZ + yi * w + xi] = 0;
      return this;
    },
    get(x, y, z) {
      const xi = Math.round(x), yi = Math.round(y), zi = Math.round(z);
      if (xi < 0 || xi >= w || yi < 0 || yi >= l || zi < 0 || zi >= h) return null;
      const i = zi * strideZ + yi * w + xi;
      if (!occ[i]) return null;
      const ri = i * 3;
      return { color: [rgb[ri], rgb[ri + 1], rgb[ri + 2]], material: (mat[i] & 3) as MaterialId, emissive: emi[i] !== 0 };
    },
    fillBox(x0, y0, z0, x1, y1, z1, color, material = MAT_MATTE, emissive = false) {
      const ax = Math.max(0, Math.floor(Math.min(x0, x1)));
      const bx = Math.min(w - 1, Math.floor(Math.max(x0, x1)));
      const ay = Math.max(0, Math.floor(Math.min(y0, y1)));
      const by = Math.min(l - 1, Math.floor(Math.max(y0, y1)));
      const az = Math.max(0, Math.floor(Math.min(z0, z1)));
      const bz = Math.min(h - 1, Math.floor(Math.max(z0, z1)));
      const r8 = clamp(Math.round(color[0]), 0, 255);
      const g8 = clamp(Math.round(color[1]), 0, 255);
      const b8 = clamp(Math.round(color[2]), 0, 255);
      for (let z = az; z <= bz; z++) {
        for (let y = ay; y <= by; y++) {
          for (let x = ax; x <= bx; x++) {
            const i = z * strideZ + y * w + x;
            occ[i] = 1;
            const ri = i * 3;
            rgb[ri] = r8; rgb[ri + 1] = g8; rgb[ri + 2] = b8;
            mat[i] = material & 3;
            emi[i] = emissive ? 1 : 0;
          }
        }
      }
      return this;
    },
    fillSphere(cx, cy, cz, r, color, material = MAT_MATTE, emissive = false) {
      const r2 = r * r;
      const ax = Math.max(0, Math.floor(cx - r)), bx = Math.min(w - 1, Math.ceil(cx + r));
      const ay = Math.max(0, Math.floor(cy - r)), by = Math.min(l - 1, Math.ceil(cy + r));
      const az = Math.max(0, Math.floor(cz - r)), bz = Math.min(h - 1, Math.ceil(cz + r));
      for (let z = az; z <= bz; z++) {
        const dz = z - cz;
        for (let y = ay; y <= by; y++) {
          const dy = y - cy;
          for (let x = ax; x <= bx; x++) {
            const dx = x - cx;
            if (dx * dx + dy * dy + dz * dz <= r2) this.set(x, y, z, color, material, emissive);
          }
        }
      }
      return this;
    },
    fillCylinder(cx, cy, z0, z1, r, color, material = MAT_MATTE, emissive = false) {
      const r2 = r * r;
      const ax = Math.max(0, Math.floor(cx - r)), bx = Math.min(w - 1, Math.ceil(cx + r));
      const ay = Math.max(0, Math.floor(cy - r)), by = Math.min(l - 1, Math.ceil(cy + r));
      const az = Math.max(0, Math.floor(Math.min(z0, z1))), bz = Math.min(h - 1, Math.floor(Math.max(z0, z1)));
      for (let z = az; z <= bz; z++) {
        for (let y = ay; y <= by; y++) {
          const dy = y - cy;
          for (let x = ax; x <= bx; x++) {
            const dx = x - cx;
            if (dx * dx + dy * dy <= r2) this.set(x, y, z, color, material, emissive);
          }
        }
      }
      return this;
    },
    mirrorX() {
      const half = Math.ceil(w / 2);
      for (let z = 0; z < h; z++) {
        for (let y = 0; y < l; y++) {
          for (let x = 0; x < half; x++) {
            const mx = w - 1 - x;
            const i = z * strideZ + y * w + x;
            const j = z * strideZ + y * w + mx;
            if (occ[i]) {
              occ[j] = 1;
              rgb[j * 3] = rgb[i * 3]; rgb[j * 3 + 1] = rgb[i * 3 + 1]; rgb[j * 3 + 2] = rgb[i * 3 + 2];
              mat[j] = mat[i]; emi[j] = emi[i];
            } else if (occ[j]) {
              occ[i] = 1;
              rgb[i * 3] = rgb[j * 3]; rgb[i * 3 + 1] = rgb[j * 3 + 1]; rgb[i * 3 + 2] = rgb[j * 3 + 2];
              mat[i] = mat[j]; emi[i] = emi[j];
            }
          }
        }
      }
      return this;
    },
    bevel(passes = 1) {
      occ = new Uint8Array(bevelOccupancy(occ, w, l, h, passes));
      return this;
    },
    recolor(fn) {
      for (let z = 0; z < h; z++) {
        for (let y = 0; y < l; y++) {
          for (let x = 0; x < w; x++) {
            const i = z * strideZ + y * w + x;
            if (!occ[i]) continue;
            const ri = i * 3;
            const res = fn(x, y, z, {
              color: [rgb[ri], rgb[ri + 1], rgb[ri + 2]],
              material: (mat[i] & 3) as MaterialId,
              emissive: emi[i] !== 0,
            });
            if (!res) continue;
            if (res.color) {
              rgb[ri] = clamp(Math.round(res.color[0]), 0, 255);
              rgb[ri + 1] = clamp(Math.round(res.color[1]), 0, 255);
              rgb[ri + 2] = clamp(Math.round(res.color[2]), 0, 255);
            }
            if (res.material !== undefined) mat[i] = res.material & 3;
            if (res.emissive !== undefined) emi[i] = res.emissive ? 1 : 0;
          }
        }
      }
      return this;
    },
    build(opts = {}) {
      const sw = w * h;
      const sData = new Uint8ClampedArray(sw * l * 4);
      let anyMat = false, anyEmi = false;
      for (let i = 0; i < n; i++) {
        if (!occ[i]) continue;
        if (mat[i] > 0) anyMat = true;
        if (emi[i]) anyEmi = true;
      }
      const mData = anyMat ? new Uint8ClampedArray(sw * l * 4) : null;
      const eData = anyEmi ? new Uint8ClampedArray(sw * l * 4) : null;
      const matByte = [0, 85, 170, 255];
      for (let z = 0; z < h; z++) {
        const zB = z * strideZ, xOff = z * w;
        for (let y = 0; y < l; y++) {
          const rB = zB + y * w, iRow = y * sw + xOff;
          for (let x = 0; x < w; x++) {
            const i = rB + x;
            if (!occ[i]) continue;
            const pi = (iRow + x) * 4, ri = i * 3;
            sData[pi] = rgb[ri]; sData[pi + 1] = rgb[ri + 1]; sData[pi + 2] = rgb[ri + 2]; sData[pi + 3] = 255;
            if (mData) { const mb = matByte[mat[i] & 3]; mData[pi] = mb; mData[pi + 1] = mb; mData[pi + 2] = mb; mData[pi + 3] = 255; }
            if (eData && emi[i]) { eData[pi] = 255; eData[pi + 1] = 255; eData[pi + 2] = 255; eData[pi + 3] = 255; }
          }
        }
      }
      const vol = decodeStripVolume(
        { width: sw, height: l, data: sData },
        {
          name: opts.name ?? meta.name ?? "volume",
          w, l, h,
          pivot: opts.pivot ?? meta.pivot,
          offset: opts.offset ?? meta.offset,
        },
        {
          materials: mData ? { width: sw, height: l, data: mData } : null,
          emissive: eData ? { width: sw, height: l, data: eData } : null,
        },
      );
      if (opts.normals) computeNormals(vol);
      return vol;
    },
  };
  return builder;
}

export function encodeStrip(
  vol: Volume,
  { normals = true, materials = true, emissive = true }: { normals?: boolean; materials?: boolean; emissive?: boolean } = {},
): EncodedStrip {
  const { w, l, h, strideZ, voxId, vPal, palRgb, vNorm, vMeta } = vol;
  const sw = w * h;
  const sData = new Uint8ClampedArray(sw * l * 4);
  const wantNorm = normals && vNorm !== null;
  const wantMat = materials && vol.hasSpec && vMeta !== null;
  const wantEmi = emissive && vol.hasEmi && vMeta !== null;
  const nData = wantNorm ? new Uint8ClampedArray(sw * l * 4) : null;
  const mData = wantMat ? new Uint8ClampedArray(sw * l * 4) : null;
  const eData = wantEmi ? new Uint8ClampedArray(sw * l * 4) : null;
  const matByte = [0, 85, 170, 255];

  for (let z = 0; z < h; z++) {
    const zB = z * strideZ, xOff = z * w;
    for (let y = 0; y < l; y++) {
      const rB = zB + y * w, iRow = y * sw + xOff;
      for (let x = 0; x < w; x++) {
        const sid = voxId[rB + x];
        if (!sid) continue;
        const pi = (iRow + x) * 4;
        const po = vPal[sid] * 3;
        sData[pi] = palRgb[po]; sData[pi + 1] = palRgb[po + 1]; sData[pi + 2] = palRgb[po + 2]; sData[pi + 3] = 255;
        if (nData && vNorm) {
          const ni = sid * 3;
          nData[pi] = clamp(Math.round((vNorm[ni] / 127 + 1) * 127.5), 0, 255);
          nData[pi + 1] = clamp(Math.round((vNorm[ni + 1] / 127 + 1) * 127.5), 0, 255);
          nData[pi + 2] = clamp(Math.round((vNorm[ni + 2] / 127 + 1) * 127.5), 0, 255);
          nData[pi + 3] = 255;
        }
        if (mData && vMeta) {
          const mb = matByte[vMeta[sid] & 3];
          mData[pi] = mb; mData[pi + 1] = mb; mData[pi + 2] = mb; mData[pi + 3] = 255;
        }
        if (eData && vMeta && (vMeta[sid] & 4)) {
          eData[pi] = 255; eData[pi + 1] = 255; eData[pi + 2] = 255; eData[pi + 3] = 255;
        }
      }
    }
  }
  const out: EncodedStrip = {
    slices: { width: sw, height: l, data: sData },
    manifest: {
      format: "ply2d-stack/1",
      name: vol.name,
      size: [w, l, h],
      slices: h,
      pivot: [vol.pivot[0], vol.pivot[1], vol.pivot[2]],
      offset: [vol.offset[0], vol.offset[1], vol.offset[2]],
      voxels: vol.occCount,
      colors: vol.palCount,
    },
  };
  if (nData) out.normals = { width: sw, height: l, data: nData };
  if (mData) out.materials = { width: sw, height: l, data: mData };
  if (eData) out.emissive = { width: sw, height: l, data: eData };
  return out;
}
