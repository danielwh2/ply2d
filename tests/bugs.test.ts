import { describe, expect, it, vi } from "vitest";
import * as P from "../src/index.js";
import * as S from "../src/scene.js";
import * as C from "../src/cache.js";
import * as F from "../src/fx.js";
import * as G from "../src/rig.js";
import * as I from "../src/importers/index.js";

/** Solid w*l*h block (or the voxels `keep` selects), one colour per voxel through `col`. */
function block(w: number, l: number, h: number, keep: (x: number, y: number, z: number) => boolean = () => true, col: [number, number, number] = [200, 120, 60]) {
  const v = P.createVolume(w, l, h);
  for (let z = 0; z < h; z++) for (let y = 0; y < l; y++) for (let x = 0; x < w; x++) if (keep(x, y, z)) v.set(x, y, z, col);
  return v.build();
}

describe("scene", () => {
  const cacheOf = (vol: P.Volume, outline = true) => C.createTurntableCache((stage, a, x, y) => {
    const M = P.rotZXY(a, 0, 0);
    const [px, py, pz] = vol.pivot;
    P.drawVolumeInverse(stage, vol, { M, bx: -(M[0] * px + M[1] * py), by: -(M[3] * px + M[4] * py), bz: -pz, partId: 1 }, { originX: x, originY: y, squash: 0.68, lift: 1, light: P.makeLight([-0.5, -0.4, 0.75], 0.68) });
  }, { size: 64, steps: 8, outline });

  it.each([false, true])("picks an entity drawn from its turntable cache (live neighbour: %s)", (live) => {
    const vol = block(12, 12, 12);
    const scene = S.createScene(80, 80);
    scene.add({ id: "tree", volume: vol, cache: cacheOf(vol) });
    if (live) scene.add({ id: "car", volume: vol, x: 28 });
    scene.render();
    expect(scene.pick(40, 34)?.id).toBe("tree");
    scene.remove("tree");
    expect(scene.pick(40, 34)).toBeNull();
  });

  it.each([false, true])("picks the front one of two overlapping cached entities (live neighbour: %s)", (live) => {
    const vol = block(12, 12, 12);
    const scene = S.createScene(80, 80);
    const cache = cacheOf(vol);
    scene.add({ id: "front", cache, y: 6 });
    scene.add({ id: "behind", cache });
    if (live) scene.add({ id: "car", volume: vol, x: 28 });
    scene.render();
    expect(scene.pick(40, 38)?.id).toBe("front");
    expect(scene.pick(40, 27)?.id).toBe("behind");
    expect(scene.pick(2, 2)).toBeNull();
    // Something solid drawn over the sprites is not them.
    scene.render({ onAfterOutlines: (stage) => { stage.setPixel(40, 38, 1, 1e6); } });
    expect(scene.pick(40, 38)).toBeNull();
  });

  it("picks the entity whose colour is on screen, in random crowds on shared rows", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 12) % n; };
    // Channel bits 1..7 tell the seven colours apart under any shading.
    const vols = Array.from({ length: 7 }, (_, i) => block(5 + rnd(6), 5 + rnd(6), 4 + rnd(9), undefined, [i + 1 & 1 ? 200 : 0, i + 1 & 2 ? 200 : 0, i + 1 & 4 ? 200 : 0]));
    const caches = vols.map((vol) => cacheOf(vol, false));
    for (let round = 0; round < 60; round++) {
      const scene = S.createScene(64, 64, { background: 0, outline: false, shadows: false });
      const terrain = round % 3 === 0 ? (stage: P.Stage) => { for (let i = 0; i < 40; i++) stage.setPixel(12 + i, 32, P.packRgba(9, 9, 9), 0); } : undefined;
      vols.forEach((volume, i) => scene.add({
        id: String(i + 1), volume, cache: round % 2 && rnd(3) === 0 ? undefined : caches[i],
        x: rnd(30) - 15, y: (rnd(3) - 1) * 8, yaw: rnd(8) * Math.PI / 4,
      }));
      scene.render({ onBeforeEntities: terrain });
      scene.stage.buf32.forEach((c, i) => {
        const bits = [0, 8, 16].reduce((m, sh, k) => m | ((c >>> sh & 255) > 20 ? 1 << k : 0), 0);
        const got = scene.pick(i % 64, Math.floor(i / 64))?.id ?? "0";
        if (got !== String(bits)) throw new Error(`round ${round}, pixel ${i % 64},${Math.floor(i / 64)}: shows ${bits}, picks ${got}`);
      });
    }
  });

  it.each([{ sliceSpread: 0.5 }, { sliceSpread: 2 }, { pitch: 0.4 }])("still draws an entity that has only a cache with %o", (pose) => {
    const scene = S.createScene(80, 80);
    scene.add({ id: "a", cache: cacheOf(block(12, 12, 12)), ...pose });
    scene.render();
    expect(scene.pick(40, 34)?.id).toBe("a");
  });

  it("picks nothing from the last frame after a resize or a new stage", () => {
    for (const swap of [(s: S.Scene) => s.resize(90, 90), (s: S.Scene) => { s.stage = P.createStage(80, 80); s.stage.clear(0); }]) {
      const scene = S.createScene(80, 80);
      scene.add({ id: "a", cache: cacheOf(block(12, 12, 12)) });
      scene.render();
      expect(scene.pick(40, 34)?.id).toBe("a");
      swap(scene);
      expect(scene.pick(40, 34)).toBeNull();
    }
  });

  it("hides a cached entity behind terrain drawn in onBeforeEntities", () => {
    const vol = block(12, 12, 12);
    const wall = P.packRgba(1, 2, 3);
    const scene = S.createScene(80, 80);
    scene.add({ id: "tree", cache: cacheOf(vol) });
    for (const [depth, seen] of [[500, null], [-500, "tree"]] as const) {
      scene.render({ onBeforeEntities: (stage) => { for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) stage.setPixel(x, y, wall, depth); } });
      expect(scene.stage.buf32[34 * 80 + 40] === wall).toBe(seen === null);
      expect(scene.pick(40, 34)?.id ?? null).toBe(seen);
    }
  });

  it("outlines live entities past the 510th and picks none of them wrongly", () => {
    const vol = block(6, 6, 6);
    const scene = S.createScene(60, 60, { shadows: false });
    for (let i = 0; i < 510; i++) scene.add({ id: `far${i}`, volume: vol, x: 9999 });
    scene.add({ id: "a", volume: vol, x: -15 });
    scene.add({ id: "b", volume: vol, x: 15 });
    scene.render();
    expect(scene.pick(15, 27)).toBeNull();
    expect(scene.pick(45, 27)).toBeNull();
    const ink = P.packRgba(22, 26, 32);
    expect(scene.stage.buf32.subarray(27 * 60, 27 * 60 + 30).includes(ink)).toBe(true);
    // An ID that is given back can be picked again.
    scene.remove("far7");
    scene.add({ id: "c", volume: vol, y: 20 });
    scene.render();
    expect(scene.pick(30, 40)?.id).toBe("c");
  });
});

describe("resolveOverlaps2D", () => {
  it("separates bodies that sit on exactly the same point", () => {
    const bodies = [{ x: 5, y: 5, radius: 4 }, { x: 5, y: 5, radius: 4 }];
    S.resolveOverlaps2D(bodies, { iterations: 4 });
    expect(Math.hypot(bodies[1].x - bodies[0].x, (bodies[1].y - bodies[0].y) * 0.68)).toBeCloseTo(8, 3);
  });
});

describe("camera", () => {
  it("keeps depth in step with a squash changed after creation", () => {
    const cam = S.createCamera({ squash: 0.4 });
    cam.squash = 0.9;
    const fresh = S.createCamera({ squash: 0.9 });
    expect(cam.depthOf(10, 3)).toBeCloseTo(fresh.depthOf(10, 3), 9);
    expect(cam.project(1, 10, 3, 80, 80).depth).toBeCloseTo(fresh.project(1, 10, 3, 80, 80).depth, 9);
  });

  it("leaves a bound at once after being pushed against it", () => {
    const cam = S.createCamera({ bounds: { minX: 0, maxX: 10, minY: 0, maxY: 10 } });
    for (let i = 0; i < 60; i++) cam.follow(500, 5, 1 / 60);
    expect(cam.x).toBe(10);
    cam.follow(0, 5, 1 / 60);
    expect(cam.x).toBeLessThan(10);
  });
});

describe("scene camera", () => {
  it("draws live entities at the camera's depth after its squash changes", () => {
    const at = (squash: number, change?: number) => {
      const scene = S.createScene(80, 80, { squash });
      if (change) scene.camera.squash = change;
      scene.add({ id: "a", volume: block(8, 8, 8), y: 20 });
      scene.render();
      return scene.stage.zBuf.reduce((a, b) => Math.max(a, b), -1e9);
    };
    expect(at(0.4, 0.9)).toBeCloseTo(at(0.9), 3);
  });
});

