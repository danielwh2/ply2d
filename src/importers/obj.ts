import { clamp, MAT_CHROME, MAT_GLASS, MAT_MATTE, MAT_SATIN } from "../math.js";
import type { Color3, MaterialId, MeshData, MeshTriangle, Vec2, Vec3, Volume } from "../types.js";
import { voxelizeMesh, type VoxelizeOptions } from "./voxelize.js";

export interface MtlMaterial {
  color: Color3;
  material: MaterialId;
  emissive: boolean;
}

/** Everything after the keyword, so names may hold spaces and `#25`, but not a ` # comment`. */
const nameOf = (line: string, key: string): string => line.slice(key.length).replace(/\s#(\s.*)?$/, "").trim();

export function parseMtl(text: string): Record<string, MtlMaterial> {
  const out: Record<string, MtlMaterial> = {};
  let cur: MtlMaterial | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const key = parts[0];
    if (key === "newmtl" && parts[1]) {
      cur = { color: [196, 196, 196], material: MAT_MATTE, emissive: false };
      out[nameOf(line, key)] = cur;
    } else if (cur && key === "Kd" && parts.length >= 4) {
      if (cur.emissive) continue; // Ke came first and sets the colour
      cur.color = [
        clamp(Math.round(Number(parts[1]) * 255), 0, 255),
        clamp(Math.round(Number(parts[2]) * 255), 0, 255),
        clamp(Math.round(Number(parts[3]) * 255), 0, 255),
      ];
    } else if (cur && key === "Ke" && parts.length >= 4) {
      const er = Number(parts[1]), eg = Number(parts[2]), eb = Number(parts[3]);
      if (er + eg + eb > 0.15) {
        cur.emissive = true;
        cur.color = [
          clamp(Math.round(er * 255), 0, 255),
          clamp(Math.round(eg * 255), 0, 255),
          clamp(Math.round(eb * 255), 0, 255),
        ];
      }
    } else if (cur && (key === "d" || key === "Tr") && parts.length >= 2) {
      const alpha = key === "d" ? Number(parts[1]) : 1 - Number(parts[1]);
      if (alpha < 0.85) cur.material = MAT_GLASS;
    } else if (cur && key === "Pm" && parts.length >= 2 && Number(parts[1]) >= 0.5) {
      cur.material = MAT_CHROME;
    } else if (cur && key === "Ns" && parts.length >= 2 && cur.material === MAT_MATTE) {
      const ns = Number(parts[1]);
      if (ns >= 400) cur.material = MAT_CHROME;
      else if (ns >= 80) cur.material = MAT_SATIN;
    }
  }
  return out;
}

export interface ParseObjOptions {
  name?: string;
  mtl?: string | Record<string, MtlMaterial>;
  defaultColor?: Color3;
}

/**
 * Parse a Wavefront `.obj` ASCII mesh (with optional `.mtl` materials, vertex colors,
 * UVs, negative indices, and fan triangulation for n-gons) into `MeshData`.
 */
export function parseObj(text: string, opts: ParseObjOptions = {}): MeshData {
  const mats = typeof opts.mtl === "string" ? parseMtl(opts.mtl) : (opts.mtl ?? {});
  const defaultMat: MtlMaterial = { color: opts.defaultColor ?? [196, 196, 196], material: MAT_MATTE, emissive: false };
  let activeMat = defaultMat;
  const verts: Vec3[] = [];
  const vCols: Array<Color3 | undefined> = [];
  let maxCol = 0;
  const uvs: Vec2[] = [];
  const triangles: MeshTriangle[] = [];
  let name = opts.name ?? "obj";

  const resolve = (idxStr: string, len: number): number => {
    const n = Number.parseInt(idxStr, 10);
    return n < 0 ? len + n : n - 1;
  };

  for (const raw of text.replace(/^([^#\n]*)\\\r?\n/gm, "$1 ").split(/\r?\n/)) {
    const line = (/^\s*(v|vt|f)\s/.test(raw) ? raw.replace(/#.*$/, "") : raw).trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const key = parts[0];
    if (key === "o" && parts[1] && !opts.name) {
      name = parts[1];
    } else if (key === "v" && parts.length >= 4) {
      verts.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
      if (parts.length >= 7) {
        const r = Number(parts[4]), g = Number(parts[5]), b = Number(parts[6]);
        for (const c of [r, g, b]) if (c > maxCol) maxCol = c;
        vCols.push([r, g, b]);
      } else {
        vCols.push(undefined);
      }
    } else if (key === "vt" && parts.length >= 3) {
      uvs.push([Number(parts[1]), 1 - Number(parts[2])]);
    } else if (key === "usemtl" && parts[1]) {
      activeMat = mats[nameOf(line, key)] ?? mats[parts[1]] ?? defaultMat;
    } else if (key === "f" && parts.length >= 4) {
      const face: Array<{ vi: number; ti: number }> = [];
      for (let i = 1; i < parts.length; i++) {
        const segs = parts[i].split("/");
        const vi = resolve(segs[0], verts.length);
        const ti = segs[1] ? resolve(segs[1], uvs.length) : -1;
        if (vi >= 0 && vi < verts.length) face.push({ vi, ti });
      }
      for (let i = 1; i + 1 < face.length; i++) {
        const f0 = face[0], f1 = face[i], f2 = face[i + 1];
        const tri: MeshTriangle = {
          a: verts[f0.vi], b: verts[f1.vi], c: verts[f2.vi],
          color: activeMat.color,
          material: activeMat.material,
          emissive: activeMat.emissive,
        };
        if (vCols[f0.vi] && vCols[f1.vi] && vCols[f2.vi]) {
          tri.ca = vCols[f0.vi]; tri.cb = vCols[f1.vi]; tri.cc = vCols[f2.vi];
          // Vertex colours multiply the material, so an absent one must not tint them grey.
          if (activeMat === defaultMat && !opts.defaultColor) tri.color = [255, 255, 255];
        }
        if (f0.ti >= 0 && f1.ti >= 0 && f2.ti >= 0) {
          tri.uva = uvs[f0.ti]; tri.uvb = uvs[f1.ti]; tri.uvc = uvs[f2.ti];
        }
        triangles.push(tri);
      }
    }
  }
  // Files use either 0..1 or 0..255, so the whole file decides, not one dark vertex.
  // Below 2 leaves room for 0..1 colours that run slightly over.
  const mul = maxCol < 2 ? 255 : 1;
  for (const c of vCols) {
    if (c) for (let k = 0; k < 3; k++) c[k] = clamp(Math.round(c[k] * mul), 0, 255);
  }
  return { name, triangles };
}

export function parseObjToVolume(text: string, opts: ParseObjOptions & VoxelizeOptions = {}): Volume {
  const mesh = parseObj(text, opts);
  return voxelizeMesh(mesh, { axisUp: "y", ...opts });
}
