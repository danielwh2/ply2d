import { MAT_CHROME, MAT_GLASS, MAT_MATTE, MAT_SATIN } from "../math.js";
import type { Color3, MaterialId, Vec3, Volume } from "../types.js";
import { createVolume } from "../volume.js";

// Official MagicaVoxel default 256-color palette (index 1..255; 0 is unused). Stored as 0xAABBGGRR.
const DEFAULT_VOX_PALETTE = new Uint32Array([
  0x00000000, 0xffffffff, 0xffccffff, 0xff99ffff, 0xff66ffff, 0xff33ffff, 0xff00ffff, 0xffffccff,
  0xffccccff, 0xff99ccff, 0xff66ccff, 0xff33ccff, 0xff00ccff, 0xffff99ff, 0xffcc99ff, 0xff9999ff,
  0xff6699ff, 0xff3399ff, 0xff0099ff, 0xffff66ff, 0xffcc66ff, 0xff9966ff, 0xff6666ff, 0xff3366ff,
  0xff0066ff, 0xffff33ff, 0xffcc33ff, 0xff9933ff, 0xff6633ff, 0xff3333ff, 0xff0033ff, 0xffff00ff,
  0xffcc00ff, 0xff9900ff, 0xff6600ff, 0xff3300ff, 0xff0000ff, 0xffffffcc, 0xffccffcc, 0xff99ffcc,
  0xff66ffcc, 0xff33ffcc, 0xff00ffcc, 0xffffcccc, 0xffcccccc, 0xff99cccc, 0xff66cccc, 0xff33cccc,
  0xff00cccc, 0xffff99cc, 0xffcc99cc, 0xff9999cc, 0xff6699cc, 0xff3399cc, 0xff0099cc, 0xffff66cc,
  0xffcc66cc, 0xff9966cc, 0xff6666cc, 0xff3366cc, 0xff0066cc, 0xffff33cc, 0xffcc33cc, 0xff9933cc,
  0xff6633cc, 0xff3333cc, 0xff0033cc, 0xffff00cc, 0xffcc00cc, 0xff9900cc, 0xff6600cc, 0xff3300cc,
  0xff0000cc, 0xffffff99, 0xffccff99, 0xff99ff99, 0xff66ff99, 0xff33ff99, 0xff00ff99, 0xffffcc99,
  0xffcccc99, 0xff99cc99, 0xff66cc99, 0xff33cc99, 0xff00cc99, 0xffff9999, 0xffcc9999, 0xff999999,
  0xff669999, 0xff339999, 0xff009999, 0xffff6699, 0xffcc6699, 0xff996699, 0xff666699, 0xff336699,
  0xff006699, 0xffff3399, 0xffcc3399, 0xff993399, 0xff663399, 0xff333399, 0xff003399, 0xffff0099,
  0xffcc0099, 0xff990099, 0xff660099, 0xff330099, 0xff000099, 0xffffff66, 0xffccff66, 0xff99ff66,
  0xff66ff66, 0xff33ff66, 0xff00ff66, 0xffffcc66, 0xffcccc66, 0xff99cc66, 0xff66cc66, 0xff33cc66,
  0xff00cc66, 0xffff9966, 0xffcc9966, 0xff999966, 0xff669966, 0xff339966, 0xff009966, 0xffff6666,
  0xffcc6666, 0xff996666, 0xff666666, 0xff336666, 0xff006666, 0xffff3366, 0xffcc3366, 0xff993366,
  0xff663366, 0xff333366, 0xff003366, 0xffff0066, 0xffcc0066, 0xff990066, 0xff660066, 0xff330066,
  0xff000066, 0xffffff33, 0xffccff33, 0xff99ff33, 0xff66ff33, 0xff33ff33, 0xff00ff33, 0xffffcc33,
  0xffcccc33, 0xff99cc33, 0xff66cc33, 0xff33cc33, 0xff00cc33, 0xffff9933, 0xffcc9933, 0xff999933,
  0xff669933, 0xff339933, 0xff009933, 0xffff6633, 0xffcc6633, 0xff996633, 0xff666633, 0xff336633,
  0xff006633, 0xffff3333, 0xffcc3333, 0xff993333, 0xff663333, 0xff333333, 0xff003333, 0xffff0033,
  0xffcc0033, 0xff990033, 0xff660033, 0xff330033, 0xff000033, 0xffffff00, 0xffccff00, 0xff99ff00,
  0xff66ff00, 0xff33ff00, 0xff00ff00, 0xffffcc00, 0xffcccc00, 0xff99cc00, 0xff66cc00, 0xff33cc00,
  0xff00cc00, 0xffff9900, 0xffcc9900, 0xff999900, 0xff669900, 0xff339900, 0xff009900, 0xffff6600,
  0xffcc6600, 0xff996600, 0xff666600, 0xff336600, 0xff006600, 0xffff3300, 0xffcc3300, 0xff993300,
  0xff663300, 0xff333300, 0xff003300, 0xffff0000, 0xffcc0000, 0xff990000, 0xff660000, 0xff330000,
  0xff0000ee, 0xff0000dd, 0xff0000bb, 0xff0000aa, 0xff000088, 0xff000077, 0xff000055, 0xff000044,
  0xff000022, 0xff000011, 0xff00ee00, 0xff00dd00, 0xff00bb00, 0xff00aa00, 0xff008800, 0xff007700,
  0xff005500, 0xff004400, 0xff002200, 0xff001100, 0xffee0000, 0xffdd0000, 0xffbb0000, 0xffaa0000,
  0xff880000, 0xff770000, 0xff550000, 0xff440000, 0xff220000, 0xff110000, 0xffeeeeee, 0xffdddddd,
  0xffbbbbbb, 0xffaaaaaa, 0xff888888, 0xff777777, 0xff555555, 0xff444444, 0xff222222, 0xff111111,
]);