describe("createLoop", () => {
  const withRaf = (fn: (pump: (ms: number) => void, pending: () => number) => void) => {
    let id = 0;
    const q = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { q.set(++id, cb); return id; });
    vi.stubGlobal("cancelAnimationFrame", (i: number) => { q.delete(i); });
    try {
      fn((ms) => { const cbs = [...q.values()]; q.clear(); for (const cb of cbs) cb(ms); }, () => q.size);
    } finally { vi.unstubAllGlobals(); }
  };

  it("keeps one frame chain when a callback restarts the loop", () => withRaf((pump, pending) => {
    let once = true;
    const loop = S.createLoop(() => { if (once) { once = false; loop.stop(); loop.start(); } }, () => {});
    loop.start();
    pump(16);
    expect(pending()).toBe(1);
  }));

  it("stops ticking as soon as onTick calls stop()", () => withRaf((pump) => {
    let ticks = 0;
    const loop = S.createLoop(() => { ticks++; if (ticks === 2) loop.stop(); }, () => {});
    loop.start();
    pump(16);
    pump(116);
    expect(ticks).toBe(2);
  }));
});

describe("dampedSpring at low frame rates", () => {
  it.each([1 / 60, 0.05, 0.1, 0.5])("follow settles on the target in steps of %d s", (dt) => {
    const cam = S.createCamera();
    for (let t = 0; t < 5; t += dt) cam.follow(100, 0, dt);
    expect(cam.x).toBeCloseTo(100, 1);
  });
});

it("dampedSpring returns when dt is Infinity", () => {
  expect(() => P.dampedSpring(0, 0, 1, Infinity, 3.2, 0.42)).not.toThrow();
});

describe("createLoop fixedDt", () => {
  it.each([0, -1, NaN])("rejects %d, which would tick for ever or not at all", (fixedDt) => {
    expect(() => S.createLoop(() => {}, () => {}, { fixedDt })).toThrow(RangeError);
  });
});

it("stage.pick finds nothing at a position that is not a number", () => {
  expect(P.createStage(4, 4).pick(NaN, 1)).toBeNull();
});

describe("wrapAngle", () => {
  it("returns for huge and non-finite angles", () => {
    const calls: number[] = [];
    // Guarded: the old loop never ended here, so count the steps through a valueOf probe.
    const probe = (v: number) => ({ valueOf: () => { if (calls.push(1) > 1e5) throw new Error("wrapAngle does not end"); return v; } }) as unknown as number;
    expect(Math.abs(P.wrapAngle(probe(1e17)))).toBeLessThanOrEqual(Math.PI);
    for (const a of [0, 1, -3, Math.PI, -Math.PI, 7, -20, 12345.6]) {
      expect(Math.sin(P.wrapAngle(a))).toBeCloseTo(Math.sin(a), 9);
      expect(Math.cos(P.wrapAngle(a))).toBeCloseTo(Math.cos(a), 9);
    }
  });
});

describe("drawVolumeInverse seen along its slices", () => {
  const drawn = (inst: Partial<P.DrawInstance>) => {
    const vol = block(12, 12, 12);
    const stage = P.createStage(80, 80);
    stage.clear(0);
    // Pitched so the slices are edge-on to the camera.
    const M = P.rotZXY(0, Math.atan2(0.68, 1), 0);
    P.drawVolumeInverse(stage, vol, { M, bx: -6, by: 0, bz: 0, partId: 1, ...inst }, { originX: 40, originY: 40, squash: 0.68, lift: 1, light: P.makeLight() });
    return stage.idBuf.reduce((n, id) => n + (id ? 1 : 0), 0);
  };
  it("still draws a volume that sways or is spread", () => {
    const plain = drawn({});
    expect(plain).toBeGreaterThan(100);
    expect(drawn({ swayX: 1 })).toBeGreaterThan(plain * 0.8);
    expect(drawn({ sliceSpread: 1.5 })).toBeGreaterThan(plain * 0.8);
  });
});

describe("renderSpriteSheet auto frame", () => {
  it.each([[32, 32, 32], [10, 10, 100], [60, 8, 8], [8, 8, 8], [40, 40, 2]])("fits a %dx%dx%d model without cutting it off", (w, l, h) => {
    const vol = block(w, l, h);
    const sheet = C.renderSpriteSheet(vol, { directions: 8 });
    const big = C.renderSpriteSheet(vol, { directions: 8, frameSize: 400 });
    const count = (s: { data: Uint8ClampedArray }) => { let n = 0; for (let i = 3; i < s.data.length; i += 4) if (s.data[i]) n++; return n; };
    expect(count(sheet) / count(big)).toBeGreaterThan(0.97);
    const fs = sheet.frameSize;
    for (let i = 0; i < sheet.width; i++) {
      expect(sheet.data[i * 4 + 3]).toBe(0);
      expect(sheet.data[((fs - 1) * sheet.width + i) * 4 + 3]).toBe(0);
    }
  });
});

