import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

// Runs the page's own script against a stand-in 2D context, so its state and controls can be checked without a browser.
function open(file: string, names: string) {
  const html = fs.readFileSync(file, "utf8");
  const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  const alpha = { value: 255 };
  const ctx: any = new Proxy({}, {
    get: (t: any, k) => k in t ? t[k]
      : k === "getImageData" ? (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(alpha.value) })
        : k === "createImageData" ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })
          : () => ({ addColorStop() {} }),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("<script>"));
  const page = new Function(`${script}\nreturn { ${names} };`)();
  const held = new Set<number>();
  const stage = document.getElementById("stage")!;
  Object.assign(stage, { setPointerCapture: (id: number) => held.add(id), hasPointerCapture: (id: number) => held.has(id) });
  const pointer = (type: string, pointerId: number, clientX: number, clientY = 0) =>
    stage.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { pointerId, clientX, clientY }));
  return { ...page, alpha, pointer };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("viewer.html", () => {
  const viewer = () => open("skills/sprite-stacking/scripts/viewer.html", "state, keys, drive, extractVolumeFromImage, loadFile, addPropFile, updateDrive, drawFrame");
  const text = (id: string) => document.getElementById(id)!.textContent;

  it("uses the same alpha cutoff as the engine", () => {
    const v = viewer();
    const solid = () => v.extractVolumeFromImage({ width: 8, height: 4 }, 2).occ.reduce((a: number, b: number) => a + b);
    v.alpha.value = 127;
    expect(solid()).toBe(0);
    v.alpha.value = 128;
    expect(solid()).toBe(32);
  });

  it("takes whole slice counts only", () => {
    const v = viewer();
    const input = document.getElementById("slicesInput") as HTMLInputElement;
    for (const [typed, want] of [["2.5", 3], ["9999", 256], ["-4", 1]] as const) {
      input.value = typed;
      input.dispatchEvent(new Event("change"));
      expect([v.state.slices, input.value]).toEqual([want, String(want)]);
    }
  });

  it("never shows 360 degrees, and shows the angle the drive toy steers to", () => {
    const v = viewer();
    v.state.angle = 359.7;
    v.drawFrame();
    expect(text("readout")).toMatch(/^0°/);
    v.drive.heading = Math.PI;
    v.updateDrive(0);
    expect(text("angleOut")).toBe("90°");
  });

  it("ignores a second pointer, browser shortcuts, and keys held while the window loses focus", () => {
    const v = viewer();
    v.state.angle = 0;
    v.pointer("pointerdown", 1, 0);
    v.pointer("pointerdown", 2, 500);
    v.pointer("pointermove", 2, 900);
    v.pointer("pointerup", 2, 900);
    v.pointer("pointermove", 1, 100);
    expect(v.state.angle).toBeCloseTo(60);

    v.state.mode = "play";
    const press = (init: object) => window.document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", bubbles: true, ...init }));
    press({ metaKey: true });
    expect(v.keys.down).toBe(false);
    press({});
    expect(v.keys.down).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(v.keys.down).toBe(false);
  });

  it("frees the blob URL of every file it opens, and guesses a prop's slices only from square ones", async () => {
    const v = viewer();
    const live = new Set<string>();
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => { live.add("blob:x"); return "blob:x"; });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => { live.delete(String(u)); });
    vi.stubGlobal("Image", class { width = 140; height = 22; onload = () => {}; set src(_: string) { queueMicrotask(() => this.onload()); } });
    v.state.slices = 10;
    await v.loadFile({ name: "a.png" });
    await v.addPropFile({ name: "b.png" });
    expect(live.size).toBe(0);
    expect(v.state.userProps[0].vol).toMatchObject({ w: 14, h: 22, n: 10 });
  });
});

describe("rig_viewer.html", () => {
  it("changes the view over the whole pitch range, and keeps yaw in range on a long drag", () => {
    const v = open("skills/sprite-stacking/scripts/rig_viewer.html", "state");
    v.state.yaw = 0;
    v.pointer("pointerdown", 1, 0);
    v.pointer("pointerdown", 2, 0);
    v.pointer("pointermove", 1, -2000, -2000);
    expect(v.state.yaw).toBeCloseTo(-20);
    const slider = document.getElementById("pitchRange") as HTMLInputElement;
    expect(v.state.pitch).toBe(Number(slider.min));
    expect(Math.sin((v.state.pitch * Math.PI) / 180)).toBeGreaterThan(0.22);
  });
});