export function isVoxBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x56 && bytes[1] === 0x4f && bytes[2] === 0x58 && bytes[3] === 0x20;
}

const decoder = new TextDecoder();

function readDict(bytes: Uint8Array, dv: DataView, start: number): [Record<string, string>, number] {
  const count = dv.getInt32(start, true);
  let off = start + 4;
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const kLen = dv.getInt32(off, true); off += 4;
    const key = decoder.decode(bytes.subarray(off, off + kLen)); off += kLen;
    const vLen = dv.getInt32(off, true); off += 4;
    const val = decoder.decode(bytes.subarray(off, off + vLen)); off += vLen;
    out[key] = val;
  }
  return [out, off];
}

function decodeVoxRotation(byte: number): [Vec3, Vec3, Vec3] {
  const r0 = byte & 3;
  const r1 = (byte >> 2) & 3;
  const r2 = 3 - r0 - r1;
  const s0 = (byte & 16) ? -1 : 1;
  const s1 = (byte & 32) ? -1 : 1;
  const s2 = (byte & 64) ? -1 : 1;
  const rows: [Vec3, Vec3, Vec3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  if (r0 < 3) rows[0][r0] = s0;
  if (r1 < 3) rows[1][r1] = s1;
  if (r2 >= 0 && r2 < 3) rows[2][r2] = s2;
  return rows;
}

function mulRot(a: [Vec3, Vec3, Vec3], b: [Vec3, Vec3, Vec3]): [Vec3, Vec3, Vec3] {
  const out: [Vec3, Vec3, Vec3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
  return out;
}

function applyRot(r: [Vec3, Vec3, Vec3], v: Vec3): Vec3 {
  return [
    r[0][0] * v[0] + r[0][1] * v[1] + r[0][2] * v[2],
    r[1][0] * v[0] + r[1][1] * v[1] + r[1][2] * v[2],
    r[2][0] * v[0] + r[2][1] * v[1] + r[2][2] * v[2],
  ];
}

export interface ParseVoxOptions {
  name?: string;
  /** Compute smooth 3D normals automatically (default true). */
  normals?: boolean;
  /** Extract a single sub-model by index instead of flattening the scene graph. */
  modelIndex?: number;
}

interface VoxModel {
  size: Vec3;
  voxels: Uint8Array;
}

/**
 * Parse a MagicaVoxel `.vox` binary buffer into a `Volume` (supports `SIZE`, `XYZI`, `RGBA`,
 * `MATL` metal/glass/emissive, and `nTRN`/`nGRP`/`nSHP` scene graph transforms).
 */
export function parseVox(input: Uint8Array | ArrayBuffer, opts: ParseVoxOptions = {}): Volume {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isVoxBytes(bytes) || bytes.length < 20) {
    throw new Error("Invalid MagicaVoxel .vox header (expected 'VOX ')");
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const models: VoxModel[] = [];
  let pendingSize: Vec3 | null = null;
  let palette = DEFAULT_VOX_PALETTE;
  const matMap = new Map<number, { material: MaterialId; emissive: boolean }>();

  type Node =
    | { kind: "trn"; child: number; layer: number; t: Vec3; r: [Vec3, Vec3, Vec3]; hidden: boolean }
    | { kind: "grp"; children: number[] }
    | { kind: "shp"; modelIds: number[] };
  const nodes = new Map<number, Node>();
  const hiddenLayers = new Set<number>();
  const idRot: [Vec3, Vec3, Vec3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

  const walk = (start: number, end: number) => {
    let off = start;
    while (off + 12 <= end) {
      const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
      const contentLen = dv.getInt32(off + 4, true);
      const childLen = dv.getInt32(off + 8, true);
      const cStart = off + 12;
      const cEnd = cStart + contentLen;
      if (cEnd + childLen > end) throw new Error(`Truncated .vox chunk '${id}'`);

      if (id === "SIZE" && contentLen >= 12) {
        pendingSize = [dv.getInt32(cStart, true), dv.getInt32(cStart + 4, true), dv.getInt32(cStart + 8, true)];
      } else if (id === "XYZI" && contentLen >= 4) {
        const count = dv.getInt32(cStart, true);
        models.push({
          size: pendingSize ?? [0, 0, 0],
          voxels: bytes.subarray(cStart + 4, cStart + 4 + count * 4),
        });
        pendingSize = null;
      } else if (id === "RGBA" && contentLen >= 1020) {
        const pal = new Uint32Array(256);
        for (let i = 0; i < 255; i++) pal[i + 1] = dv.getUint32(cStart + i * 4, true);
        palette = pal;
      } else if (id === "MATL" && contentLen >= 8) {
        const matId = dv.getInt32(cStart, true);
        const [props] = readDict(bytes, dv, cStart + 4);
        const kind = props._type || "_diffuse";
        const emit = Number(props._emit || 0);
        const metal = Number(props._metal || 0);
        const rough = props._rough !== undefined ? Number(props._rough) : 0.1;
        let material: MaterialId = MAT_MATTE;
        if (kind === "_glass") material = MAT_GLASS;
        else if (kind === "_metal" || metal >= 0.45) material = rough < 0.35 ? MAT_CHROME : MAT_SATIN;
        // MagicaVoxel writes `_rough 0.1` on every plain diffuse colour, where it has no effect.
        else if (kind !== "_diffuse" && rough < 0.3) material = MAT_SATIN;
        matMap.set(matId, { material, emissive: kind === "_emit" || emit >= 0.1 });
      } else if (id === "nTRN" && contentLen >= 28) {
        const nodeId = dv.getInt32(cStart, true);
        const [attrs, afterAttrs] = readDict(bytes, dv, cStart + 4);
        const child = dv.getInt32(afterAttrs, true);
        const layer = dv.getInt32(afterAttrs + 8, true);
        const numFrames = dv.getInt32(afterAttrs + 12, true);
        let t: Vec3 = [0, 0, 0];
        let r = idRot;
        if (numFrames > 0) {
          const [f0] = readDict(bytes, dv, afterAttrs + 16);
          if (f0._t) {
            const parts = f0._t.trim().split(/\s+/).map(Number);
            if (parts.length === 3 && parts.every(Number.isFinite)) t = [parts[0], parts[1], parts[2]];
          }
          if (f0._r !== undefined) {
            const rb = Number(f0._r);
            if (Number.isInteger(rb)) r = decodeVoxRotation(rb);
          }
        }
        nodes.set(nodeId, { kind: "trn", child, layer, t, r, hidden: attrs._hidden === "1" });
      } else if (id === "LAYR" && contentLen >= 8) {
        const [attrs] = readDict(bytes, dv, cStart + 4);
        if (attrs._hidden === "1") hiddenLayers.add(dv.getInt32(cStart, true));
      } else if (id === "nGRP" && contentLen >= 12) {
        const nodeId = dv.getInt32(cStart, true);
        const [, afterAttrs] = readDict(bytes, dv, cStart + 4);
        const nKids = dv.getInt32(afterAttrs, true);
        const children: number[] = [];
        for (let i = 0; i < nKids; i++) children.push(dv.getInt32(afterAttrs + 4 + i * 4, true));
        nodes.set(nodeId, { kind: "grp", children });
      } else if (id === "nSHP" && contentLen >= 12) {
        const nodeId = dv.getInt32(cStart, true);
        const [, afterAttrs] = readDict(bytes, dv, cStart + 4);
        const nModels = dv.getInt32(afterAttrs, true);
        let p = afterAttrs + 4;
        const modelIds: number[] = [];
        for (let i = 0; i < nModels; i++) {
          modelIds.push(dv.getInt32(p, true));
          const [, nextP] = readDict(bytes, dv, p + 4);
          p = nextP;
        }
        nodes.set(nodeId, { kind: "shp", modelIds });
      }

      if (childLen > 0) walk(cEnd, cEnd + childLen);
      off = cEnd + childLen;
    }
  };

  walk(8, bytes.length);
  if (models.length === 0) throw new Error("No XYZI voxel models found in .vox file");

  const colorOf = (ci: number): Color3 => {
    const p = palette[ci & 255];
    return [p & 255, (p >>> 8) & 255, (p >>> 16) & 255];
  };

  // MagicaVoxel's front faces -y and a volume's faces +y, so y is flipped below.
  // Without a scene graph several models are animation frames, so show the first.
  if (opts.modelIndex !== undefined || !nodes.has(0)) {
    const idx = opts.modelIndex ?? 0;
    const m = models[idx];
    if (!m) throw new RangeError(`.vox modelIndex ${idx} out of range (found ${models.length})`);
    const [sx, sy, sz] = m.size;
    const vb = createVolume(sx, sy, sz, { name: opts.name ?? "vox" });
    for (let i = 0; i + 3 < m.voxels.length; i += 4) {
      const ci = m.voxels[i + 3];
      const info = matMap.get(ci);
      vb.set(m.voxels[i], sy - 1 - m.voxels[i + 1], m.voxels[i + 2], colorOf(ci), info?.material ?? MAT_MATTE, info?.emissive ?? false);
    }
    return vb.build({ normals: opts.normals ?? true });
  }

  const placed: Array<{ x: number; y: number; z: number; ci: number }> = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const visit = (nodeId: number, curR: [Vec3, Vec3, Vec3], curT: Vec3, depth: number) => {
    if (depth > 64) return;
    const node = nodes.get(nodeId);
    if (!node) return;
    if (node.kind === "trn") {
      if (node.hidden || hiddenLayers.has(node.layer)) return;
      const rt = applyRot(curR, node.t);
      visit(node.child, mulRot(curR, node.r), [curT[0] + rt[0], curT[1] + rt[1], curT[2] + rt[2]], depth + 1);
    } else if (node.kind === "grp") {
      for (const c of node.children) visit(c, curR, curT, depth + 1);
    } else {
      const mid = node.modelIds[0];
      const m = models[mid];
      if (!m) return;
      // Turn voxel centres, not corners, about MagicaVoxel's pivot: the corner at half the size, rounded down.
      const hx = Math.floor(m.size[0] / 2) - 0.5;
      const hy = Math.floor(m.size[1] / 2) - 0.5;
      const hz = Math.floor(m.size[2] / 2) - 0.5;
      for (let i = 0; i + 3 < m.voxels.length; i += 4) {
        const rv = applyRot(curR, [m.voxels[i] - hx, m.voxels[i + 1] - hy, m.voxels[i + 2] - hz]);
        const wx = Math.floor(curT[0] + rv[0]);
        const wy = Math.floor(curT[1] + rv[1]);
        const wz = Math.floor(curT[2] + rv[2]);
        placed.push({ x: wx, y: wy, z: wz, ci: m.voxels[i + 3] });
        if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
        if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
      }
    }
  };

  if (nodes.has(0)) {
    visit(0, idRot, [0, 0, 0], 0);
  }
  if (placed.length === 0) {
    const m = models[0];
    const vb = createVolume(m.size[0], m.size[1], m.size[2], { name: opts.name ?? "vox" });
    return vb.build({ normals: opts.normals ?? true });
  }
  const w = maxX - minX + 1, l = maxY - minY + 1, h = maxZ - minZ + 1;
  const vb = createVolume(w, l, h, { name: opts.name ?? "vox" });
  for (const p of placed) {
    const info = matMap.get(p.ci);
    vb.set(p.x - minX, maxY - p.y, p.z - minZ, colorOf(p.ci), info?.material ?? MAT_MATTE, info?.emissive ?? false);
  }
  return vb.build({ normals: opts.normals ?? true });
}