describe("renderSpriteSheet turntable", () => {
  it("turns the model in place instead of swinging it round a corner", () => {
    const s = C.renderSpriteSheet(block(40, 20, 6), { directions: 8, frameSize: 160 });
    for (let d = 0; d < 8; d++) {
      let x0 = 1e9, x1 = -1;
      for (let y = 0; y < 160; y++) for (let x = 0; x < 160; x++) {
        if (s.data[(y * s.width + d * 160 + x) * 4 + 3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
      }
      expect(Math.abs((x0 + x1) / 2 - 80)).toBeLessThanOrEqual(1);
    }
  });
});

const cat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const i32 = (...v: number[]) => new Uint8Array(new Int32Array(v).buffer);
const str = (s: string) => cat(i32(s.length), new TextEncoder().encode(s));
const dict = (o: Record<string, string> = {}) => cat(i32(Object.keys(o).length), ...Object.entries(o).flatMap(([k, v]) => [str(k), str(v)]));
const chunk = (id: string, body: Uint8Array, kids = new Uint8Array(0)) => cat(new TextEncoder().encode(id), i32(body.length, kids.length), body, kids);
const voxFile = (...chunks: Uint8Array[]) => cat(new TextEncoder().encode("VOX "), i32(150), chunk("MAIN", new Uint8Array(0), cat(...chunks)));
const voxModel = (size: [number, number, number], vox: number[][]) => cat(chunk("SIZE", i32(...size)), chunk("XYZI", cat(i32(vox.length), Uint8Array.from(vox.flatMap((v) => [...v, 1])))));
const trn = (id: number, child: number, frame: Record<string, string> = {}, layer = -1) => chunk("nTRN", cat(i32(id), dict(), i32(child, -1, layer, 1), dict(frame)));
const cells = (v: P.Volume) => { const o: string[] = []; for (let z = 0; z < v.h; z++) for (let y = 0; y < v.l; y++) for (let x = 0; x < v.w; x++) if (v.occ[z * v.strideZ + y * v.w + x]) o.push(`${x},${y},${z}`); return o; };
const cube4 = Array.from({ length: 64 }, (_, i) => [i & 3, (i >> 2) & 3, i >> 4]);

describe("parseVox", () => {
  it("loads the first model of a multi-model file that has no scene graph", () => {
    const vol = I.parseVox(voxFile(voxModel([2, 2, 2], [[0, 0, 0], [1, 1, 1]]), voxModel([2, 2, 2], [[0, 0, 0]])));
    expect(cells(vol)).toEqual(["0,1,0", "1,0,1"]);
  });

  // _r bytes: identity, x and y negated (half turn about z), quarter turn about z.
  it.each([["4", "0 0 0"], ["52", "0 0 0"], ["17", "0 0 0"]])("keeps an even-sized model in its place when rotated (_r=%s)", (_r, _t) => {
    const vol = I.parseVox(voxFile(
      voxModel([4, 4, 4], cube4), voxModel([4, 4, 4], cube4),
      trn(0, 1), chunk("nGRP", cat(i32(1), dict(), i32(2, 2, 4))),
      trn(2, 3, { _t: "0 0 0" }), chunk("nSHP", cat(i32(3), dict(), i32(1, 0), dict())),
      trn(4, 5, { _t, _r }), chunk("nSHP", cat(i32(5), dict(), i32(1, 1), dict())),
    ));
    expect([vol.w, vol.l, vol.h]).toEqual([4, 4, 4]);
  });

  it("keeps diffuse colours matte, though MagicaVoxel writes _rough 0.1 on them, and unset metal shiny", () => {
    const mat = (props: Record<string, string>) => I.parseVox(voxFile(voxModel([1, 1, 1], [[0, 0, 0]]), chunk("MATL", cat(i32(1), dict(props))))).mat[0];
    expect(mat({ _type: "_diffuse", _weight: "1", _rough: "0.1", _spec: "0.5", _ior: "0.3" })).toBe(P.MAT_MATTE);
    expect(mat({ _type: "_metal", _rough: "0.1" })).toBe(P.MAT_CHROME);
    expect(mat({ _type: "_metal" })).toBe(P.MAT_CHROME);
    expect(mat({ _type: "_metal", _rough: "0.6" })).toBe(P.MAT_SATIN);
  });

  it("turns an odd-sized model about MagicaVoxel's pivot, half the size rounded down", () => {
    const shape = (id: number, model: number) => chunk("nSHP", cat(i32(id), dict(), i32(1, model), dict()));
    const xs = (rot: Record<string, string>) => [...new Set(cells(I.parseVox(voxFile(
      voxModel([3, 1, 1], [[0, 0, 0], [1, 0, 0], [2, 0, 0]]), voxModel([2, 2, 2], [[0, 0, 0]]),
      trn(0, 1), chunk("nGRP", cat(i32(1), dict(), i32(2, 2, 4))),
      trn(2, 3, rot), shape(3, 0), trn(4, 5, { _t: "10 1 1" }), shape(5, 1),
    ))).map((c) => Number(c.split(",")[0])))].sort((a, b) => a - b);
    expect(xs({})).toEqual([0, 1, 2, 10]); // spans -1..1, then 9
    expect(xs({ _r: "52" })).toEqual([0, 1, 2, 11]); // spans -2..0
  });

  it("skips models on a hidden layer", () => {
    const vol = I.parseVox(voxFile(
      voxModel([1, 1, 1], [[0, 0, 0]]), voxModel([1, 1, 1], [[0, 0, 0]]),
      trn(0, 1), chunk("nGRP", cat(i32(1), dict(), i32(2, 2, 4))),
      trn(2, 3, {}, 0), chunk("nSHP", cat(i32(3), dict(), i32(1, 0), dict())),
      trn(4, 5, { _t: "5 0 0" }, 1), chunk("nSHP", cat(i32(5), dict(), i32(1, 1), dict())),
      chunk("LAYR", cat(i32(0), dict(), i32(-1))), chunk("LAYR", cat(i32(1), dict({ _hidden: "1" }), i32(-1))),
    ));
    expect(vol.occCount).toBe(1);
  });
});

describe("parseObj", () => {
  const tri = (cols: string[]) => `v 0 0 0 ${cols[0]}\nv 1 0 0 ${cols[1]}\nv 0 1 0 ${cols[2]}\nf 1 2 3`;
  const cols = (v: P.Volume) => new Set(Array.from({ length: v.occ.length }, (_, i) => i).filter((i) => v.occ[i]).map((i) => [...v.rgb.slice(i * 3, i * 3 + 3)].join()));

  it("keeps vertex colours at full strength when the face has no material", () => {
    const vol = I.parseObjToVolume(tri(["1 1 1", "1 1 1", "1 1 1"]), { resolution: 6, colors: 0 });
    expect(cols(vol)).toEqual(new Set(["255,255,255"]));
  });

  it("reads near-black vertices of a 0..255 file as black", () => {
    const { triangles: [t] } = I.parseObj(tri(["200 10 10", "1 1 1", "0 1 0"]));
    expect([t.ca, t.cb, t.cc]).toEqual([[200, 10, 10], [1, 1, 1], [0, 1, 0]]);
  });

  it("tints vertex colours with a defaultColor that was asked for", () => {
    const tri = I.parseObj("v 0 0 0 1 1 1\nv 1 0 0 1 1 1\nv 0 1 0 1 1 1\nf 1 2 3", { defaultColor: [255, 0, 0] }).triangles[0];
    expect(tri.color).toEqual([255, 0, 0]);
  });

  it("tells apart material names that share their first word", () => {
    const mtl = "newmtl Car Body\nKd 1 0 0\nnewmtl Car Glass\nKd 0 0 1";
    const { triangles } = I.parseObj("v 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl Car Body\nf 1 2 3\nusemtl Car Glass\nf 1 2 3", { mtl });
    expect(triangles.map((t) => t.color)).toEqual([[255, 0, 0], [0, 0, 255]]);
  });

  it("gives an emissive material its glow colour whatever order Kd and Ke come in", () => {
    expect(I.parseMtl("newmtl a\nKe 1 0 0\nKd 0 0 0").a).toEqual(I.parseMtl("newmtl a\nKd 0 0 0\nKe 1 0 0").a);
  });
});

describe("parseGlb", () => {
  const glbOf = (json: Record<string, unknown>, bin: Uint8Array) => {
    let j = new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: bin.length }], ...json }));
    j = cat(j, new Uint8Array((4 - (j.length % 4)) % 4).fill(32));
    const b = cat(bin, new Uint8Array((4 - (bin.length % 4)) % 4));
    return cat(i32(0x46546c67, 2, 28 + j.length + b.length, j.length, 0x4e4f534a), j, i32(b.length, 0x004e4942), b);
  };
  const pos = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const col = new Uint8Array(new Float32Array(9).fill(1).buffer);
  const uv = new Uint8Array(new Float32Array([0, 0, 1, 0, 0, 1]).buffer);
  const base = (attributes: Record<string, number>, material?: object, png = new Uint8Array(0)) => ({
    json: {
      nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
      meshes: [{ primitives: [{ attributes, ...(material ? { material: 0 } : {}) }] }],
      ...(material ? { materials: [material] } : {}),
      textures: [{ source: 0 }], images: [{ bufferView: 3, mimeType: "image/png" }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }, { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" }, { bufferView: 2, componentType: 5126, count: 3, type: "VEC2" }],
      bufferViews: [[0, 36], [36, 36], [72, 24], [96, png.length]].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    },
    bin: cat(pos, col, uv, png),
  });

  it("does not darken vertex colours or textures when baseColorFactor is left out", async () => {
    const png = await I.encodePng({ width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) });
    const a = base({ POSITION: 0, COLOR_0: 1 });
    const b = base({ POSITION: 0, TEXCOORD_0: 2 }, { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, png);
    for (const { json, bin } of [a, b]) {
      const vol = await I.parseGlbToVolume(glbOf(json, bin), { resolution: 6, colors: 0 });
      expect([...vol.palRgb.slice(vol.vPal[1] * 3, vol.vPal[1] * 3 + 3)]).toEqual([255, 255, 255]);
    }
  });

  it("draws child nodes once when the file lists no scenes", async () => {
    const { json, bin } = base({ POSITION: 0 });
    const file = { ...json, scenes: undefined, scene: undefined, nodes: [{ children: [1], translation: [5, 0, 0] }, { mesh: 0 }] };
    const mesh = await I.parseGlb(glbOf(file, bin));
    expect(mesh.triangles.map((t) => t.a)).toEqual([[5, 0, 0]]);
  });

  it("shows the emissive colour of a lamp whose base colour is black", async () => {
    const { json, bin } = base({ POSITION: 0 }, { pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1] }, emissiveFactor: [1, 0.5, 0] });
    const mesh = await I.parseGlb(glbOf(json, bin));
    expect(mesh.triangles[0].color).toEqual([255, 188, 0]);
  });

  it("ignores texture alpha on OPAQUE materials, as glTF asks", async () => {
    const png = await I.encodePng({ width: 1, height: 1, data: new Uint8ClampedArray([90, 80, 70, 0]) });
    const { json, bin } = base({ POSITION: 0, TEXCOORD_0: 2 }, { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, png);
    expect((await I.parseGlbToVolume(glbOf(json, bin), { resolution: 6 })).occCount).toBeGreaterThan(5);
    const mask = { ...json, materials: [{ alphaMode: "MASK", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] };
    expect((await I.parseGlbToVolume(glbOf(mask, bin), { resolution: 6 })).occCount).toBe(0);
  });

  it("applies the MASK cutoff to the product of texture and material alpha", async () => {
    const visible = async (alpha: number, factor: number, alphaCutoff?: number) => {
      const png = await I.encodePng({ width: 1, height: 1, data: new Uint8ClampedArray([90, 80, 70, alpha]) });
      const { json, bin } = base({ POSITION: 0, TEXCOORD_0: 2 }, {
        alphaMode: "MASK", alphaCutoff,
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [1, 1, 1, factor] },
      }, png);
      return (await I.parseGlbToVolume(glbOf(json, bin), { resolution: 6 })).occCount;
    };
    const full = await visible(255, 1);
    expect(full).toBeGreaterThan(5);
    expect(await visible(64, 1, 0.2)).toBe(full);
    expect(await visible(200, 1, 0.8)).toBe(0);
    expect(await visible(200, 0.5)).toBe(0);
    expect(await visible(255, 0.5)).toBe(full);
    expect(await visible(0, 1, 0)).toBe(full);
    expect(await visible(170, 0.6, 0.4)).toBe(full);
  });

  it("interpolates MASK vertex alpha even without a texture", async () => {
    const { json, bin } = base({ POSITION: 0, COLOR_0: 1 }, { alphaMode: "MASK" });
    Object.assign(json.accessors[1], { type: "VEC4", componentType: 5121, normalized: true });
    bin.set([255, 0, 0, 0, 255, 0, 0, 255, 255, 0, 0, 0], 36);
    const vol = await I.parseGlbToVolume(glbOf(json, bin), { resolution: 6 });
    expect(vol.occ[0]).toBe(0);
    expect(vol.occ[5]).toBe(1);
  });

  it("keeps vertex alpha that rounds just under the MASK cutoff", async () => {
    const count = async (alphas: number[], alphaCutoff: number, resolution: number) => {
      const { json, bin } = base({ POSITION: 0, COLOR_0: 1 }, { alphaMode: "MASK", alphaCutoff });
      json.accessors[1].type = "VEC4";
      const data = new Uint8Array(84);
      data.set(bin.subarray(0, 36));
      new Float32Array(data.buffer, 36, 12).set(alphas.flatMap((a) => [1, 1, 1, a]));
      json.bufferViews[1].byteLength = 48;
      return (await I.parseGlbToVolume(glbOf(json, data), { resolution })).occCount;
    };
    expect(await count([1, 0, 0], 0, 6)).toBe(await count([1, 1, 1], 0, 6));
    const edge = await count([0, 0.5, 0.5], 0.5, 9);
    expect(edge).toBe(9);
  });

  it("turns linear factors and vertex colours into sRGB", async () => {
    const { json, bin } = base({ POSITION: 0, COLOR_0: 1 }, { pbrMetallicRoughness: { baseColorFactor: [0.2158605, 1, 0, 1] } });
    new Float32Array(bin.buffer, 36, 3).set([0.0331, 0.2158605, 1]);
    const [tri] = (await I.parseGlb(glbOf(json, bin))).triangles;
    expect(tri.color).toEqual([128, 255, 0]);
    expect(tri.ca).toEqual([51, 128, 255]);
  });

  it("scales unnormalized byte colours by the whole accessor, not vertex by vertex", async () => {
    const { json, bin } = base({ POSITION: 0, COLOR_0: 1 });
    const bytes = Uint8Array.of(1, 0, 0, 0, 255, 255, 255, 0, 0, 0, 0, 0);
    json.accessors[1] = { bufferView: 1, componentType: 5121, count: 3, type: "VEC3" };
    Object.assign(json.bufferViews[1], { byteStride: 4 });
    bin.set(bytes, 36);
    const [tri] = (await I.parseGlb(glbOf(json, bin))).triangles;
    expect([tri.ca![0] < 20, tri.cb, tri.cc]).toEqual([true, [255, 255, 255], [0, 0, 0]]);
  });

  it("clips float colours brighter than 1 instead of darkening all the others", async () => {
    const { json, bin } = base({ POSITION: 0, COLOR_0: 1 });
    new Float32Array(bin.buffer, 36, 3).set([2.5, 1, 1]);
    const [tri] = (await I.parseGlb(glbOf(json, bin))).triangles;
    expect([tri.ca, tri.cb]).toEqual([[255, 255, 255], [255, 255, 255]]);
  });

  it("reads triangle strips and fans", async () => {
    const quad = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]).buffer);
    const tris = async (mode: number) => (await I.parseGlb(glbOf({
      nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ mode, attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }], bufferViews: [{ buffer: 0, byteLength: 48 }],
    }, quad))).triangles.map(({ a, b, c }) => [a, b, c].map((p) => p[0] + 2 * p[1]).join(""));
    expect(await tris(5)).toEqual(["012", "123"]);
    expect(await tris(6)).toEqual(["012", "023"]);
    expect(await tris(1)).toEqual([]);
  });

  it("takes a material without metallicFactor for metal, unless it is fully rough or textured", async () => {
    const mat = async (pbrMetallicRoughness: object) => {
      const { json, bin } = base({ POSITION: 0 }, { pbrMetallicRoughness });
      return (await I.parseGlb(glbOf(json, bin))).triangles[0].material;
    };
    expect(await mat({ roughnessFactor: 0.1 })).toBe(P.MAT_CHROME);
    expect(await mat({ roughnessFactor: 0.1, metallicFactor: 0 })).toBe(P.MAT_SATIN);
    expect(await mat({})).toBe(P.MAT_MATTE);
    expect(await mat({ roughnessFactor: 0.5, metallicRoughnessTexture: { index: 0 } })).toBe(P.MAT_MATTE);
  });

  it("uses the UV set its texture names", async () => {
    const { json, bin } = base({ POSITION: 0, TEXCOORD_0: 1, TEXCOORD_1: 2 }, { pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord: 1 } } });
    expect((await I.parseGlb(glbOf({ ...json, images: [] }, bin))).triangles[0].uvb).toEqual([1, 0]);
  });

  it("says so when the meshes are compressed", async () => {
    const { json, bin } = base({ POSITION: 0 });
    await expect(I.parseGlb(glbOf({ ...json, extensionsRequired: ["KHR_draco_mesh_compression"] }, bin))).rejects.toThrow(/Compressed/);
  });
});

