import { clamp, MAT_CHROME, MAT_GLASS, MAT_MATTE, MAT_SATIN } from "../math.js";
import type { Color3, MaterialId, MeshData, MeshTriangle, RgbaImage, Vec2, Vec3, Volume } from "../types.js";
import { decodePng, isPngBytes } from "./png.js";
import { voxelizeMesh, type VoxelizeOptions } from "./voxelize.js";

const decoder = new TextDecoder();
const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export function isGlbBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return dv.getUint32(0, true) === GLB_MAGIC && dv.getUint32(4, true) === 2;
}

type Mat4 = Float64Array;

function identity4(): Mat4 {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

function mul4(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function trs4(t: number[] = [0, 0, 0], q: number[] = [0, 0, 0, 1], s: number[] = [1, 1, 1]): Mat4 {
  const [x, y, z, w] = q;
  const [sx, sy, sz] = s;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const m = new Float64Array(16);
  m[0] = (1 - (yy + zz)) * sx;
  m[1] = (xy + wz) * sx;
  m[2] = (xz - wy) * sx;
  m[4] = (xy - wz) * sy;
  m[5] = (1 - (xx + zz)) * sy;
  m[6] = (yz + wx) * sy;
  m[8] = (xz + wy) * sz;
  m[9] = (yz - wx) * sz;
  m[10] = (1 - (xx + yy)) * sz;
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return m;
}

function transformPoint(m: Mat4, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
  sparse?: {
    count: number;
    indices: { bufferView: number; byteOffset?: number; componentType: number };
    values: { bufferView: number; byteOffset?: number };
  };
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfJson {
  scene?: number;
  scenes?: Array<{ nodes?: number[]; name?: string }>;
  nodes?: Array<{ mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }>;
  meshes?: Array<{ primitives: Array<{ mode?: number; indices?: number; material?: number; attributes: Record<string, number> }> }>;
  materials?: Array<{
    pbrMetallicRoughness?: {
      baseColorFactor?: number[];
      metallicFactor?: number;
      roughnessFactor?: number;
      baseColorTexture?: { index: number; texCoord?: number };
      metallicRoughnessTexture?: { index: number };
    };
    emissiveFactor?: number[];
    emissiveTexture?: { index: number };
    alphaMode?: string;
    alphaCutoff?: number;
  }>;
  textures?: Array<{ source?: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string }>;
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  extensionsRequired?: string[];
}

/** glTF factors and vertex colours are linear light, while voxels hold sRGB bytes. */
function toSrgb(c: number): number {
  return clamp(Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255), 0, 255);
}

function componentSize(ct: number): number {
  if (ct === 5120 || ct === 5121) return 1;
  if (ct === 5122 || ct === 5123) return 2;
  if (ct === 5125 || ct === 5126) return 4;
  throw new Error(`Unsupported glTF componentType ${ct}`);
}

function typeCount(t: string): number {
  if (t === "SCALAR") return 1;
  if (t === "VEC2") return 2;
  if (t === "VEC3") return 3;
  if (t === "VEC4") return 4;
  throw new Error(`Unsupported glTF accessor type '${t}'`);
}

function readAccessor(gltf: GltfJson, bin: Uint8Array, index: number): { count: number; comps: number; data: Float32Array } {
  const acc = gltf.accessors?.[index];
  if (!acc) throw new Error(`Missing glTF accessor ${index}`);
  const comps = typeCount(acc.type);
  const out = new Float32Array(acc.count * comps);
  const cSize = componentSize(acc.componentType);
  const elementSize = cSize * comps;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const view = (id: number, offset: number, n: number, size: number, dense = false) => {
    const bv = gltf.bufferViews?.[id];
    if (!bv) throw new Error(`Missing glTF bufferView ${id}`);
    const stride = dense ? bv.byteStride ?? size : size;
    const bytes = n ? (n - 1) * stride + size : 0;
    const base = (bv.byteOffset ?? 0) + offset;
    if (offset < 0 || offset + bytes > bv.byteLength || base + bytes > bin.length) {
      throw new Error(`Accessor ${index} exceeds glTF bufferView ${id}`);
    }
    return { base, stride };
  };
  // Both dense values and sparse replacements use the accessor's normalization.
  const writeElement = (i: number, off: number) => {
    for (let k = 0; k < comps; k++) {
      const p = off + k * cSize;
      let v: number;
      switch (acc.componentType) {
        case 5120: v = dv.getInt8(p); if (acc.normalized) v = Math.max(v / 127, -1); break;
        case 5121: v = dv.getUint8(p); if (acc.normalized) v /= 255; break;
        case 5122: v = dv.getInt16(p, true); if (acc.normalized) v = Math.max(v / 32767, -1); break;
        case 5123: v = dv.getUint16(p, true); if (acc.normalized) v /= 65535; break;
        case 5125: v = dv.getUint32(p, true); break;
        case 5126: v = dv.getFloat32(p, true); break;
        default: throw new Error(`Unsupported glTF componentType ${acc.componentType}`);
      }
      out[i * comps + k] = v;
    }
  };
  if (acc.bufferView !== undefined) {
    const { base, stride } = view(acc.bufferView, acc.byteOffset ?? 0, acc.count, elementSize, true);
    for (let i = 0; i < acc.count; i++) writeElement(i, base + i * stride);
  }
  if (acc.sparse) {
    const { count, indices, values } = acc.sparse;
    const ct = indices.componentType;
    if (!Number.isInteger(count) || count <= 0 || count > acc.count || ![5121, 5123, 5125].includes(ct)) {
      throw new Error(`Invalid sparse accessor ${index}`);
    }
    const ids = view(indices.bufferView, indices.byteOffset ?? 0, count, componentSize(ct));
    const data = view(values.bufferView, values.byteOffset ?? 0, count, elementSize);
    let prev = -1;
    for (let j = 0; j < count; j++) {
      const p = ids.base + j * ids.stride;
      const id = ct === 5121 ? dv.getUint8(p) : ct === 5123 ? dv.getUint16(p, true) : dv.getUint32(p, true);
      if (id <= prev || id >= acc.count) throw new Error(`Invalid sparse index ${id} in accessor ${index}`);
      writeElement(id, data.base + j * elementSize);
      prev = id;
    }
  }
  return { count: acc.count, comps, data: out };
}

export interface ParseGlbOptions {
  name?: string;
  /** Optional custom image decoder for embedded non-PNG textures (e.g. JPEG via `createImageBitmap`). Embedded PNGs decode automatically with zero deps. */
  decodeImage?: (bytes: Uint8Array, mimeType: string) => Promise<RgbaImage | null>;
}

/**
 * Parse a glTF 2.0 binary `.glb` buffer (node hierarchy, TRS/matrix transforms, indexed/non-indexed
 * triangles, strips and fans, `POSITION`, `COLOR_0`, `TEXCOORD_0`, PBR factors, emissive, and embedded PNG textures)
 * into `MeshData`.
 */
export async function parseGlb(input: Uint8Array | ArrayBuffer, opts: ParseGlbOptions = {}): Promise<MeshData> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isGlbBytes(bytes)) throw new Error("Invalid glTF 2.0 .glb header");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 12;
  let gltf: GltfJson | null = null;
  let bin: Uint8Array = new Uint8Array(0);

  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const start = off + 8;
    const end = start + len;
    if (end > bytes.length) throw new Error("Truncated .glb chunk");
    if (type === CHUNK_JSON) gltf = JSON.parse(decoder.decode(bytes.subarray(start, end))) as GltfJson;
    else if (type === CHUNK_BIN) bin = bytes.subarray(start, end);
    off = end;
  }
  if (!gltf) throw new Error("Missing JSON chunk in .glb file");
  const packed = gltf.extensionsRequired?.find((e) => e === "KHR_draco_mesh_compression" || e === "EXT_meshopt_compression");
  if (packed) throw new Error(`Compressed .glb files (${packed}) are not supported; export the model without mesh compression`);

  const decodedImages = new Map<number, RgbaImage | null>();
  const getImage = async (imgIdx: number): Promise<RgbaImage | null> => {
    if (decodedImages.has(imgIdx)) return decodedImages.get(imgIdx) ?? null;
    const img = gltf.images?.[imgIdx];
    if (!img || img.bufferView === undefined) { decodedImages.set(imgIdx, null); return null; }
    const bv = gltf.bufferViews?.[img.bufferView];
    if (!bv) { decodedImages.set(imgIdx, null); return null; }
    const slice = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
    let result: RgbaImage | null = null;
    const mime = img.mimeType ?? (isPngBytes(slice) ? "image/png" : "application/octet-stream");
    if (isPngBytes(slice)) result = await decodePng(slice);
    else if (opts.decodeImage) result = await opts.decodeImage(slice, mime);
    decodedImages.set(imgIdx, result);
    return result;
  };

  // glTF ignores alpha unless the material asks for BLEND or MASK.
  const opaqueImages = new Map<RgbaImage, RgbaImage>();
  const asOpaque = (img: RgbaImage): RgbaImage => {
    let out = opaqueImages.get(img);
    if (!out) {
      const data = new Uint8ClampedArray(img.data);
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      out = { width: img.width, height: img.height, data };
      opaqueImages.set(img, out);
    }
    return out;
  };

  const triangles: MeshTriangle[] = [];
  const visitNode = async (nodeIdx: number, parentM: Mat4) => {
    const node = gltf.nodes?.[nodeIdx];
    if (!node) return;
    const localM = node.matrix && node.matrix.length === 16
      ? new Float64Array(node.matrix)
      : trs4(node.translation, node.rotation, node.scale);
    const worldM = mul4(parentM, localM);

    if (node.mesh !== undefined) {
      const mesh = gltf.meshes?.[node.mesh];
      if (mesh) {
        for (const prim of mesh.primitives) {
          const mode = prim.mode ?? 4;
          if (mode < 4 || mode > 6) continue; // points and lines
          const posIdx = prim.attributes.POSITION;
          if (posIdx === undefined) continue;
          const pos = readAccessor(gltf, bin, posIdx);
          const col = prim.attributes.COLOR_0 !== undefined ? readAccessor(gltf, bin, prim.attributes.COLOR_0) : null;
          const ind = prim.indices !== undefined ? readAccessor(gltf, bin, prim.indices) : null;

          const matDef = prim.material !== undefined ? gltf.materials?.[prim.material] : undefined;
          const pbr = matDef?.pbrMetallicRoughness;
          const uvIdx = prim.attributes[`TEXCOORD_${pbr?.baseColorTexture?.texCoord ?? 0}`];
          const uv = uvIdx !== undefined ? readAccessor(gltf, bin, uvIdx) : null;
          // The grey default is for bare geometry: it would darken a texture or vertex colours.
          const tinted = col !== null || (pbr?.baseColorTexture !== undefined && uv !== null);
          const bcf = pbr?.baseColorFactor ?? (tinted ? [1, 1, 1, 1] : [0.571, 0.571, 0.571, 1]);
          const ef = matDef?.emissiveFactor;
          // A black base would hide the glow. With a texture the factor alone says nothing about colour.
          const black = Math.max(bcf[0], bcf[1], bcf[2]) < 0.1;
          const glow = ef && black && !matDef?.emissiveTexture && !pbr?.baseColorTexture ? ef : [0, 0, 0];
          const color: Color3 = [
            toSrgb(bcf[0] + glow[0]),
            toSrgb(bcf[1] + glow[1]),
            toSrgb(bcf[2] + glow[2]),
          ];
          const rough = pbr?.roughnessFactor ?? 1;
          // glTF takes a material for metal unless told otherwise. Fully rough metal has no highlight,
          // though, and beside a texture the factor alone says nothing.
          const metallic = pbr?.metallicFactor ?? (rough < 1 && !pbr?.metallicRoughnessTexture ? 1 : 0);
          let material: MaterialId = MAT_MATTE;
          if (matDef?.alphaMode === "BLEND" && (bcf[3] ?? 1) < 0.85) material = MAT_GLASS;
          else if (metallic >= 0.45) material = rough < 0.35 ? MAT_CHROME : MAT_SATIN;
          else if (rough < 0.3) material = MAT_SATIN;
          const emissive = !!ef && ef[0] + ef[1] + ef[2] > 0.15;
          let texture: RgbaImage | null = null;
          if (pbr?.baseColorTexture !== undefined && uv) {
            const srcIdx = gltf.textures?.[pbr.baseColorTexture.index]?.source;
            if (srcIdx !== undefined) texture = await getImage(srcIdx);
            if (texture && (matDef?.alphaMode ?? "OPAQUE") === "OPAQUE") texture = asOpaque(texture);
          }

          const getPos = (i: number): Vec3 => transformPoint(worldM, [pos.data[i * 3], pos.data[i * 3 + 1], pos.data[i * 3 + 2]]);
          // Some exporters leave out `normalized` and store 0..255 (or 0..65535). The whole accessor decides, not one dark vertex.
          const top = col ? col.data.reduce((m, v) => Math.max(m, v), 0) : 0;
          const isFloat = col && gltf.accessors?.[prim.attributes.COLOR_0]?.componentType === 5126;
          const colMax = top < (isFloat ? 16 : 2) ? 1 : top < 256 ? 255 : 65535; // floats may run past 1 for brightness
          const getAlpha = (i: number) => (bcf[3] ?? 1) * (col?.comps === 4 ? col.data[i * 4 + 3] / colMax : 1);
          const getCol = (i: number): Color3 | undefined => col ? [
            toSrgb(col.data[i * col.comps] / colMax),
            toSrgb(col.data[i * col.comps + 1] / colMax),
            toSrgb(col.data[i * col.comps + 2] / colMax),
          ] : undefined;
          const getUv = (i: number): Vec2 | undefined => (uv ? [uv.data[i * 2], uv.data[i * 2 + 1]] : undefined);

          const count = ind ? ind.count : pos.count;
          for (let i = 0; i + 2 < count; i += mode === 4 ? 3 : 1) {
            const first = mode === 6 ? 0 : i; // a fan turns about its first vertex
            const i0 = ind ? ind.data[first] : first;
            const i1 = ind ? ind.data[i + 1] : i + 1;
            const i2 = ind ? ind.data[i + 2] : i + 2;
            const tri: MeshTriangle = { a: getPos(i0), b: getPos(i1), c: getPos(i2), color, material, emissive, texture };
            if (matDef?.alphaMode === "MASK") {
              tri.alphaMask = { cutoff: matDef.alphaCutoff ?? 0.5, a: getAlpha(i0), b: getAlpha(i1), c: getAlpha(i2) };
            }
            const ca = getCol(i0), cb = getCol(i1), cc = getCol(i2);
            if (ca && cb && cc) { tri.ca = ca; tri.cb = cb; tri.cc = cc; }
            const uva = getUv(i0), uvb = getUv(i1), uvc = getUv(i2);
            if (uva && uvb && uvc) { tri.uva = uva; tri.uvb = uvb; tri.uvc = uvc; }
            triangles.push(tri);
          }
        }
      }
    }
    if (node.children) {
      for (const c of node.children) await visitNode(c, worldM);
    }
  };

  const rootScene = gltf.scenes?.[gltf.scene ?? 0];
  const childNodes = new Set(gltf.nodes?.flatMap((n) => n.children ?? []));
  const roots = rootScene?.nodes ?? gltf.nodes?.map((_, i) => i).filter((i) => !childNodes.has(i)) ?? [];
  const rootM = identity4();
  for (const r of roots) await visitNode(r, rootM);

  return { name: opts.name ?? rootScene?.name ?? "glb", triangles };
}

export async function parseGlbToVolume(input: Uint8Array | ArrayBuffer, opts: ParseGlbOptions & VoxelizeOptions = {}): Promise<Volume> {
  const mesh = await parseGlb(input, opts);
  return voxelizeMesh(mesh, { axisUp: "y", ...opts });
}
