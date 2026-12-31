import { expect, it } from "vitest";
import { bakeSpanSprite, blitCachedSprite, createTurntableCache } from "../src/cache.js";
import { createStage, createVolume, packRgba } from "../src/index.js";
import { createScene } from "../src/scene.js";

it("picks each instance of a cached pose and forgets it on the next frame", () => {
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
    // Cached sprites leave no IDs in the stage; scene.pick finds them from the drawn sprites.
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

it("keeps colour-only cached pixels pickable and lets an outline hide the cached sprite behind it", () => {
  for (const depth of [5, -2e8]) {
    const flat = createTurntableCache((stage, _angle, x, y) => {
      for (let dx = -2; dx <= 2; dx++) stage.setPixel(x + dx, y, packRgba(20, 210, 20), depth, 0);
    }, { size: 16, outline: false });
    const scene = createScene(32, 32, { outline: false, shadows: false });
    scene.add({ id: "flat", cache: flat });
    scene.render();
    expect(scene.pick(16, 16)?.id).toBe("flat");
    expect(scene.pick(18, 16)?.id).toBe("flat");
  }
  const cache = createTurntableCache((stage, _angle, x, y) => {
    for (let dx = -3; dx <= 3; dx++) stage.setPixel(x + dx, y, packRgba(20, 210, 20), 0, 128);
  }, { size: 16, outline: true });
  const scene = createScene(32, 32, { outline: false, shadows: false });
  scene.add({ id: "back", cache });
  scene.add({ id: "front", cache, y: -2 });
  scene.render();
  // Row 15 is the front sprite's outline drawn over the back sprite's outline.
  expect(scene.stage.buf32[15 * 32 + 16]).toBe(packRgba(22, 26, 32));
  expect(scene.pick(16, 15)).toBeNull();
  expect(scene.pick(16, 16)?.id).toBe("back");
});

it("does not pick an outline painted over an opaque shadow", () => {
  const cache = createTurntableCache((stage, _angle, x, y) => {
    stage.setPixel(x - 1, y, packRgba(90, 90, 90), -1e9, 0);
    stage.setPixel(x, y, packRgba(20, 210, 20), 1, 128);
  }, { size: 8 });
  const scene = createScene(32, 32, { outline: false, shadows: false });
  scene.add({ id: "cached", cache });
  scene.render();
  expect(scene.pick(16, 16)?.id).toBe("cached");
  expect(scene.pick(15, 16)).toBeNull();
});

it("marks the dirty rect when blitting a cached sprite with ignoreZ, so it can be baked again", () => {
  const color = packRgba(90, 120, 230);
  const cache = createTurntableCache((stage, _angle, x, y) => {
    stage.setPixel(x, y, color, 50, 128 | 7);
  }, { size: 8, outline: false });
  const stage = createStage(16, 16);
  stage.clear(0);
  blitCachedSprite(stage, cache.get(0), 8, 8, 0, { ignoreZ: true });
  expect(stage.buf32[8 * 16 + 8]).toBe(color);
  const baked = bakeSpanSprite(stage, 8, 8);
  expect(baked.runCount).toBe(1);
  expect(baked.px[0]).toBe(color);
});

it("keeps cached sprites in paint order after a colour-only blit under them", () => {
  const sprite = (color: number) => createTurntableCache((stage, _angle, x, y) => {
    stage.setPixel(x, y, color, 50, 128 | 7);
  }, { size: 8, outline: false });
  const first = sprite(packRgba(200, 40, 40));
  const second = sprite(packRgba(40, 200, 40));
  const scene = createScene(32, 32, { outline: false, shadows: false });
  scene.add({ id: "first", cache: first });
  scene.add({ id: "second", cache: second });
  scene.render({ onBeforeEntities: (stage) => blitCachedSprite(stage, first.get(0), 1, 1, 0, { ignoreZ: true }) });
  expect(scene.pick(16, 16)?.id).toBe("second");
});