describe("voxelizeMesh textures", () => {
  it("shows the last texel at u = 1 and v = 1, and repeats past them", () => {
    const texture = { width: 4, height: 1, data: Uint8ClampedArray.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]) };
    const strip = (u0: number, u1: number) => {
      const at = (x: number, y: number): P.Vec3 => [x, y, 0];
      const tri = (p: number[][]) => ({ a: at(p[0][0], p[0][1]), b: at(p[1][0], p[1][1]), c: at(p[2][0], p[2][1]), color: [255, 255, 255] as P.Color3, material: P.MAT_MATTE, emissive: false, texture,
        uva: [p[0][0] ? u1 : u0, 1] as P.Vec2, uvb: [p[1][0] ? u1 : u0, 1] as P.Vec2, uvc: [p[2][0] ? u1 : u0, 1] as P.Vec2 });
      const vol = I.voxelizeMesh({ name: "q", triangles: [tri([[0, 0], [8, 0], [8, 1]]), tri([[0, 0], [8, 1], [0, 1]])] }, { resolution: 8, colors: 0 });
      return Array.from({ length: 8 }, (_, x) => "rgb"[[0, 1, 2].findIndex((k) => vol.rgb[x * 3 + k] === 255)]).join("");
    };
    expect(strip(0, 1)).toBe("rrggggbb");
    expect(strip(1, 1)).toBe("bbbbbbbb");
    expect(strip(0, 2)).toBe("rggbrggb");
    expect(strip(-1, 0)).toBe("rrggggbb");
    expect(strip(1, 2)).toBe("rrggggbb");
  });

  it("draws nothing for triangles without area, such as the joins inside a strip", () => {
    const occ = (obj: string) => I.parseObjToVolume(obj, { resolution: 20 }).occCount;
    const v = "v 0 0 0\nv 2 0 0\nv 0 2 0\nv 10 10 0\nv 9 10 0\nv 10 9 0\nf 4 5 6\n";
    const alone = occ(`${v}f 1 2 3`);
    expect([occ(`${v}f 1 2 3\nf 1 1 4`), occ(`${v}f 1 2 3\nf 1 4 4`), occ(`${v}f 1 2 3\nf 4 1 4`)]).toEqual([alone, alone, alone]);
  });
});

