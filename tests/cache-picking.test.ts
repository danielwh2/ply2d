import { expect, it } from "vitest";
import { createTurntableCache } from "../src/cache.js";
import { createVolume, packRgba } from "../src/index.js";
import { createScene } from "../src/scene.js";

it("picks each instance of a cached pose and clears its ID on the next frame", () => {
  const color = packRgba(90, 120, 230);
  const cache = createTurntableCache((stage, _angle, x, y) => {
    for (let dx = -1; dx <= 1; dx++) stage.setPixel(x + dx, y, color, 50, 128 | 7);
  }, { size: 8, outline: false });
  for (const mixed of [false, true]) {
    const scene = createScene(32, 32, { outline: false, shadows: false });
    if (mixed) scene.add({ id: "back", volume: createVolume(6, 6, 6).fillBox(0, 0, 0, 5, 5, 5, [220, 0, 0]).build() });
    scene.add({ id: "center", cache });
    scene.add({ id: "clipped", cache, x: -16 });
    scene.render();
    expect(scene.stage.buf32[16 * 32 + 16]).toBe(color);
    expect(scene.pick(16, 16)?.id).toBe("center");
    expect(scene.pick(0, 16)?.id).toBe("clipped");
    expect(scene.stage.pick(0, 16)?.sliceId).toBe(7);
    expect(scene.stage.pick(0, 16)?.depth).toBe(50);
    scene.remove("center");
    scene.remove("clipped");
    scene.render();
    expect(scene.pick(0, 16)).toBeNull();
    expect(scene.pick(16, 16)?.id).toBe(mixed ? "back" : undefined);
  }
});

it("does not pick an outline or a cached pixel hidden by a live surface", () => {
  const cache = createTurntableCache((stage, _angle, x, y) => {
    stage.setPixel(x, y, packRgba(20, 210, 20), -100, 128);
  }, { size: 8, outline: true });
  const scene = createScene(32, 32, { outline: false, shadows: false });
  scene.add({ id: "cached", cache });
  scene.render();
  expect(scene.pick(16, 16)?.id).toBe("cached");
  expect(scene.pick(15, 16)).toBeNull();
  scene.add({ id: "front", volume: createVolume(6, 6, 6).fillBox(0, 0, 0, 5, 5, 5, [220, 0, 0]).build() });
  scene.render();
  expect(scene.pick(16, 16)?.id).toBe("front");
});
