import { clamp } from "../math.js";
import type { Color3, MaterialId, MeshData, RgbaImage, Vec3, Volume } from "../types.js";
import { createVolume } from "../volume.js";
import { quantizeRgb } from "./palette.js";

export interface VoxelizeOptions {
  /** Target voxel count along the longest axis (default 32, max 256). */
  resolution?: number;
  /** Which axis is "up" in the source mesh (default `"y"` for glTF/OBJ; `"z"` for Blender/CAD). */
  axisUp?: "y" | "z";
  /** Solid-fill closed interior cavities via exterior flood fill (default false). */
  fill?: boolean;
  /** Optional median-cut palette cap (0 keeps exact sampled colors, default 32). */
  colors?: number;
  /** Compute smooth 3D normals automatically (default true). */
  normals?: boolean;
  name?: string;
}

function closestPointOnTriangle(
  p: Vec3,
  a: Vec3,
  b: Vec3,
  c: Vec3,
): { point: Vec3; u: number; v: number; w: number; d2: number } {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return { point: a, u: 1, v: 0, w: 0, d2: apx * apx + apy * apy + apz * apz };
  }
  const bpx = p[0] - b[0], bpy = p[1] - b[1], bpz = p[2] - b[2];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return { point: b, u: 0, v: 1, w: 0, d2: bpx * bpx + bpy * bpy + bpz * bpz };
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const px = a[0] + v * abx, py = a[1] + v * aby, pz = a[2] + v * abz;
    const dx = p[0] - px, dy = p[1] - py, dz = p[2] - pz;
    return { point: [px, py, pz], u: 1 - v, v, w: 0, d2: dx * dx + dy * dy + dz * dz };
  }
  const cpx = p[0] - c[0], cpy = p[1] - c[1], cpz = p[2] - c[2];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return { point: c, u: 0, v: 0, w: 1, d2: cpx * cpx + cpy * cpy + cpz * cpz };
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const px = a[0] + w * acx, py = a[1] + w * acy, pz = a[2] + w * acz;
    const dx = p[0] - px, dy = p[1] - py, dz = p[2] - pz;
    return { point: [px, py, pz], u: 1 - w, v: 0, w, d2: dx * dx + dy * dy + dz * dz };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const px = b[0] + w * (c[0] - b[0]), py = b[1] + w * (c[1] - b[1]), pz = b[2] + w * (c[2] - b[2]);
    const dx = p[0] - px, dy = p[1] - py, dz = p[2] - pz;
    return { point: [px, py, pz], u: 0, v: 1 - w, w, d2: dx * dx + dy * dy + dz * dz };
  }
  const denom = 1 / (va + vb + vc || 1e-12);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  const px = a[0] + abx * v + acx * w;
  const py = a[1] + aby * v + acy * w;
  const pz = a[2] + abz * v + acz * w;
  const dx = p[0] - px, dy = p[1] - py, dz = p[2] - pz;
  return { point: [px, py, pz], u, v, w, d2: dx * dx + dy * dy + dz * dz };
}

/** Repeats 0..1, where a whole number is the end of its tile: at u = 1 a texture shows its last column, not its first. */
function wrap(t: number): number {
  return t > -1e-6 ? Math.max(0, t - Math.max(0, Math.ceil(t - 1e-6) - 1)) : t - Math.floor(t);
}

function sampleTexture(tex: RgbaImage, u: number, v: number): [number, number, number, number] {
  const wu = wrap(u);
  const wv = wrap(v);
  const x = Math.min(tex.width - 1, Math.floor(wu * tex.width));
  const y = Math.min(tex.height - 1, Math.floor(wv * tex.height));
  const i = (y * tex.width + x) * 4;
  return [tex.data[i], tex.data[i + 1], tex.data[i + 2], tex.data[i + 3]];
}

/**
 * Voxelize a triangle `MeshData` (from `.glb` or `.obj`) into a watertight `Volume` with
 * barycentric vertex-color / UV texture sampling, optional interior fill, and median-cut
 * palette quantization.
 */