describe("parseAseprite", () => {
  const u16 = (...v: number[]) => new Uint8Array(new Uint16Array(v).buffer);
  const part = (type: number, body: Uint8Array) => cat(i32(6 + body.length), u16(type), body);
  const layer = ({ flags = 1, type = 0, level = 0 }) => part(0x2004, cat(u16(flags, type, level, 0, 0, 0), Uint8Array.of(255, 0, 0, 0), u16(1), Uint8Array.of(65)));
  const cel = (i: number, px: number[]) => part(0x2005, cat(u16(i, 0, 0), Uint8Array.of(255), u16(0), new Uint8Array(7), u16(1, 1), Uint8Array.from(px)));
  const newPal = (cols: number[][]) => part(0x2019, cat(i32(cols.length, 0, cols.length - 1), new Uint8Array(8), ...cols.map((c) => cat(u16(0), Uint8Array.from(c)))));
  const oldPal = (cols: number[][]) => part(0x0004, cat(u16(1), Uint8Array.of(0, cols.length), Uint8Array.from(cols.flat())));
  const file = (depth: number, ...chunks: Uint8Array[]) => {
    const body = cat(...chunks);
    const frame = cat(i32(16 + body.length), u16(0xf1fa, chunks.length, 100, 0), i32(chunks.length), body);
    const head = new Uint8Array(128);
    head.set(cat(i32(128 + frame.length), u16(0xa5e0, 1, 1, 1, depth), i32(1)));
    return cat(head, frame);
  };
  const red = [255, 0, 0, 255];

  it("leaves out layers inside a hidden group, unless asked for hidden ones", async () => {
    const f = file(32, layer({}), layer({ flags: 0, type: 1 }), layer({ level: 1 }), layer({ type: 1, level: 1 }), layer({ level: 2 }), layer({}), cel(0, red), cel(2, red), cel(4, red), cel(5, red));
    expect((await I.parseAseprite(f)).h).toBe(2);
    expect((await I.parseAseprite(f, { includeHidden: true })).h).toBe(4);
  });

  it("leaves out reference layers", async () => {
    expect((await I.parseAseprite(file(32, layer({}), layer({ flags: 65 }), cel(0, red), cel(1, red)))).h).toBe(1);
  });

  it("draws the transparent index on a background layer, where it is a plain colour", async () => {
    const pal = newPal([[9, 8, 7, 255], [1, 2, 3, 255]]);
    expect((await I.parseAseprite(file(8, layer({ flags: 9 }), pal, cel(0, [0])))).occCount).toBe(1);
    expect((await I.parseAseprite(file(8, layer({}), pal, cel(0, [0])))).occCount).toBe(0);
  });

  it("applies layer and group opacity where the header says they are set", async () => {
    const faint = layer({ level: 1 });
    faint[6 + 12] = 100;
    const half = layer({ type: 1 });
    half[6 + 12] = 128;
    const occ = async (flags: number, l: Uint8Array) => {
      const f = file(32, half, l, cel(1, red));
      f[14] = flags;
      return (await I.parseAseprite(f)).occCount;
    };
    expect([await occ(0, faint), await occ(1, faint), await occ(1, layer({ level: 1 })), await occ(3, layer({ level: 1 }))]).toEqual([1, 0, 1, 1]);
    half[6 + 12] = 100;
    expect(await occ(3, layer({ level: 1 }))).toBe(0);
  });

  it("applies layer opacity to grayscale and indexed files too", async () => {
    const faint = layer({});
    faint[6 + 12] = 100;
    for (const f of [file(16, faint, cel(0, [200, 255])), file(8, faint, newPal([[0, 0, 0, 0], [9, 8, 7, 255]]), cel(0, [1]))]) {
      f[14] = 1;
      expect((await I.parseAseprite(f)).occCount).toBe(0);
      f[14] = 0;
      expect((await I.parseAseprite(f)).occCount).toBe(1);
    }
  });

  it.each([0x0011, 0x000b])("reads the oldest palette (chunk 0x%x), whose values run 0..63", async (type) => {
    const pal = part(type, cat(u16(1), Uint8Array.of(0, 2), Uint8Array.of(0, 0, 0, 63, 32, 0)));
    const vol = await I.parseAseprite(file(8, layer({}), pal, cel(0, [1])));
    expect([...vol.rgb.slice(0, 3)]).toEqual([255, 130, 0]);
  });

  it("names a tilemap layer it cannot read, unless the layer is hidden", async () => {
    await expect(I.parseAseprite(file(32, layer({}), layer({ type: 2 }), cel(0, red)))).rejects.toThrow(/'A' is a tilemap/);
    expect((await I.parseAseprite(file(32, layer({}), layer({ type: 2, flags: 0 }), cel(0, red)))).h).toBe(1);
  });

  it("prefers the new palette chunk over the old one wherever it stands", async () => {
    const vol = await I.parseAseprite(file(8, layer({}), newPal([[0, 0, 0, 0], [10, 20, 30, 255]]), oldPal([[0, 0, 0], [99, 99, 99]]), cel(0, [1])));
    expect([...vol.rgb.slice(0, 3)]).toEqual([10, 20, 30]);
  });
});

describe("loadVolume manifest", () => {
  const load = async (url: string, opts: I.LoadVolumeOptions = {}, files: Record<string, string> = { slices: "a_slices.png" }) => {
    const png = await I.encodePng({ width: 4, height: 2, data: new Uint8ClampedArray(32).fill(255) });
    const manifest = new TextEncoder().encode(JSON.stringify({ format: "ply2d-stack/1", name: "a", size: [2, 2, 2], slices: 2, files }));
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string | URL) => { seen.push(String(u)); return new Response(seen.length === 1 ? manifest : png); });
    try { return { vol: await I.loadVolume(url, opts), seen }; } finally { vi.unstubAllGlobals(); }
  };
  it("finds the strip next to a manifest loaded by relative URL", async () => {
    expect((await load("sprites/a.stack.json?v=2")).seen[1]).toBe("sprites/a_slices.png");
    expect((await load("a.stack.json")).seen[1]).toBe("a_slices.png");
    expect((await load("../x/a.stack.json")).seen[1]).toBe("../x/a_slices.png");
    expect((await load("/x/a.stack.json")).seen[1]).toBe("/x/a_slices.png");
    expect((await load("https://h.test/x/a.stack.json")).seen[1]).toBe("https://h.test/x/a_slices.png");
    expect((await load("x/a.stack.json", {}, { slices: "https://h.test/b.png" })).seen[1]).toBe("https://h.test/b.png");
  });
  it("honours the normals and name options, as it does for a bare strip", async () => {
    const { vol } = await load("a.stack.json", { normals: true, name: "mine" });
    expect(vol.vNorm).not.toBeNull();
    expect(vol.name).toBe("mine");
  });
});

describe("quantizeRgb", () => {
  it("returns at most maxColors colours when many share a coarse bucket", () => {
    const cols = Array.from({ length: 64 }, (_, i): [number, number, number] => [i & 7, (i >> 3) & 7, 100]);
    expect(new Set(I.quantizeRgb(cols, 4).map(String)).size).toBeLessThanOrEqual(4);
    expect(I.quantizeRgb(cols.slice(0, 4), 4)).toEqual(cols.slice(0, 4));
  });
});

describe("createSpriteStack", () => {
  /** Mounts on a canvas with a hand-cranked requestAnimationFrame. */
  const mount = (opts: P.SpriteStackOptions, run: (env: { ctrl: P.SpriteStackController; canvas: HTMLCanvasElement; pump: (ms: number) => void; pending: () => number }) => void) => {
    let id = 0;
    const q = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { q.set(++id, cb); return id; });
    vi.stubGlobal("cancelAnimationFrame", (i: number) => { q.delete(i); });
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
    const ctrl = P.createSpriteStack(canvas, { volume: block(8, 8, 8), ...opts });
    try {
      run({ ctrl, canvas, pending: () => q.size, pump: (ms) => { const cbs = [...q.values()]; q.clear(); for (const cb of cbs) cb(ms); } });
    } finally { ctrl.destroy(); vi.unstubAllGlobals(); }
  };
  const pointer = (canvas: HTMLCanvasElement, type: string, clientX: number, at: number, pointerId = 1) => {
    const e = new MouseEvent(type, { clientX, clientY: 50, button: 0, bubbles: true });
    Object.defineProperties(e, { pointerId: { value: pointerId }, timeStamp: { value: at } });
    canvas.dispatchEvent(e);
  };

  it.each([[10, 10, 120, 1, 0.68], [12, 12, 40, 3, 0.68], [30, 30, 40, 1, 1]])("auto-fits a %dx%dx%d volume at spacing %d, squash %d", (w, l, h, spacing, squash) => {
    mount({ volume: block(w, l, h), spacing, squash, shadow: false }, ({ ctrl }) => {
      for (const yaw of [0, 0.8, 1.6]) {
        ctrl.setPose({ yaw });
        const { aw, ah, idBuf } = ctrl.stage;
        // The rasterizer never writes the outermost ring, so a cut-off model touches the ring inside it.
        for (let x = 0; x < aw; x++) expect(idBuf[aw + x] + idBuf[(ah - 2) * aw + x]).toBe(0);
      }
    });
  });

  it("leaves browser shortcuts such as Alt+Left alone", () => mount({ interactive: true }, ({ ctrl, canvas }) => {
    for (const mod of ["altKey", "ctrlKey", "metaKey"]) {
      const e = new KeyboardEvent("keydown", { key: "ArrowLeft", cancelable: true });
      Object.defineProperty(e, mod, { value: true });
      canvas.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(ctrl.getPose().yaw).toBe(0.55);
  }));

  it("flings after a quick release but not after holding still first", () => {
    const after = (upAt: number) => {
      let moved = 0;
      mount({ interactive: { tilt: false } }, ({ ctrl, canvas, pump }) => {
        pointer(canvas, "pointerdown", 10, 5000);
        pointer(canvas, "pointermove", 30, 5010);
        pointer(canvas, "pointerup", 30, 5000 + upAt);
        const yaw = ctrl.getPose().yaw;
        for (let t = 0; t < 20; t++) pump(1000 + t * 16);
        moved = Math.abs(ctrl.getPose().yaw - yaw);
      });
      return moved;
    };
    expect(after(20)).toBeGreaterThan(0.05);
    expect(after(900)).toBe(0);
  });

  it("keeps a drag with the finger that started it", () => {
    mount({ interactive: true, yaw: 0 }, ({ ctrl, canvas }) => {
      pointer(canvas, "pointerdown", 10, 0, 1);
      pointer(canvas, "pointerdown", 90, 5, 2);
      pointer(canvas, "pointermove", 95, 6, 2);
      pointer(canvas, "pointerleave", 95, 7, 2);
      expect(canvas.dataset.dragging).toBe("true");
      expect(ctrl.getPose().yaw).toBe(0);
      pointer(canvas, "pointermove", 20, 10, 1);
      expect(ctrl.getPose().yaw).toBeCloseTo(0.12, 6);
      pointer(canvas, "pointerup", 95, 12, 2);
      expect(canvas.dataset.dragging).toBe("true");
      pointer(canvas, "pointerup", 20, 14, 1);
      expect(canvas.dataset.dragging).toBe("false");
    });
  });

  it("does not fling when the browser takes the drag away", () => {
    mount({ interactive: { tilt: false } }, ({ ctrl, canvas, pump }) => {
      pointer(canvas, "pointerdown", 10, 0);
      pointer(canvas, "pointermove", 30, 10);
      pointer(canvas, "pointercancel", 30, 12);
      const { yaw } = ctrl.getPose();
      for (let i = 0; i < 20; i++) pump(1000 + i * 16);
      expect(ctrl.getPose().yaw).toBe(yaw);
    });
  });

  it("restores the initial spread on reset() and on R", () => {
    mount({ interactive: true, spread: 1, outline: false, shadow: false, size: 80 }, ({ ctrl, canvas }) => {
      const drawn = () => { ctrl.render(); return ctrl.stage.idBuf.reduce((n, id) => n + (id ? 1 : 0), 0); };
      const initial = drawn();
      ctrl.update({ spread: 3 });
      expect(drawn()).not.toBe(initial);
      ctrl.reset();
      expect(drawn()).toBe(initial);
      ctrl.update({ spread: 3 });
      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
      expect(drawn()).toBe(initial);
    });
  });

  it("auto-fits a stack drawn apart by spread", () => {
    mount({ volume: block(10, 10, 30), spread: 3, shadow: false }, ({ ctrl }) => {
      const { aw, ah, idBuf } = ctrl.stage;
      for (let x = 0; x < aw; x++) expect(idBuf[aw + x] + idBuf[(ah - 2) * aw + x]).toBe(0);
    });
  });

  it("follows the newest visibility entry, and pauseOffscreen changes after creation", () => {
    let fire: (hits: boolean[]) => void = () => {};
    let watching = 0;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { fire = (hits) => cb(hits.map((isIntersecting) => ({ isIntersecting }))); }
      observe() { watching++; }
      disconnect() { watching--; }
    });
    mount({ autoSpin: true }, ({ ctrl, pump, pending }) => {
      fire([true, false]);
      pump(0);
      expect(pending()).toBe(0);
      ctrl.update({ pauseOffscreen: false });
      expect(watching).toBe(0);
      expect(pending()).toBe(1);
      ctrl.update({ pauseOffscreen: true });
      expect(watching).toBe(1);
    });
    expect(watching).toBe(0);
  });

  it("returns to the default light when lightDir is removed, even if only its height differs", () => {
    const shown = (opts: P.SpriteStackOptions, next?: P.SpriteStackOptions) => {
      let px = "";
      mount({ interactive: false, ...opts }, ({ ctrl, pump, pending }) => {
        pump(0);
        if (next) ctrl.update(next);
        for (let i = 1; i < 300 && pending(); i++) pump(i * 16);
        px = ctrl.stage.buf32.join();
      });
      return px;
    };
    expect(shown({ lightDir: [-0.52, -0.4, 0.1] }, { lightDir: undefined })).toBe(shown({}));
  });

  it("steers the light under reduced motion, which only stops spin, tilt and shatter", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    mount({ interactive: { light: true } }, ({ canvas, pump, pending }) => {
      pump(0);
      expect(pending()).toBe(0);
      pointer(canvas, "pointermove", 90, 5);
      expect(pending()).toBe(1);
    });
  });
});

