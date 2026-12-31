import { blitCachedSprite } from "./cache.js";
import { clamp, dampedSpring, packRgba, rotZXY } from "./math.js";
import { applyOutlines, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { createStage } from "./stage.js";
import type {
  Light,
  OutlineOptions,
  ShadowInstance,
  SpanSprite,
  Stage,
  TurntableCache,
  Vec2,
  Volume,
} from "./types.js";

export interface CameraBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface CameraOptions {
  x?: number;
  y?: number;
  squash?: number;
  lift?: number;
  followFreq?: number;
  followZeta?: number;
  bounds?: CameraBounds | null;
}

export interface Camera2D {
  x: number;
  y: number;
  vx: number;
  vy: number;
  squash: number;
  lift: number;
  sinE: number;
  cosE: number;
  bounds: CameraBounds | null;
  /** Integer-locked world origin and sub-pixel remainder for jitter-free art-pixel panning. */
  quantizedOrigin(aw: number, ah: number, scale: number): { originX: number; originY: number; offsetX: number; offsetY: number };
  project(wx: number, wy: number, wz: number, aw: number, ah: number): { x: number; y: number; depth: number };
  unproject(sx: number, sy: number, wz: number, aw: number, ah: number): Vec2;
  depthOf(wy: number, wz: number): number;
  follow(targetX: number, targetY: number, dt: number): void;
  snap(targetX: number, targetY: number): void;
}

export function createCamera({
  x = 0,
  y = 0,
  squash = 0.68,
  lift = 1.0,
  followFreq = 3.2,
  followZeta = 0.92,
  bounds = null,
}: CameraOptions = {}): Camera2D {
  let curSquash = squash;
  const elevation = () => Math.asin(clamp(curSquash, 0.2, 1.0));

  const cam: Camera2D = {
    x, y, vx: 0, vy: 0, lift, bounds,
    sinE: Math.sin(elevation()),
    cosE: Math.cos(elevation()),
    get squash() { return curSquash; },
    set squash(v) {
      curSquash = v;
      cam.sinE = Math.sin(elevation());
      cam.cosE = Math.cos(elevation());
    },
    quantizedOrigin(aw, ah, scale) {
      const sy = cam.y * cam.squash;
      const ix = Math.floor(cam.x);
      const iy = Math.floor(sy);
      return {
        originX: Math.floor(aw * 0.5) - ix,
        originY: Math.floor(ah * 0.5) - iy,
        offsetX: -(cam.x - ix) * scale,
        offsetY: -(sy - iy) * scale,
      };
    },
    project(wx, wy, wz, aw, ah) {
      return {
        x: aw * 0.5 + (wx - cam.x),
        y: ah * 0.5 + (wy - cam.y) * cam.squash - wz * cam.lift,
        depth: wy * cam.cosE + wz * cam.sinE,
      };
    },
    unproject(sx, sy, wz, aw, ah) {
      const wx = sx - aw * 0.5 + cam.x;
      const wy = (sy - ah * 0.5 + wz * cam.lift) / cam.squash + cam.y;
      return [wx, wy];
    },
    depthOf(wy, wz) {
      return wy * cam.cosE + wz * cam.sinE;
    },
    follow(targetX, targetY, dt) {
      [cam.x, cam.vx] = dampedSpring(cam.x, cam.vx, targetX, dt, followFreq, followZeta);
      [cam.y, cam.vy] = dampedSpring(cam.y, cam.vy, targetY, dt, followFreq, followZeta);
      if (cam.bounds) {
        const bx = clamp(cam.x, cam.bounds.minX, cam.bounds.maxX);
        const by = clamp(cam.y, cam.bounds.minY, cam.bounds.maxY);
        if (bx !== cam.x) { cam.x = bx; cam.vx = 0; }
        if (by !== cam.y) { cam.y = by; cam.vy = 0; }
      }
    },
    snap(targetX, targetY) {
      cam.x = cam.bounds ? clamp(targetX, cam.bounds.minX, cam.bounds.maxX) : targetX;
      cam.y = cam.bounds ? clamp(targetY, cam.bounds.minY, cam.bounds.maxY) : targetY;
      cam.vx = 0;
      cam.vy = 0;
    },
  };
  return cam;
}

export interface SceneEntityInput {
  id: string;
  volume?: Volume;
  cache?: TurntableCache;
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
  radius?: number;
  /** Ground shadow of a live entity. A `cache` holds its own: call `drawProjectedShadow` in its `renderFn`. */
  shadow?: boolean;
  visible?: boolean;
  swayX?: number;
  swayY?: number;
  sliceSpread?: number;
  data?: Record<string, unknown>;
}

export interface SceneEntity {
  id: string;
  /**
   * Part ID that `stage.idBuf` holds where the entity is drawn live, for pixel-exact picking (1..510).
   * Entities added while all of those are taken share 511, and `scene.pick` finds them only while they
   * are drawn from a `cache`.
   */
  pickId: number;
  volume?: Volume;
  cache?: TurntableCache;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  radius: number;
  shadow: boolean;
  visible: boolean;
  swayX: number;
  swayY: number;
  sliceSpread: number;
  data: Record<string, unknown>;
}

interface DrawnSprite {
  entity: SceneEntity;
  sprite: SpanSprite;
  x: number;
  y: number;
  depth: number;
}

/** Relative depth of a cached sprite at a pixel from its anchor, or null where it is transparent. */
function spriteDepthAt({ runCount, runs, dz, minDx, maxDx, minDy, maxDy }: SpanSprite, dx: number, dy: number): number | null {
  if (dx < minDx || dx > maxDx || dy < minDy || dy > maxDy) return null;
  for (let r = 0, off = 0; r < runCount; r++) {
    const x0 = runs[r * 3 + 1], len = runs[r * 3 + 2];
    if (runs[r * 3] === dy && dx >= x0 && dx < x0 + len) return dz[off + dx - x0];
    off += len;
  }
  return null;
}

function spriteOutlineAt({ runCount, runs, outline, minDx, maxDx, minDy, maxDy }: SpanSprite, dx: number, dy: number): boolean {
  if (!outline || dx < minDx || dx > maxDx || dy < minDy || dy > maxDy) return false;
  for (let r = 0, off = 0; r < runCount; r++) {
    const x0 = runs[r * 3 + 1], len = runs[r * 3 + 2];
    if (runs[r * 3] === dy && dx >= x0 && dx < x0 + len) return outline[off + dx - x0] === 1;
    off += len;
  }
  return false;
}

export interface SceneOptions {
  background?: number;
  squash?: number;
  lift?: number;
  light?: Light;
  outline?: boolean;
  outlineOpts?: OutlineOptions;
  shadows?: boolean;
  planeHysteresis?: number;
}

export interface Scene {
  stage: Stage;
  camera: Camera2D;
  light: Light;
  background: number;
  outline: boolean;
  outlineOpts?: OutlineOptions;
  shadows: boolean;
  planeHysteresis: number;
  add(input: SceneEntityInput): SceneEntity;
  remove(id: string): boolean;
  get(id: string): SceneEntity | undefined;
  list(): SceneEntity[];
  clear(): void;
  pick(artX: number, artY: number): SceneEntity | null;
  render(opts?: { scale?: number; onBeforeEntities?: (stage: Stage, originX: number, originY: number) => void; onAfterOutlines?: (stage: Stage, originX: number, originY: number) => void }): { offsetX: number; offsetY: number; originX: number; originY: number };
  resize(aw: number, ah: number): void;
}

/** Pick ID of every entity past the 510th, never handed back by `pick`. The outline needs some ID there. */
const SHARED_PICK_ID = 511;

/** Whether anything inside the dirty rect wrote depth. Colour-only blits dirty the stage without it. */
function hasDepth({ zBuf, aw, _dirtyAll, dirtyX0, dirtyY0, dirtyX1, dirtyY1 }: Stage) {
  const written = (z: number) => z > -1e9;
  if (_dirtyAll) return zBuf.some(written);
  for (let y = dirtyY0; y <= dirtyY1; y++) {
    if (zBuf.subarray(y * aw + dirtyX0, y * aw + dirtyX1 + 1).some(written)) return true;
  }
  return false;
}

export function createScene(aw: number, ah: number, opts: SceneOptions = {}): Scene {
  const squash = opts.squash ?? 0.68;
  const lift = opts.lift ?? 1.0;
  let stage = createStage(aw, ah);
  const camera = createCamera({ squash, lift });
  const light = opts.light ?? makeLight([-0.52, -0.40, 0.75], squash);
  const entities = new Map<string, SceneEntity>();
  const byPickId = new Map<number, SceneEntity>();
  let nextPickId = 1;
  // Cached sprites leave no IDs behind, which keeps their blit fast. pick() looks them up here instead.
  let drawnSprites: DrawnSprite[] = [];
  let spritesHaveDepth = false;

  const allocPickId = (): number => {
    for (let tries = 0; tries < SHARED_PICK_ID - 1; tries++) {
      const candidate = nextPickId;
      nextPickId = nextPickId >= SHARED_PICK_ID - 1 ? 1 : nextPickId + 1;
      if (!byPickId.has(candidate)) return candidate;
    }
    return SHARED_PICK_ID;
  };

  const pickSprite = (x: number, y: number): SceneEntity | null => {
    const i = y * stage.aw + x, z = stage.zBuf[i];
    // A sprite with depth clears the ID below it, and one without depth lies below all that has some.
    if (spritesHaveDepth ? stage.idBuf[i] !== 0 : z > -1e8) return null;
    // Replay the blits at this pixel: rounding to the float32 depth buffer decides between equal depths.
    let top: SceneEntity | null = null, topZ = -1e9;
    for (const s of drawnSprites) {
      const dz = spriteDepthAt(s.sprite, x - s.x, y - s.y);
      if (dz === null || (spritesHaveDepth && !(s.depth + dz > topZ))) continue;
      // An outline still occludes what is behind it, but is not pickable itself, as for live volumes.
      top = spriteOutlineAt(s.sprite, x - s.x, y - s.y) ? null : s.entity;
      topZ = Math.fround(s.depth + dz);
    }
    return spritesHaveDepth && topZ !== z ? null : top;
  };

  const scene: Scene = {
    get stage() { return stage; },
    set stage(s: Stage) { stage = s; drawnSprites = []; },
    camera,
    light,
    background: opts.background ?? packRgba(244, 242, 236),
    outline: opts.outline ?? true,
    outlineOpts: opts.outlineOpts,
    shadows: opts.shadows ?? true,
    planeHysteresis: opts.planeHysteresis ?? 0,
    add(input) {
      if (entities.has(input.id)) {
        scene.remove(input.id);
      }
      const pickId = allocPickId();
      const defaultR = input.volume ? Math.max(input.volume.w, input.volume.l) * 0.5 : 8;
      const entity: SceneEntity = {
        id: input.id,
        pickId,
        volume: input.volume,
        cache: input.cache,
        x: input.x ?? 0,
        y: input.y ?? 0,
        z: input.z ?? 0,
        yaw: input.yaw ?? 0,
        pitch: input.pitch ?? 0,
        roll: input.roll ?? 0,
        radius: input.radius ?? defaultR,
        shadow: input.shadow ?? true,
        visible: input.visible ?? true,
        swayX: input.swayX ?? 0,
        swayY: input.swayY ?? 0,
        sliceSpread: input.sliceSpread ?? 1,
        data: input.data ? { ...input.data } : {},
      };
      entities.set(entity.id, entity);
      if (pickId !== SHARED_PICK_ID) byPickId.set(pickId, entity);
      return entity;
    },
    remove(id) {
      const e = entities.get(id);
      if (!e) return false;
      entities.delete(id);
      if (byPickId.get(e.pickId) === e) byPickId.delete(e.pickId);
      return true;
    },
    get(id) { return entities.get(id); },
    list() { return Array.from(entities.values()); },
    clear() {
      entities.clear();
      byPickId.clear();
      nextPickId = 1;
    },
    pick(artX, artY) {
      const x = Math.floor(artX), y = Math.floor(artY);
      if (!(x >= 0 && y >= 0 && x < stage.aw && y < stage.ah)) return null;
      const sprite = pickSprite(x, y);
      if (sprite) return entities.get(sprite.id) === sprite ? sprite : null;
      const hit = stage.pick(x, y);
      return (hit && byPickId.get(hit.partId)) ?? null;
    },
    render({ scale = 1, onBeforeEntities, onAfterOutlines } = {}) {
      const q = camera.quantizedOrigin(stage.aw, stage.ah, scale);
      stage.clear(scene.background);
      if (onBeforeEntities) onBeforeEntities(stage, q.originX, q.originY);
      // Terrain drawn above has depth of its own, which can hide a sprite.
      const hasTerrain = hasDepth(stage);

      const shadowList: ShadowInstance[] = [];
      const liveList: Array<{ entity: SceneEntity; vol: Volume; M: ReturnType<typeof rotZXY>; bx: number; by: number; bz: number }> = [];
      const cachedList: SceneEntity[] = [];

      for (const e of entities.values()) {
        if (!e.visible) continue;
        // Without a volume the cache is all there is to draw, in whatever pose.
        if (e.cache && (!e.volume || (Math.abs(e.pitch) < 1e-4 && Math.abs(e.roll) < 1e-4 && e.sliceSpread <= 1.01 && e.sliceSpread >= 0.95 && Math.abs(e.swayX) < 0.02 && Math.abs(e.swayY) < 0.02))) {
          cachedList.push(e);
          continue;
        }
        if (!e.volume) continue;
        const M = rotZXY(e.yaw, e.pitch, e.roll);
        const [px, py, pz] = e.volume.pivot;
        const bx = e.x - (M[0] * px + M[1] * py + M[2] * pz);
        const by = e.y - (M[3] * px + M[4] * py + M[5] * pz);
        const bz = e.z - (M[6] * px + M[7] * py + M[8] * pz);
        liveList.push({ entity: e, vol: e.volume, M, bx, by, bz });
        if (scene.shadows && e.shadow) {
          shadowList.push({ vol: e.volume, M, bx, by, bz, swayX: e.swayX, swayY: e.swayY, sliceSpread: e.sliceSpread });
        }
      }

      if (shadowList.length > 0) {
        drawProjectedShadow(stage, shadowList, { originX: q.originX, originY: q.originY, squash: camera.squash });
      }
      const drawCtx = {
        originX: q.originX,
        originY: q.originY,
        squash: camera.squash,
        lift: camera.lift,
        light: scene.light.sinE === camera.sinE && scene.light.cosE === camera.cosE
          ? scene.light
          : { ...scene.light, sinE: camera.sinE, cosE: camera.cosE },
        planeHysteresis: scene.planeHysteresis,
      };
      for (const item of liveList) {
        drawVolumeInverse(stage, item.vol, {
          M: item.M, bx: item.bx, by: item.by, bz: item.bz,
          partId: item.entity.pickId,
          swayX: item.entity.swayX,
          swayY: item.entity.swayY,
          sliceSpread: item.entity.sliceSpread,
        }, drawCtx);
      }
      if (scene.outline) applyOutlines(stage, scene.outlineOpts);

      drawnSprites = [];
      spritesHaveDepth = hasTerrain || liveList.length > 0;
      if (cachedList.length > 0) {
        cachedList.sort((a, b) => camera.depthOf(a.y, a.z) - camera.depthOf(b.y, b.z));
        for (const e of cachedList) {
          if (!e.cache) continue;
          const sp = e.cache.get(e.yaw);
          const x = Math.round(q.originX + e.x);
          const y = Math.round(q.originY + e.y * camera.squash - e.z * camera.lift);
          const depth = camera.depthOf(e.y, e.z);
          blitCachedSprite(stage, sp, x, y, depth, { ignoreZ: !spritesHaveDepth });
          drawnSprites.push({ entity: e, sprite: sp, x, y, depth });
        }
      }
      if (onAfterOutlines) onAfterOutlines(stage, q.originX, q.originY);
      return q;
    },
    resize(newAw, newAh) {
      if (newAw === stage.aw && newAh === stage.ah) return;
      stage = createStage(newAw, newAh);
      drawnSprites = [];
    },
  };
  return scene;
}

/**
 * Push overlapping orthographic bodies apart in 2D screen space (prevents actors at different
 * heights from appearing to pass through each other).
 */
export function resolveOverlaps2D(
  bodies: Array<{ x: number; y: number; radius: number; fixed?: boolean }>,
  { squash = 0.68, iterations = 2, padding = 0 }: { squash?: number; iterations?: number; padding?: number } = {},
): number {
  let contacts = 0;
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        if (a.fixed && b.fixed) continue;
        const dx = b.x - a.x;
        const dy = (b.y - a.y) * squash;
        const minD = a.radius + b.radius + padding;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD) continue;
        contacts++;
        const d = Math.sqrt(d2);
        // Bodies on the same point have no direction to part in, so part them along x.
        const push = d > 0 ? (minD - d) / d : 0;
        const px = d > 0 ? dx * push : minD;
        const py = (dy * push) / squash;
        if (a.fixed) {
          b.x += px; b.y += py;
        } else if (b.fixed) {
          a.x -= px; a.y -= py;
        } else {
          a.x -= px * 0.5; a.y -= py * 0.5;
          b.x += px * 0.5; b.y += py * 0.5;
        }
      }
    }
  }
  return contacts;
}