export function voxelizeMesh(mesh: MeshData, opts: VoxelizeOptions = {}): Volume {
  const resolution = Math.round(opts.resolution ?? 32);
  if (!Number.isInteger(resolution) || resolution < 1 || resolution > 256) {
    throw new RangeError(`voxelizeMesh resolution must be between 1 and 256, got ${resolution}`);
  }
  if (mesh.triangles.length === 0) {
    throw new Error(`Mesh '${mesh.name}' contains no triangles`);
  }
  const axisUp = opts.axisUp ?? "y";
  // Volumes run +y towards the camera, so a mesh's front (+Z when Y is up, -Y when Z is up) becomes +y.
  // Copying the axes in any other way shows lettering back to front.
  const toZUp = (p: Vec3): Vec3 => (axisUp === "y" ? [p[0], p[2], p[1]] : [p[0], -p[1], p[2]]);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const tris = mesh.triangles.map((t) => {
    const a = toZUp(t.a), b = toZUp(t.b), c = toZUp(t.c);
    for (const p of [a, b, c]) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
    return { t, a, b, c };
  });

  const extX = maxX - minX, extY = maxY - minY, extZ = maxZ - minZ;
  const maxExt = Math.max(extX, extY, extZ, 1e-6);
  const scale = (resolution - 1e-3) / maxExt;
  const w = Math.max(1, Math.min(resolution, Math.ceil(extX * scale)));
  const l = Math.max(1, Math.min(resolution, Math.ceil(extY * scale)));
  const h = Math.max(1, Math.min(resolution, Math.ceil(extZ * scale)));
  const strideZ = l * w;
  const total = w * l * h;
  const padX = (w - extX * scale) * 0.5;
  const padY = (l - extY * scale) * 0.5;
  const padZ = (h - extZ * scale) * 0.5;

  const bestD2 = new Float32Array(total).fill(Infinity);
  const occ = new Uint8Array(total);
  const rgb = new Uint8Array(total * 3);
  const mat = new Uint8Array(total);
  const emi = new Uint8Array(total);
  const hitR = 0.62;
  const hitR2 = hitR * hitR;

  const mapPt = (p: Vec3): Vec3 => [
    (p[0] - minX) * scale + padX,
    (p[1] - minY) * scale + padY,
    (p[2] - minZ) * scale + padZ,
  ];

  for (let ti = 0; ti < tris.length; ti++) {
    const { t, a: ra, b: rb, c: rc } = tris[ti];
    const a = mapPt(ra), b = mapPt(rb), c = mapPt(rc);
    // A triangle without area, such as the joins inside a strip, shows nothing and has no closest point to divide by.
    const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], f = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    if (Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) - hitR));
    const x1 = Math.min(w - 1, Math.floor(Math.max(a[0], b[0], c[0]) + hitR));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) - hitR));
    const y1 = Math.min(l - 1, Math.floor(Math.max(a[1], b[1], c[1]) + hitR));
    const z0 = Math.max(0, Math.floor(Math.min(a[2], b[2], c[2]) - hitR));
    const z1 = Math.min(h - 1, Math.floor(Math.max(a[2], b[2], c[2]) + hitR));

    for (let vz = z0; vz <= z1; vz++) {
      const zB = vz * strideZ;
      for (let vy = y0; vy <= y1; vy++) {
        const rB = zB + vy * w;
        for (let vx = x0; vx <= x1; vx++) {
          const i = rB + vx;
          const res = closestPointOnTriangle([vx + 0.5, vy + 0.5, vz + 0.5], a, b, c);
          if (res.d2 > hitR2 || res.d2 >= bestD2[i]) continue;
          let r = t.color[0], g = t.color[1], bCol = t.color[2];
          if (t.ca && t.cb && t.cc) {
            r = Math.round((r / 255) * (res.u * t.ca[0] + res.v * t.cb[0] + res.w * t.cc[0]));
            g = Math.round((g / 255) * (res.u * t.ca[1] + res.v * t.cb[1] + res.w * t.cc[1]));
            bCol = Math.round((bCol / 255) * (res.u * t.ca[2] + res.v * t.cb[2] + res.w * t.cc[2]));
          }
          let textureAlpha = 1;
          if (t.texture && t.uva && t.uvb && t.uvc) {
            // A hair towards the middle, so a point on the edge between two tiles reads the triangle's own one.
            const at = (k: 0 | 1) => {
              const [p, q, s] = [t.uva![k], t.uvb![k], t.uvc![k]];
              return (res.u * p + res.v * q + res.w * s) * 0.9999 + ((p + q + s) / 3) * 0.0001;
            };
            const tu = at(0), tv = at(1);
            const [tr, tg, tb, ta] = sampleTexture(t.texture, tu, tv);
            textureAlpha = ta / 255;
            r = Math.round((r * tr) / 255);
            g = Math.round((g * tg) / 255);
            bCol = Math.round((bCol * tb) / 255);
          }
          if (t.alphaMask) {
            const { cutoff, a, b, c } = t.alphaMask;
            // Interpolate from a so constant alpha stays exact at the cutoff.
            const alpha = a + res.v * (b - a) + res.w * (c - a);
            // Rounding must not drop coverage that equals the cutoff.
            if (alpha * textureAlpha < cutoff - 1e-6) continue;
          } else if (textureAlpha < 0.5) continue;
          bestD2[i] = res.d2;
          occ[i] = 1;
          const ri = i * 3;
          rgb[ri] = clamp(r, 0, 255);
          rgb[ri + 1] = clamp(g, 0, 255);
          rgb[ri + 2] = clamp(bCol, 0, 255);
          mat[i] = t.material;
          emi[i] = t.emissive ? 1 : 0;
        }
      }
    }
  }

  if (opts.fill) {
    const pw = w + 2, pl = l + 2, ph = h + 2, pStride = pl * pw;
    const outside = new Uint8Array(pw * pl * ph);
    const queue = new Int32Array(pw * pl * ph);
    let head = 0, tail = 0;
    outside[0] = 1;
    queue[tail++] = 0;
    while (head < tail) {
      const idx = queue[head++];
      const pz = Math.floor(idx / pStride);
      const rem = idx - pz * pStride;
      const py = Math.floor(rem / pw);
      const px = rem - py * pw;
      const push = (nx: number, ny: number, nz: number) => {
        if (nx < 0 || nx >= pw || ny < 0 || ny >= pl || nz < 0 || nz >= ph) return;
        const ni = nz * pStride + ny * pw + nx;
        if (outside[ni]) return;
        if (nx >= 1 && nx <= w && ny >= 1 && ny <= l && nz >= 1 && nz <= h) {
          if (occ[(nz - 1) * strideZ + (ny - 1) * w + (nx - 1)]) return;
        }
        outside[ni] = 1;
        queue[tail++] = ni;
      };
      push(px - 1, py, pz); push(px + 1, py, pz);
      push(px, py - 1, pz); push(px, py + 1, pz);
      push(px, py, pz - 1); push(px, py, pz + 1);
    }
    const seedCol: Color3 = [128, 128, 128];
    for (let i = 0; i < total; i++) if (occ[i]) { seedCol[0] = rgb[i * 3]; seedCol[1] = rgb[i * 3 + 1]; seedCol[2] = rgb[i * 3 + 2]; break; }
    for (let vz = 0; vz < h; vz++) {
      for (let vy = 0; vy < l; vy++) {
        for (let vx = 0; vx < w; vx++) {
          const i = vz * strideZ + vy * w + vx;
          if (occ[i] || outside[(vz + 1) * pStride + (vy + 1) * pw + (vx + 1)]) continue;
          occ[i] = 1;
          rgb[i * 3] = seedCol[0]; rgb[i * 3 + 1] = seedCol[1]; rgb[i * 3 + 2] = seedCol[2];
        }
      }
    }
  }

  const maxColors = opts.colors ?? 32;
  const indices: number[] = [];
  const rawCols: Color3[] = [];
  for (let i = 0; i < total; i++) {
    if (!occ[i]) continue;
    indices.push(i);
    rawCols.push([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]]);
  }
  const finalCols = maxColors > 0 ? quantizeRgb(rawCols, maxColors) : rawCols;

  const vb = createVolume(w, l, h, { name: opts.name ?? mesh.name ?? "mesh" });
  for (let k = 0; k < indices.length; k++) {
    const i = indices[k];
    const vz = Math.floor(i / strideZ);
    const rem = i - vz * strideZ;
    const vy = Math.floor(rem / w);
    const vx = rem - vy * w;
    vb.set(vx, vy, vz, finalCols[k], (mat[i] & 3) as MaterialId, emi[i] !== 0);
  }
  return vb.build({ normals: opts.normals ?? true });
}