describe("sliceSpread below 1", () => {
  it("squeezes the slices together, as spread above 1 pulls them apart", () => {
    const height = (sliceSpread: number) => {
      const stage = P.createStage(80, 80);
      stage.clear(0);
      P.drawVolumeInverse(stage, block(8, 8, 20), { M: P.rotZXY(0, 0, 0), bx: -4, by: -4, bz: 0, partId: 1, sliceSpread }, { originX: 40, originY: 60, light: P.makeLight() });
      const rows = Array.from({ length: 80 }, (_, y) => y).filter((y) => stage.idBuf.subarray(y * 80, y * 80 + 80).some(Boolean));
      return rows.length;
    };
    expect(height(0.5)).toBeLessThan(height(1) - 7);
  });
});

describe("sliceSpread close to 1", () => {
  it("moves the shadow only when it moves the slices", () => {
    const draw = (sliceSpread: number) => {
      const stage = P.createStage(160, 160);
      stage.clear(0);
      const inst = { vol: block(6, 6, 70), M: P.rotZXY(0, 0, 0), bx: 0, by: 0, bz: 0, sliceSpread };
      P.drawProjectedShadow(stage, [inst], { originX: 40, originY: 100 });
      const shadow = [...stage.buf32];
      P.drawVolumeInverse(stage, inst.vol, { ...inst, partId: 1 }, { originX: 40, originY: 100, light: P.makeLight() });
      return { shadow, body: [...stage.idBuf].map((id) => id >> 7) };
    };
    const one = draw(1), near = draw(1.04), far = draw(1.2);
    expect(near).toEqual(one);
    expect(far.shadow).not.toEqual(one.shadow);
    expect(far.body).not.toEqual(one.body);
  });
});

describe("limb IK", () => {
  let seed = 7;
  const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + (b - a) * (seed / 2147483647); };
  it("returns pitches and joints that describe the same limb, over 20,000 random targets", () => {
    for (let i = 0; i < 20000; i++) {
      const hip: P.Vec3 = [rnd(-9, 9), rnd(-9, 9), rnd(4, 20)];
      const foot: P.Vec3 = [rnd(-40, 40), rnd(-40, 40), rnd(-10, 20)];
      const L1 = rnd(6, 16), L2 = rnd(6, 16);
      const nomYaw = i % 2 ? rnd(-3, 3) : null;
      for (const r of [G.solveLimbIK2(hip, foot, L1, L2, { nomYaw, coxaLen: rnd(0, 4), kneeUp: i % 3 > 0 }), G.solveLimbIK3(hip, foot, L1, L2, 8, { nomYaw })]) {
        const reach = L2 * Math.cos(r.tibiaPitch);
        const end = [r.knee[0] + Math.cos(r.yaw) * reach, r.knee[1] + Math.sin(r.yaw) * reach, r.knee[2] + L2 * Math.sin(r.tibiaPitch)];
        expect(Math.hypot(end[0] - r.ankle[0], end[1] - r.ankle[1], end[2] - r.ankle[2])).toBeLessThan(1e-6);
      }
    }
  });
  it("calls a limb clamped whenever its tip misses the foot", () => {
    for (let x = 0; x <= 20; x += 0.25) for (let z = -14; z <= 6; z += 1) {
      const two = G.solveLimbIK2([0, 0, 0], [x, 0, z], 8, 7, { coxaLen: 2 });
      if (!two.clamped) expect(Math.hypot(two.ankle[0] - x, two.ankle[2] - z)).toBeLessThan(1e-6);
      const three = G.solveLimbIK3([0, 0, 0], [x, 0, z], 8, 7, 5);
      const tip = [three.ankle[0] + 5 * Math.cos(three.tarsusPitch), three.ankle[2] + 5 * Math.sin(three.tarsusPitch)];
      if (!three.clamped) expect(Math.hypot(tip[0] - x, tip[1] - z)).toBeLessThan(1e-6);
    }
  });

  it("solveLimbIK3 reports a target out of reach as clamped", () => {
    expect(G.solveLimbIK3([0, 0, 10], [200, 0, 0], 10, 10, 8).clamped).toBe(true);
    expect(G.solveLimbIK3([0, 0, 10], [14, 0, 0], 10, 10, 8).clamped).toBe(false);
  });
});

describe("createGaitController", () => {
  const walk = (n: number, gait = G.createGaitController(Array.from({ length: n }, (_, i) => ({ stanceLocal: [i % 2 ? 8 : -8, (i >> 1) * 8] as [number, number] })))) => {
    gait.reset(0, 0, 0);
    for (let i = 0; i < 240; i++) gait.step(i / 60, { bx: 0, by: i / 3, turn: 0, vy: 20 });
    return gait;
  };
  it.each([1, 2, 3, 5, 6, 10])("moves every leg of a %d-legged walker without a groups option", (n) => {
    expect(new Set(walk(n).stepEvents.map((e) => e.leg)).size).toBe(n);
  });
  it("steps without any legs", () => {
    expect(walk(0).stepEvents).toEqual([]);
  });
  it("replays the same steps after reset()", () => {
    const gait = G.createGaitController([[-8, 0], [8, 0], [-8, 9], [8, 9]].map((s) => ({ stanceLocal: s as [number, number] })));
    const first = JSON.stringify(walk(4, gait).stepEvents);
    gait.reset(0, 0, 0);
    for (let i = 0; i < 2; i++) {
      gait.step(0, { bx: 0, by: 20, turn: 0 }); // leaves another group in turn each time round
      expect(JSON.stringify(walk(4, gait).stepEvents)).toBe(first);
      gait.reset(0, 0, 0);
      gait.step(0, { bx: 0, by: 20, turn: 0 });
      gait.step(1, { bx: 0, by: 40, turn: 0 });
      gait.step(2, { bx: 0, by: 60, turn: 0 });
    }
  });
});

