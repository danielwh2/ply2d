import { expect, it } from "vitest";
import { parseGlb } from "../src/importers/glb.js";

// A translated triangle with two replacement positions and a padded index view.
function triangle(ct: number, dense: boolean, indices = [1, 2]) {
  const bin = Buffer.alloc(92);
  bin.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255], 72);
  bin.set([255, 128, 0, 255, 128, 0, 255, 255], 84);
  const width = ct === 5121 ? 1 : ct === 5123 ? 2 : 4;
  indices.forEach((id, i) => bin.writeUIntLE(id, 40 + i * width, width));
  bin.writeFloatLE(1, 48);
  bin.writeFloatLE(1, 64);
  const json = JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [2, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 } }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 4 + indices.length * width },
      { buffer: 0, byteOffset: 48, byteLength: 24 },
      { buffer: 0, byteOffset: 72, byteLength: 12 },
      { buffer: 0, byteOffset: 84, byteLength: 8 },
    ],
    accessors: [{
      ...(dense ? { bufferView: 0 } : {}), componentType: 5126, count: 3, type: "VEC3",
      min: [0, 0, 0], max: [1, 1, 0],
      sparse: { count: 2, indices: { bufferView: 1, byteOffset: 4, componentType: ct }, values: { bufferView: 2 } },
    }, {
      bufferView: 3, componentType: 5121, normalized: true, count: 3, type: "VEC4",
      sparse: { count: 2, indices: { bufferView: 1, byteOffset: 4, componentType: ct }, values: { bufferView: 4 } },
    }],
  });
  const data = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const word = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  return Buffer.concat([Buffer.from("glTF"), word(2), word(28 + data.length + bin.length),
    word(data.length), Buffer.from("JSON"), data, word(bin.length), Buffer.from("BIN\0"), bin]);
}

it("applies sparse positions to both zero and dense bases before node transforms", async () => {
  for (const ct of [5121, 5123, 5125]) for (const dense of [true, false]) {
    const [tri] = (await parseGlb(triangle(ct, dense))).triangles;
    expect([tri.a, tri.b, tri.c]).toEqual([[2, 0, 0], [3, 0, 0], [2, 1, 0]]);
    // Vertex colours are linear light; main stores them as sRGB bytes (128 becomes 188).
    expect([tri.ca, tri.cb, tri.cc]).toEqual([[255, 0, 0], [255, 188, 0], [188, 0, 255]]);
  }
});

it("rejects duplicate, descending and out-of-range sparse indices", async () => {
  for (const ids of [[1, 1], [2, 1], [1, 3]]) {
    await expect(parseGlb(triangle(5121, false, ids))).rejects.toThrow(/sparse index/);
  }
});
