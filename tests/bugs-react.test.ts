import { describe, expect, it, vi } from "vitest";
import * as P from "../src/index.js";
import * as S from "../src/scene.js";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import * as R from "../src/react.js";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Solid w*l*h block (or the voxels `keep` selects), one colour per voxel through `col`. */
function block(w: number, l: number, h: number, keep: (x: number, y: number, z: number) => boolean = () => true, col: [number, number, number] = [200, 120, 60]) {
  const v = P.createVolume(w, l, h);
  for (let z = 0; z < h; z++) for (let y = 0; y < l; y++) for (let x = 0; x < w; x++) if (keep(x, y, z)) v.set(x, y, z, col);
  return v.build();
}

describe("React components", () => {
  /** Mounts with a recording 2D context and a hand-cranked requestAnimationFrame. */
  const mount = (el: () => React.ReactElement, run: (env: { calls: Array<[string, unknown[]]>; canvas: HTMLCanvasElement; pump: (ms: number) => void; rerender: (el: React.ReactElement) => void }) => void) => {
    let id = 0;
    const q = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { q.set(++id, cb); return id; });
    vi.stubGlobal("cancelAnimationFrame", (i: number) => { q.delete(i); });
    const calls: Array<[string, unknown[]]> = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (_, k: string) => k === "createImageData"
        ? (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
        : (...args: unknown[]) => { calls.push([k, args.map((a) => (a && typeof a === "object" && "data" in a ? (a as ImageData).data.slice() : a))]); },
      set: () => true,
    });
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const host = document.createElement("div");
    const root = createRoot(host);
    const rerender = (e: React.ReactElement) => act(() => root.render(e));
    try {
      rerender(el());
      run({ calls, canvas: host.querySelector("canvas")!, rerender, pump: (ms) => { const cbs = [...q.values()]; q.clear(); for (const cb of cbs) cb(ms); } });
    } finally { act(() => root.unmount()); spy.mockRestore(); vi.unstubAllGlobals(); }
  };
  const lastImage = (calls: Array<[string, unknown[]]>) => String(calls.filter(([k]) => k === "putImageData").at(-1)?.[1][0]);

  it("SpriteScene clears the last frame, so a transparent background leaves no trail", () =>
    mount(() => createElement(R.SpriteScene, { size: 40, scale: 2, background: "transparent" }), ({ calls, pump }) => {
      calls.length = 0;
      pump(16);
      const order = calls.map(([k]) => k).filter((k) => k === "clearRect" || k === "drawImage");
      expect(order).toEqual(["clearRect", "drawImage"]);
    }));

  it("SpriteScene picks what is drawn under the pointer while the camera is between pixels", () => {
    let scene!: S.Scene;
    const picks: Array<string | undefined> = [];
    mount(() => createElement(R.SpriteScene, {
      size: 40, scale: 4, onReady: (s) => { scene = s; s.add({ id: "a", volume: block(8, 8, 8) }); s.camera.snap(0.75, 0); }, onPick: (e) => picks.push(e?.id),
    }), ({ calls, canvas, pump }) => {
      pump(16);
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 160, height: 160 }) as DOMRect;
      const [, , , , , dx, dy] = calls.filter(([k]) => k === "drawImage").at(-1)![1] as number[];
      const { stage } = scene;
      const want: Array<string | undefined> = [];
      for (let x = 40; x < 120; x++) {
        const art = [Math.floor((x + 0.5 - dx) / 4), Math.floor((70.5 - dy) / 4)];
        want.push(stage.pick(art[0], art[1]) ? "a" : undefined);
        act(() => { canvas.dispatchEvent(Object.assign(new MouseEvent("pointerdown", { clientX: x + 0.5, clientY: 70.5, bubbles: true }))); });
      }
      expect(want).toContain("a");
      expect(picks).toEqual(want);
    });
  });

  it("SpriteRig keeps the onFrame pose when its parent re-renders", () => {
    const parts = [{ name: "a", w: 12, l: 4, h: 4, offset: [0, 0, 0] as [number, number, number], pivot: [0, 0, 0] as [number, number, number] }] as P.RigPartMeta[];
    const volumes = { a: block(12, 4, 4) };
    const el = (title: string) => createElement(R.SpriteRig, { parts, volumes, title, onFrame: () => ({ yaw: 2 }) });
    mount(() => el("1"), ({ calls, pump, rerender }) => {
      pump(16);
      const posed = lastImage(calls);
      rerender(el("2"));
      expect(lastImage(calls)).toBe(posed);
    });
  });

  it("SpriteRig hands onFrame a dt that adds up to elapsed on a 144 Hz screen", () => {
    let sum = 0, last = 0;
    mount(() => createElement(R.SpriteRig, { parts: [], volumes: {}, onFrame: (t, dt) => { sum += dt; last = t; } }), ({ pump }) => {
      for (let i = 1; i <= 288; i++) pump((i * 1000) / 144);
      expect(sum).toBeCloseTo(last, 6);
    });
  });

  it("useSpriteVolume reloads when a binary map changes, but not for an equal map or URL built inline", async () => {
    let fetches = 0;
    vi.stubGlobal("fetch", async () => { fetches++; throw new Error("offline"); });
    const map = (v: number) => ({ width: 2, height: 1, data: Uint8Array.of(v, 0, 0, 255, 0, 0, 0, 255) });
    const Probe = ({ v, file = "a.png" }: { v: number; file?: string }) => { R.useSpriteVolume(new URL(file, "https://h.test/"), { slices: 2, normalsMap: map(v), materialsMap: map(9).data }); return createElement("canvas"); };
    mount(() => createElement(Probe, { v: 1 }), ({ rerender }) => {
      for (let i = 0; i < 3; i++) rerender(createElement(Probe, { v: 1 }));
      expect(fetches).toBe(1);
      rerender(createElement(Probe, { v: 2 }));
      expect(fetches).toBe(2);
      rerender(createElement(Probe, { v: 2, file: "b.png" }));
      expect(fetches).toBe(3);
    });
  });

  it("SpriteStack resets to the spread prop it has now, not the one it was mounted with", () => {
    const volume = block(8, 8, 8);
    const el = (spread: number) => createElement(R.SpriteStack, { src: volume, spread, interactive: true });
    mount(() => el(1), ({ canvas, pump, rerender }) => {
      const small = canvas.width;
      rerender(el(3));
      const wide = canvas.width;
      expect(wide).toBeGreaterThan(small);
      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
      pump(16);
      expect(canvas.width).toBe(wide);
    });
  });

  it("useSpriteVolume reloads when includeHidden changes", () => {
    let fetches = 0;
    vi.stubGlobal("fetch", async () => { fetches++; throw new Error("offline"); });
    const Probe = ({ includeHidden }: { includeHidden: boolean }) => { R.useSpriteVolume("a.aseprite", { includeHidden }); return createElement("canvas"); };
    mount(() => createElement(Probe, { includeHidden: false }), ({ rerender }) => {
      rerender(createElement(Probe, { includeHidden: true }));
      expect(fetches).toBe(2);
    });
  });

  it("useSpriteVolume reloads when the OBJ materials change", () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { seen.push(u); throw new Error("offline"); });
    const Probe = ({ mtl }: { mtl: string }) => { R.useSpriteVolume("a.obj", { mtl }); return createElement("canvas"); };
    mount(() => createElement(Probe, { mtl: "newmtl a" }), ({ rerender }) => {
      rerender(createElement(Probe, { mtl: "newmtl a" }));
      expect(seen.length).toBe(1);
      rerender(createElement(Probe, { mtl: "newmtl b" }));
      expect(seen.length).toBe(2);
    });
  });
});