describe("stepRotorcraftCoupled", () => {
  it("holds its state when no time passes", () => {
    const s = { x: 1, y: 2, alt: 9, vx: 3, vy: 0, vz: 0, turn: 0, turnV: 0, pitch: 0.1, pitchV: 0, roll: 0, rollV: 0 };
    expect(G.stepRotorcraftCoupled({ ...s }, { x: 5, y: 5, alt: 9, turn: 1 }, 0)).toEqual(s);
  });
});

describe("depth and effects", () => {
  const stageAt = (depth: number) => { const s = P.createStage(20, 20); s.clear(0); for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) s.setPixel(x, y, 0xff0000ff, depth); return s; };

  it("setPixel drops pixels just left of or above the stage", () => {
    const s = P.createStage(4, 4);
    s.clear(0);
    expect(s.setPixel(-0.5, 1, 1, 1)).toBe(false);
    expect(s.setPixel(1, -0.5, 1, 1)).toBe(false);
    expect(s.setPixel(1.5, 1.5, 1, 1)).toBe(true);
  });

  it("hides stages and puffs behind pixels that have depth but no part ID, such as cached sprites", () => {
    const actor = P.createStage(4, 4);
    actor.clear(0);
    actor.setPixel(1, 1, 0xff00ff00, 0, 1 << 7);
    const near = stageAt(50);
    P.compositeStage(near, actor, 5, 5, 10);
    expect(near.buf32[6 * 20 + 6]).toBe(0xff0000ff);
    P.compositeStage(near, actor, 5, 5, 90);
    expect(near.buf32[6 * 20 + 6]).toBe(0xff00ff00);
    const fx = F.createFxBuffer(20, 20);
    F.splatFxDiscZ(fx, stageAt(50), 10, 10, 4, 255, 1, 10);
    expect(fx.kind.some(Boolean)).toBe(false);
    F.splatFxDiscZ(fx, stageAt(50), 10, 10, 4, 255, 1, 90);
    expect(fx.kind.some(Boolean)).toBe(true);
  });

  it("outlines a puff against its nearest neighbour, not the first one looked at", () => {
    const stage = stageAt(50);
    stage.idBuf.fill(1 << 7);
    const fx = F.createFxBuffer(20, 20);
    for (const [i, z] of [[10 * 20 + 9, 0], [10 * 20 + 11, 90]]) { fx.kind[i] = 1; fx.val[i] = 200; fx.z[i] = z; }
    F.compositeFxZ(fx, stage, { 1: [0xffffffff] }, { outlineCol: 0xff123456 });
    expect(stage.buf32[10 * 20 + 10]).toBe(0xff123456);
  });

  it("hides a wire behind pixels that have depth but no part ID", () => {
    const strokes = (depth: number) => {
      let n = 0;
      const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() { n++; }, stroke() {} } as unknown as CanvasRenderingContext2D;
      F.drawDepthWire(ctx, stageAt(50), [[2, 5, 0], [15, 5, 0]], ([x, y]) => ({ sx: x, sy: y, ax: x, ay: y, depth }));
      return n;
    };
    expect(strokes(10)).toBe(0);
    expect(strokes(90)).toBeGreaterThan(0);
  });

  it("keeps the anchor pixel in place when a VFX frame is flipped", () => {
    const img = { width: 6, height: 1, data: new Uint8ClampedArray(24).map((_, i) => (i % 4 === 3 ? 255 : (i >> 2) * 40)) };
    const strip = F.decodeVfxStrip(img, { frames: 1, fw: 6, fh: 1, anchor: [1, 0] } as P.VfxStripSpec);
    const at = (flipX: boolean) => { const s = P.createStage(20, 3); s.clear(0); F.blitVfxFrame(s, strip, 0, 10, 1, 5, { flipX }); return s.buf32[20 + 10]; };
    expect(at(true)).toBe(at(false));
  });

  it("leaves no stale glow or ID below effects and composited stages", () => {
    const lit = () => { const s = P.createStage(20, 20); s.clear(0); for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) s.setPixel(x, y, 0xff0000ff, 5, 3 << 7, 1); return s; };
    const strip = F.decodeVfxStrip({ width: 1, height: 1, data: Uint8ClampedArray.of(9, 9, 9, 255) }, { frames: 1, fw: 1, fh: 1 } as P.VfxStripSpec);
    let s = lit();
    F.blitVfxFrame(s, strip, 0, 10, 10, 9);
    expect(s.pick(10, 10)).toBeNull();
    s = lit();
    F.blitVfxFrame(s, strip, 0, 10, 10, 9, { ignoreZ: true });
    expect(s.pick(10, 10)).toMatchObject({ partId: 3, emissive: false });

    s = lit();
    const fx = F.createFxBuffer(20, 20);
    F.splatFxDiscZ(fx, s, 10, 10, 4, 255, 1, 90);
    F.compositeFxZ(fx, s, { 1: [0xffffffff] });
    expect(s.pick(10, 10)).toMatchObject({ partId: 3, emissive: false });
    expect(s.pick(1, 1)).toMatchObject({ emissive: true });
    s.buf32.forEach((c, i) => { if (c === P.packRgba(20, 22, 28)) expect(s.emiBuf[i]).toBe(0); });

    const actor = P.createStage(4, 4);
    actor.clear(0);
    actor.setPixel(1, 1, 0xff00ff00, 0, 7 << 7);
    s = lit();
    P.compositeStage(s, actor, 5, 5, 90, { writeDepth: false });
    expect(s.pick(6, 6)).toMatchObject({ partId: 3, emissive: false });
    s = lit();
    P.compositeStage(s, actor, 5, 5, -90, { depthTest: false });
    expect(s.pick(6, 6)).toMatchObject({ partId: 7, depth: 5, emissive: false });
  });

  it("sorts the parts of one actor against each other through selfId", () => {
    const dst = P.createStage(8, 8), part = P.createStage(4, 4);
    dst.clear(0);
    for (const [col, depth] of [[0xff0000ff, 9], [0xff00ff00, 2]]) {
      part.clear(0);
      part.setPixel(1, 1, col, 0, 1 << 7);
      P.compositeStage(dst, part, 2, 2, depth, { selfId: 5 << 7, depthTest: false });
    }
    expect(dst.buf32[3 * 8 + 3]).toBe(0xff0000ff);
    expect(dst.pick(3, 3)?.partId).toBe(5);
  });

  it("a decal over a glowing voxel is not picked as glowing", () => {
    const s = P.createStage(8, 8);
    s.clear(0);
    s.setPixel(3, 3, 1, 1, 1 << 7, 1);
    P.drawDecal(s, new Uint32Array(64).fill(0xffffffff), 8, 8, [0, 0, 5], [1, 0, 0], [0, 1, 0], 2);
    expect(s.pick(3, 3)).toMatchObject({ partId: 2, emissive: false });
  });
});

describe("parseObj lines", () => {
  it.each(["f 1 2 \\\n3\n", "f 1 2 \\\r\n3\r\n", "f 1 2 3 # part 1\n"])("reads %j as one triangle", (face) => {
    expect(I.parseObj(`v 0 0 0\nv 1 0 0\nv 0 1 0\n${face}`).triangles.length).toBe(1);
  });
});

