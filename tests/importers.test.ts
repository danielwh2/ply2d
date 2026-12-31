import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAT_CHROME, MAT_GLASS } from "../src/index.js";
import {
  carveFourViews,
  decodePng,
  encodePng,
  loadVolume,
  parseAseprite,
  parseGlbToVolume,
  parseMtl,
  parseObjToVolume,
  parseVox,
  quantizeRgb,
} from "../src/importers/index.js";
import { deflateZlib } from "../src/importers/deflate.js";
import type { Color3, RgbaImage } from "../src/types.js";

function voxChunk(id: string, content: Uint8Array, children: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(12 + content.length + children.length);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
  dv.setInt32(4, content.length, true);
  dv.setInt32(8, children.length, true);
  out.set(content, 12);
  out.set(children, 12 + content.length);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function voxDict(entries: Array<[string, string]>): Uint8Array {
  const enc = new TextEncoder();
  const head = new Uint8Array(4);
  new DataView(head.buffer).setInt32(0, entries.length, true);
  const parts = [head];
  for (const [k, v] of entries) {
    const kb = enc.encode(k), vb = enc.encode(v);
    const kl = new Uint8Array(4); new DataView(kl.buffer).setInt32(0, kb.length, true);
    const vl = new Uint8Array(4); new DataView(vl.buffer).setInt32(0, vb.length, true);
    parts.push(kl, kb, vl, vb);
  }
  return concatBytes(...parts);
}

async function buildAsepriteFixture(): Promise<Uint8Array> {
  // 2x2 RGBA, 1 frame, 3 layers: L0 visible (raw), L1 hidden (skipped), L2 visible (zlib-compressed)
  const makeLayer = (visible: boolean, name: string) => {
    const nb = new TextEncoder().encode(name);
    const d = new Uint8Array(18 + nb.length);
    const dv = new DataView(d.buffer);
    dv.setUint16(0, visible ? 1 : 0, true);
    dv.setUint16(2, 0, true);
    d[12] = 255;
    dv.setUint16(16, nb.length, true);
    d.set(nb, 18);
    const c = new Uint8Array(6 + d.length);
    const cdv = new DataView(c.buffer);
    cdv.setUint32(0, c.length, true);
    cdv.setUint16(4, 0x2004, true);
    c.set(d, 6);
    return c;
  };
  const makeCel = (layerIdx: number, type: 0 | 2, payload: Uint8Array) => {
    const d = new Uint8Array(20 + payload.length);
    const dv = new DataView(d.buffer);
    dv.setUint16(0, layerIdx, true);
    dv.setInt16(2, 0, true);
    dv.setInt16(4, 0, true);
    d[6] = 255;
    dv.setUint16(7, type, true);
    dv.setUint16(16, 2, true);
    dv.setUint16(18, 2, true);
    d.set(payload, 20);
    const c = new Uint8Array(6 + d.length);
    const cdv = new DataView(c.buffer);
    cdv.setUint32(0, c.length, true);
    cdv.setUint16(4, 0x2005, true);
    c.set(d, 6);
    return c;
  };
  const redPx = new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const bluePx = new Uint8Array([0, 0, 0, 0, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
  const greenPx = new Uint8Array([0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255]);
  const chunks = concatBytes(
    makeLayer(true, "z0"),
    makeLayer(false, "hidden"),
    makeLayer(true, "z1"),
    makeCel(0, 0, redPx),
    makeCel(1, 0, greenPx),
    makeCel(2, 2, await deflateZlib(bluePx)),
  );
  const frameHdr = new Uint8Array(16);
  const fdv = new DataView(frameHdr.buffer);
  fdv.setUint32(0, 16 + chunks.length, true);
  fdv.setUint16(4, 0xf1fa, true);
  fdv.setUint16(6, 6, true);
  fdv.setUint32(12, 6, true);
  const hdr = new Uint8Array(128);
  const hdv = new DataView(hdr.buffer);
  hdv.setUint32(0, 128 + frameHdr.length + chunks.length, true);
  hdv.setUint16(4, 0xa5e0, true);
  hdv.setUint16(6, 1, true);
  hdv.setUint16(8, 2, true);
  hdv.setUint16(10, 2, true);
  hdv.setUint16(12, 32, true);
  return concatBytes(hdr, frameHdr, chunks);
}

async function buildGlbCubeFixture(): Promise<Uint8Array> {
  // Single unit quad on XY plane with embedded 2x2 PNG texture & TRS translation
  const texData = new Uint8ClampedArray([
    255, 40, 20, 255,  255, 40, 20, 255,
    255, 40, 20, 255,  255, 40, 20, 255,
  ]);
  const pngBytes = await encodePng({ width: 2, height: 2, data: texData });
  const pos = new Float32Array([0, 0, 0,  1, 0, 0,  1, 1, 0,  0, 1, 0]);
  const uv = new Float32Array([0, 0,  1, 0,  1, 1,  0, 1]);
  const idx = new Uint16Array([0, 1, 2,  0, 2, 3]);
  const posB = new Uint8Array(pos.buffer);
  const uvB = new Uint8Array(uv.buffer);
  const idxB = new Uint8Array(idx.buffer);
  const pad4 = (b: Uint8Array, fill = 0) => {
    const r = (4 - (b.length % 4)) % 4;
    if (!r) return b;
    const p = new Uint8Array(r).fill(fill);
    return concatBytes(b, p);
  };
  const idxOff = posB.length + uvB.length;
  const pngOff = idxOff + pad4(idxB).length;
  const bin = pad4(concatBytes(posB, uvB, pad4(idxB), pngBytes));
  const jsonObj = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ name: "quad", nodes: [0] }],
    nodes: [{ mesh: 0, translation: [2, 3, 4], scale: [1, 2, 1] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.9, roughnessFactor: 0.1, baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 3, mimeType: "image/png" }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posB.length },
      { buffer: 0, byteOffset: posB.length, byteLength: uvB.length },
      { buffer: 0, byteOffset: idxOff, byteLength: idxB.length },
      { buffer: 0, byteOffset: pngOff, byteLength: pngBytes.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  const jsonB = pad4(new TextEncoder().encode(JSON.stringify(jsonObj)), 0x20);
  const total = 12 + 8 + jsonB.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonB.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonB, 20);
  const bStart = 20 + jsonB.length;
  dv.setUint32(bStart, bin.length, true);
  dv.setUint32(bStart + 4, 0x004e4942, true);
  out.set(bin, bStart + 8);
  return out;
}

describe("zero-dependency importers", () => {
  it("encodes and decodes RGBA PNGs losslessly and decodes real repo sprite strips", async () => {
    const img: RgbaImage = {
      width: 3,
      height: 2,
      data: new Uint8ClampedArray([
        255, 0, 0, 255,  0, 255, 0, 128,  0, 0, 255, 0,
        12, 34, 56, 255, 250, 240, 230, 255, 9, 8, 7, 255,
      ]),
    };
    const bytes = await encodePng(img);
    const back = await decodePng(bytes);
    expect(back.width).toBe(3);
    expect(back.height).toBe(2);
    expect(Array.from(back.data)).toEqual(Array.from(img.data));

    const f1Path = path.resolve(import.meta.dirname, "../docs/sprites/f1-monaco_slices.png");
    if (fs.existsSync(f1Path)) {
      const f1Bytes = new Uint8Array(fs.readFileSync(f1Path));
      const f1Vol = await loadVolume(f1Bytes, { slices: 14, name: "f1" });
      expect([f1Vol.w, f1Vol.l, f1Vol.h]).toEqual([26, 48, 14]);
      expect(f1Vol.occCount).toBe(3576);
    }
  });

  it("parses MagicaVoxel .vox with RGBA palette, MATL materials, and default palette fallback", () => {
    const size = new Uint8Array(12);
    new DataView(size.buffer).setInt32(0, 3, true);
    new DataView(size.buffer).setInt32(4, 3, true);
    new DataView(size.buffer).setInt32(8, 3, true);
    const xyzi = new Uint8Array(4 + 8);
    new DataView(xyzi.buffer).setInt32(0, 2, true);
    xyzi.set([0, 0, 0, 1,  2, 1, 2, 2], 4);
    const rgba = new Uint8Array(1024);
    rgba.set([10, 200, 30, 255,  255, 180, 40, 255], 0);
    const mat1Id = new Uint8Array(4); new DataView(mat1Id.buffer).setInt32(0, 1, true);
    const mat1 = voxChunk("MATL", concatBytes(mat1Id, voxDict([["_type", "_glass"]])));
    const mat2Id = new Uint8Array(4); new DataView(mat2Id.buffer).setInt32(0, 2, true);
    const mat2 = voxChunk("MATL", concatBytes(mat2Id, voxDict([["_type", "_emit"], ["_emit", "0.8"]])));
    const children = concatBytes(voxChunk("SIZE", size), voxChunk("XYZI", xyzi), voxChunk("RGBA", rgba), mat1, mat2);
    const main = voxChunk("MAIN", new Uint8Array(0), children);
    const hdr = new Uint8Array([0x56, 0x4f, 0x58, 0x20, 150, 0, 0, 0]);
    const vol = parseVox(concatBytes(hdr, main), { name: "mini" });

    expect(vol.occCount).toBe(2);
    // MagicaVoxel's front row, y = 0, is the row nearest the camera, y = 2, in a volume.
    const front = 2 * 3;
    expect(vol.mat[front]).toBe(MAT_GLASS);
    expect(vol.emi[2 * 9 + 1 * 3 + 2]).toBe(1);
    expect(Array.from(vol.rgb.subarray(front * 3, front * 3 + 3))).toEqual([10, 200, 30]);
    expect(vol.vNorm).not.toBeNull();
  });

  it("shares linked image pixels without borrowing the source cel position or opacity", async () => {
    const first = await buildAsepriteFixture();
    const linked = (x: number, alpha: number, source: number) => {
      const data = new Uint8Array(40);
      const dv = new DataView(data.buffer);
      dv.setUint32(0, data.length, true);
      dv.setUint16(4, 0xf1fa, true);
      dv.setUint16(6, 1, true);
      dv.setUint32(12, 1, true);
      dv.setUint32(16, 24, true);
      dv.setUint16(20, 0x2005, true);
      dv.setInt16(24, x, true);
      data[28] = alpha;
      dv.setUint16(29, 1, true);
      dv.setUint16(38, source, true);
      return data;
    };
    const bytes = concatBytes(first, linked(1, 255, 0), linked(0, 0, 0));
    const header = new DataView(bytes.buffer);
    header.setUint32(0, bytes.length, true);
    header.setUint16(6, 3, true);
    const occupancy = async (frame: number) => Array.from((await parseAseprite(bytes, { frame })).occ.slice(0, 4));
    expect(await occupancy(0)).toEqual([1, 0, 0, 0]);
    expect(await occupancy(1)).toEqual([0, 1, 0, 0]);
    expect(await occupancy(2)).toEqual([0, 0, 0, 0]);
    header.setUint16(first.length + 38, 9, true);
    // Unresolved links still leave an empty slice, as in the original importer.
    expect(await occupancy(1)).toEqual([0, 0, 0, 0]);
  });

  it.each([NaN, 0.5, -1, 1])("rejects invalid Aseprite frame %s before reading cels", async (frame) => {
    const ase = await buildAsepriteFixture();
    await expect(parseAseprite(ase, { frame })).rejects.toThrow(RangeError);
  });

  it("parses Aseprite files with raw + zlib-compressed cels and skips hidden layers", async () => {
    const ase = await buildAsepriteFixture();
    const vol = await parseAseprite(ase, { name: "layered" });
    expect([vol.w, vol.l, vol.h]).toEqual([2, 2, 2]);
    expect(vol.occCount).toBe(2);
    expect([vol.rgb[0], vol.rgb[1], vol.rgb[2]]).toEqual([255, 0, 0]);
    const z1p1 = (1 * 4 + 1) * 3;
    expect([vol.rgb[z1p1], vol.rgb[z1p1 + 1], vol.rgb[z1p1 + 2]]).toEqual([0, 0, 255]);
  });

  it("parses OBJ + MTL (n-gon quads, negative indices) and voxelizes with interior fill", () => {
    const mtl = `
      newmtl Hull
      Kd 0.2 0.6 0.9
      newmtl Glow
      Ke 1.0 0.8 0.2
    `;
    // Closed unit cube via 6 quads
    const obj = `
      o cube
      usemtl Hull
      v 0 0 0
      v 1 0 0
      v 1 1 0
      v 0 1 0
      v 0 0 1
      v 1 0 1
      v 1 1 1
      v 0 1 1
      f 1 2 3 4
      f 5 6 7 8
      f 1 2 6 5
      f 2 3 7 6
      f 3 4 8 7
      f -4 -8 -5 -1
    `;
    expect(parseMtl(mtl).Glow.emissive).toBe(true);
    const hollow = parseObjToVolume(obj, { mtl, resolution: 8, fill: false, colors: 0 });
    const solid = parseObjToVolume(obj, { mtl, resolution: 8, fill: true, colors: 0 });
    expect(solid.occCount).toBeGreaterThan(hollow.occCount);
    expect(hollow.name).toBe("cube");
  });

  it("parses glTF 2.0 .glb with embedded PNG texture, TRS scaling, and PBR chrome material", async () => {
    const glb = await buildGlbCubeFixture();
    const vol = await parseGlbToVolume(glb, { resolution: 10, colors: 0 });
    // Scaled [1, 2, 1] with Y-up -> Z-up means h is roughly 2x w
    expect(vol.h).toBeGreaterThan(vol.w);
    expect(vol.hasSpec).toBe(true);
    expect(vol.occCount).toBeGreaterThan(10);
    // Sampled embedded red PNG texture
    const firstSid = vol.voxId.find((id) => id > 0);
    expect(firstSid).toBeDefined();
    const po = vol.vPal[firstSid ?? 0] * 3;
    expect(vol.palRgb[po]).toBe(255);
    expect(vol.palRgb[po + 1]).toBe(40);
    expect(vol.mat.some((m) => m === MAT_CHROME)).toBe(true);
  });

  it("carveFourViews rounds solid contiguous rows and keeps gapped legs square", () => {
    const solidImg = (w: number, h: number, rgb: Color3): RgbaImage => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) { data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255; }
      return { width: w, height: h, data };
    };
    const sq = carveFourViews({ top: solidImg(10, 10, [180, 90, 60]), side: solidImg(10, 6, [180, 90, 60]), front: solidImg(10, 6, [180, 90, 60]), back: solidImg(10, 6, [180, 90, 60]) });
    const rd = carveFourViews({ top: solidImg(10, 10, [180, 90, 60]), side: solidImg(10, 6, [180, 90, 60]), front: solidImg(10, 6, [180, 90, 60]), back: solidImg(10, 6, [180, 90, 60]) }, { round: true });
    expect(sq.occCount).toBe(600);
    expect(rd.occCount).toBeLessThan(sq.occCount);
    expect(rd.occ[0]).toBe(0);
  });

  it("quantizeRgb caps distinct colors to requested palette size", () => {
    const colors: Color3[] = [];
    for (let r = 0; r < 256; r += 32) for (let g = 0; g < 256; g += 32) for (let b = 0; b < 256; b += 64) colors.push([r, g, b]);
    const q = quantizeRgb(colors, 8);
    const uniq = new Set(q.map((c) => c.join(",")));
    expect(uniq.size).toBeLessThanOrEqual(8);
  });

  it("loadVolume rejects malformed inputs loudly", async () => {
    await expect(loadVolume(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/Unable to detect/);
    const img = await encodePng({ width: 5, height: 2, data: new Uint8ClampedArray(5 * 2 * 4) });
    await expect(loadVolume(img, { slices: 2 })).rejects.toThrow(/not divisible/);
  });
});