export interface FixedLoop {
  readonly running: boolean;
  start(): void;
  stop(): void;
  step(dt: number): void;
}

/**
 * Fixed-timestep game loop (`requestAnimationFrame`) with accumulator clamping so tab switches
 * never produce giant physics jumps.
 */
export function createLoop(
  onTick: (dt: number, elapsed: number) => void,
  onRender: (alpha: number, elapsed: number) => void,
  { fixedDt = 1 / 60, maxFrameDt = 0.1 }: { fixedDt?: number; maxFrameDt?: number } = {},
): FixedLoop {
  if (!(fixedDt > 1e-6)) throw new RangeError(`createLoop fixedDt must be a positive number of seconds, got ${fixedDt}`);
  let rafId = 0;
  let running = false;
  let lastMs = 0;
  let accum = 0;
  let elapsed = 0;
  // Bumped by every stop(), so a frame can tell that a callback stopped (or restarted) the loop.
  let run = 0;

  const advance = (frameDt: number) => {
    accum += clamp(frameDt, 0, maxFrameDt);
    const current = run;
    while (accum >= fixedDt - 1e-9) {
      elapsed += fixedDt;
      accum -= fixedDt;
      onTick(fixedDt, elapsed);
      if (run !== current) {
        accum = Math.max(0, accum) % fixedDt;
        break;
      }
    }
    onRender(clamp(accum / fixedDt, 0, 1), elapsed);
  };

  const frame = (nowMs: number) => {
    if (!running) return;
    const dt = lastMs === 0 ? fixedDt : (nowMs - lastMs) / 1000;
    lastMs = nowMs;
    const current = run;
    advance(dt);
    if (run !== current) return;
    rafId = globalThis.requestAnimationFrame(frame);
  };

  return {
    get running() { return running; },
    start() {
      if (running || typeof globalThis.requestAnimationFrame !== "function") return;
      running = true;
      lastMs = 0;
      rafId = globalThis.requestAnimationFrame(frame);
    },
    stop() {
      if (!running) return;
      running = false;
      run++;
      if (typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafId);
      }
      rafId = 0;
    },
    step(dt: number) {
      advance(dt);
    },
  };
}