describe("edge cases found in review", () => {
  const tri = "v 0 0 0\nv 1 0 0\nv 0 1 0\n";
  it.each([
    ["newmtl Material #25\nKd 1 0 0\nnewmtl Material #26\nKd 0 1 0", "usemtl Material #25"],
    ["newmtl red # body\nKd 1 0 0", "usemtl red"],
  ])("matches material names around '#': %j", (mtl, use) => {
    expect(I.parseObj(`${tri}${use}\nf 1 2 3`, { mtl }).triangles[0].color).toEqual([255, 0, 0]);
  });
  it("does not continue a comment that ends in a backslash", () => {
    expect(I.parseObj(`# C:\\models\\\n${tri}f 1 2 \\\n3`).triangles.length).toBe(1);
  });
  it("keeps 0..1 vertex colours when one runs slightly over", () => {
    const [t] = I.parseObj("v 0 0 0 1.0001 1 1\nv 1 0 0 .2 .8 .4\nv 0 1 0 0 0 0\nf 1 2 3").triangles;
    expect([t.ca, t.cb]).toEqual([[255, 255, 255], [51, 204, 102]]);
  });
  it("keeps the host of a protocol-relative manifest for root-absolute files", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      seen.push(String(u));
      if (seen.length > 1) throw new Error("enough");
      return new Response(JSON.stringify({ size: [1, 1, 1], files: { slices: "/img/s.png" } }));
    });
    try { await I.loadVolume("//cdn.test/a/m.stack.json").catch(() => {}); } finally { vi.unstubAllGlobals(); }
    expect(seen[1]).toBe("//cdn.test/img/s.png");
  });
  it("draws at negative depth on a stage that was never cleared", () => {
    const src = P.createStage(4, 4);
    src.clear(0);
    src.setPixel(1, 1, 0xff0000ff, -5, 1 << 7);
    const dst = P.createStage(4, 4);
    P.compositeStage(dst, src, 0, 0);
    expect(dst.buf32[5]).toBe(0xff0000ff);
  });
  it("adds emission only where the base colour is black, vertex colours or not", async () => {
    const json = (base: number[], emissiveFactor: number[]) => ({
      asset: { version: "2.0" }, nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], buffers: [{ byteLength: 72 }],
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [...base, 1] }, emissiveFactor }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, material: 0 }, { attributes: { POSITION: 0 }, material: 0 }] }],
      accessors: [0, 1].map((bufferView) => ({ bufferView, componentType: 5126, count: 3, type: "VEC3" })),
      bufferViews: [0, 36].map((byteOffset) => ({ buffer: 0, byteOffset, byteLength: 36 })),
    });
    const colors = async (base: number[], glow: number[]) => {
      let j = new TextEncoder().encode(JSON.stringify(json(base, glow)));
      j = cat(j, new Uint8Array((4 - (j.length % 4)) % 4).fill(32));
      const bin = new Uint8Array(new Float32Array(18).fill(1).buffer);
      return (await I.parseGlb(cat(i32(0x46546c67, 2, 28 + j.length + 72, j.length, 0x4e4f534a), j, i32(72, 0x004e4942), bin))).triangles.map((t) => t.color);
    };
    expect(await colors([0.8, 0.4, 0.1], [0.8, 0.4, 0.1])).toEqual([[231, 170, 89], [231, 170, 89]]);
    expect(await colors([0, 0, 0], [1, 0, 0])).toEqual([[255, 0, 0], [255, 0, 0]]);
  });
  it("never picks an off-screen entity for a cached one when pick IDs run out", () => {
    const vol = block(8, 8, 8);
    const cache = C.createTurntableCache((stage, _a, x, y) => P.drawVolumeInverse(stage, vol, { M: P.rotZXY(0, 0, 0), bx: -4, by: -4, bz: 0, partId: 1 }, { originX: x, originY: y, light: P.makeLight() }), { size: 40 });
    const scene = S.createScene(40, 40);
    for (let i = 0; i < 600; i++) scene.add({ id: `e${i}`, cache, x: i ? 9999 : 0 });
    scene.render();
    expect(scene.pick(20, 16)?.id).toBe("e0");
  });
});

describe("lettering reads the right way round", () => {
  // A red F on the front of a blue slab, 5 wide and 7 high. fAt(right, up) is seen by a viewer facing the front.
  const F = ["#####", "#....", "#....", "####.", "#....", "#....", "#...."];
  const fAt = (right: number, up: number) => F[6 - up][right] === "#";

  /** Rows of the front face as drawn, `#` where the red letter shows, seen from the camera side. */
  const drawn = (vol: P.Volume) => {
    const scene = S.createScene(40, 40, { squash: 0.3, outline: false, shadows: false });
    scene.add({ id: "f", volume: vol });
    scene.render();
    const { aw, buf32, idBuf } = scene.stage;
    const px: Array<[number, number]> = [];
    for (let i = 0; i < idBuf.length; i++) {
      const r = buf32[i] & 255, b = (buf32[i] >>> 16) & 255;
      if (idBuf[i] && r > b) px.push([i % aw, Math.floor(i / aw)]);
    }
    if (px.length === 0) return [];
    const x0 = Math.min(...px.map((p) => p[0])), x1 = Math.max(...px.map((p) => p[0]));
    const y0 = Math.min(...px.map((p) => p[1])), y1 = Math.max(...px.map((p) => p[1]));
    const rows = Array.from({ length: y1 - y0 + 1 }, () => new Array<string>(x1 - x0 + 1).fill("."));
    for (const [x, y] of px) rows[y - y0][x - x0] = "#";
    return rows.map((r) => r.join(""));
  };
  const expectF = (vol: P.Volume) => {
    const rows = drawn(vol);
    expect(rows.length).toBeGreaterThan(4);
    expect(rows[0]).toMatch(/^#+$/);
    expect(rows[rows.length - 1]).toMatch(/^#+\.+$/);
  };

  /** OBJ boxes, one per letter cell plus the slab, with `at` placing (right, up, towards the viewer). */
  const objF = (at: (r: number, u: number, f: number) => number[]) => {
    const lines: string[] = [];
    let n = 0;
    const box = (mtl: string, r0: number, u0: number, f0: number, r1: number, u1: number, f1: number) => {
      lines.push(`usemtl ${mtl}`);
      for (const [r, u, f] of [[r0, u0, f0], [r1, u0, f0], [r1, u1, f0], [r0, u1, f0], [r0, u0, f1], [r1, u0, f1], [r1, u1, f1], [r0, u1, f1]]) lines.push(`v ${at(r, u, f).join(" ")}`);
      for (const q of [[1, 2, 3, 4], [5, 6, 7, 8], [1, 2, 6, 5], [2, 3, 7, 6], [3, 4, 8, 7], [4, 1, 5, 8]]) lines.push(`f ${q.map((i) => i + n).join(" ")}`);
      n += 8;
    };
    box("blue", 0, 0, 0, 5, 7, 2);
    for (let r = 0; r < 5; r++) for (let u = 0; u < 7; u++) if (fAt(r, u)) box("red", r, u, 2, r + 1, u + 1, 3);
    return lines.join("\n");
  };
  const mtl = "newmtl red\nKd 1 0 0\nnewmtl blue\nKd 0 0 1";

  it("from a Y-up mesh, whose front faces +Z as in glTF", () => {
    expectF(I.parseObjToVolume(objF((r, u, f) => [r, u, f]), { mtl, resolution: 7, colors: 0 }));
  });
  it("from a Z-up mesh, whose front faces -Y as in Blender", () => {
    expectF(I.parseObjToVolume(objF((r, u, f) => [r, -f, u]), { mtl, axisUp: "z", resolution: 7, colors: 0 }));
  });

  const voxF: number[][] = [];
  for (let r = 0; r < 5; r++) for (let u = 0; u < 7; u++) voxF.push([r, 0, u, fAt(r, u) ? 1 : 2], [r, 1, u, 2], [r, 2, u, 2]);
  const f = cat(chunk("SIZE", i32(5, 3, 7)), chunk("XYZI", cat(i32(voxF.length), Uint8Array.from(voxF.flat()))));
  const rgba = new Uint8Array(1024);
  rgba.set([255, 0, 0, 255, 0, 0, 255, 255]);
  it("from MagicaVoxel, whose front faces -Y", () => {
    expectF(I.parseVox(voxFile(f, chunk("RGBA", rgba))));
  });
  it("from a MagicaVoxel scene graph", () => {
    expectF(I.parseVox(voxFile(f, trn(0, 1), chunk("nSHP", cat(i32(1), dict(), i32(1, 0), dict())), chunk("RGBA", rgba))));
  });

  const view = (w: number, h: number, at: (x: number, y: number) => number[] | null) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = at(x, y); if (c) data.set([...c, 255], (y * w + x) * 4); }
    return { width: w, height: h, data };
  };
  it("carves a side view that faces left and a back view seen from behind, as views_to_slices.py does", () => {
    const grey = () => [90, 90, 90];
    // A wedge of 9 slices: full length at the ground, only the front (the left of SIDE) at the top.
    const vol = I.carveFourViews({
      top: view(6, 8, grey),
      side: view(8, 9, (x, y) => (x <= y ? [90, 90, 90] : null)),
      front: view(6, 9, grey),
      // Red on the viewer's left from behind is the model's right.
      back: view(6, 9, (x) => (x < 3 ? [255, 0, 0] : [0, 0, 255])),
    }, { shade: 0 });
    const top = [];
    for (let y = 0; y < 8; y++) if (vol.occ[8 * vol.strideZ + y * 6 + 3]) top.push(y);
    expect(top).toEqual([7]);
    const rgbAt = (x: number, y: number, z: number) => { const p = (z * vol.strideZ + y * 6 + x) * 3; return [vol.rgb[p], vol.rgb[p + 1], vol.rgb[p + 2]]; };
    expect([rgbAt(2, 0, 0), rgbAt(3, 0, 0)]).toEqual([[0, 0, 255], [255, 0, 0]]);
  });
});

describe("normals of parts one voxel thick", () => {
  it("lean the way compute_normals in views_to_slices.py leans them", () => {
    const mid = (w: number, l: number, h: number) => {
      const vol = P.computeNormals(block(w, l, h));
      const sid = vol.voxId[(h >> 1) * vol.strideZ + (l >> 1) * w + (w >> 1)];
      return [...vol.vNorm!.slice(sid * 3, sid * 3 + 3)];
    };
    expect(mid(5, 5, 1)).toEqual([0, 0, 127]);
    expect(mid(1, 5, 5)).toEqual([90, 0, 90]);
    expect(mid(5, 1, 5)).toEqual([0, 90, 90]);
    expect(mid(1, 1, 5)).toEqual([90, 0, 90]);
  });
});
