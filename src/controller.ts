import { clamp, dampedSpring, packRgba, parseColor, rotZXY, wrapAngle } from "./math.js";
import { applyOutlines, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { createStage } from "./stage.js";
import type { ColorInput, OutlineOptions, ShadowOptions, Stage, Vec2, Vec3, Volume } from "./types.js";

/** Euler orientation of a rendered sprite stack, in radians. */
export interface SpriteStackPose {
  yaw: number;
  pitch: number;
  roll: number;
}

/** Fine-grained pointer and keyboard interaction flags for a sprite-stack turntable. */
export interface InteractionOptions {
  /** Drag horizontally/vertically to orbit with soft release inertia (default `true`). */
  drag?: boolean;
  /** Subtle pitch/roll tilt toward the pointer while hovering (default `true`). */
  tilt?: boolean;
  /** Steer the key light toward the pointer while hovering (default `false`). */
  light?: boolean;
  /** Click (without dragging) to spring-explode slices apart (default `false`). */
  shatter?: boolean;
  /** Arrow keys to orbit and `R` to reset while focused (default `true`). */
  keyboard?: boolean;
}

/** High-level outline styling accepting any `ColorInput`. */
export interface OutlineConfig {
  color?: ColorInput;
  crease?: ColorInput;
  sliceRim?: ColorInput;
  creaseDepth?: number;
}

/** High-level projected ground shadow styling accepting any `ColorInput`. */
export interface ShadowConfig {
  near?: ColorInput;
  far?: ColorInput;
  offset?: Vec2;
  dither?: boolean;
  stride?: number;
}

export type OutlineProp = boolean | ColorInput | OutlineConfig;
export type ShadowProp = boolean | ShadowConfig;
export type SizeProp = number | [width: number, height: number];

/** Options for `createSpriteStack`. */
export interface SpriteStackOptions {
  /** Pre-decoded 3D `Volume` to display. */
  volume?: Volume | null;
  /** Logical art-pixel canvas size (square or `[width, height]`). Auto-fits the volume when omitted. */
  size?: SizeProp;
  /** Integer display scale multiplier applied once on blit (default `4`). */
  scale?: number;
  /** Vertical orthographic pitch squash in `(0.1..1]` (default `0.68`). */
  squash?: number;
  /** Vertical art-pixel spacing per Z slice (default `1`). */
  spacing?: number;
  /** Multiplicative slice separation for exploded views (default `1`). */
  spread?: number;
  /** Initial/controlled yaw rotation in radians (default `0.55`). */
  yaw?: number;
  /** Initial/controlled pitch rotation in radians (default `0`). */
  pitch?: number;
  /** Initial/controlled roll rotation in radians (default `0`). */
  roll?: number;
  /** Continuous yaw spin: `true` uses `0.5` rad/s, `false`/`0` disables, or pass rad/s. */
  autoSpin?: boolean | number;
  /** Enable pointer/keyboard controls. `true` enables drag, hover tilt, and keyboard arrows. */
  interactive?: boolean | InteractionOptions;
  /** Crisp 1px outer ink outline: boolean, color string/tuple/uint32, or config object (default `true`). */
  outline?: OutlineProp;
  /** Projected ground shadow: boolean or config object (default `true`). */
  shadow?: ShadowProp;
  /** Canvas clear color (default `"transparent"`). */
  background?: ColorInput;
  /** Key light direction `[x, y, z]` (default `[-0.52, -0.4, 0.75]`). */
  lightDir?: Vec3;
  /** Minimum `|detXY|` to keep using XY slices instead of switching planes mid-bank (default `0`). */
  planeHysteresis?: number;
  /** Suspend animation while preserving the current frame (default `false`). */
  paused?: boolean;
  /** Pause animation automatically while scrolled off-screen (default `true`). */
  pauseOffscreen?: boolean;
  /** Respect `prefers-reduced-motion: reduce` by disabling auto-spin, tilt, and shatter (default `true`). */
  reducedMotion?: boolean;
  /** Called when `yaw`, `pitch`, or `roll` changes during interaction or auto-spin. */
  onPoseChange?: (pose: SpriteStackPose) => void;
}

/** Imperative handle returned by `createSpriteStack`. */
export interface SpriteStackController {
  readonly stage: Stage;
  setVolume(volume: Volume | null): void;
  setPose(pose: Partial<SpriteStackPose>): void;
  getPose(): SpriteStackPose;
  update(options: Partial<SpriteStackOptions>): void;
  /** Trigger a damped spring burst separating slices vertically. */
  explode(strength?: number): void;
  /** Restore initial yaw, pitch, roll, spread, and clear velocity. */
  reset(): void;
  render(): void;
  toDataURL(type?: string): string;
  destroy(): void;
}

const DEFAULT_SPIN = 0.5;
const DEFAULT_LIGHT: Vec3 = [-0.52, -0.40, 0.75];

export function resolveAutoSpin(autoSpin: boolean | number | undefined): number {
  if (autoSpin === true) return DEFAULT_SPIN;
  if (typeof autoSpin === "number" && Number.isFinite(autoSpin)) return autoSpin;
  return 0;
}

export function resolveInteraction(interactive: boolean | InteractionOptions | undefined): Required<InteractionOptions> {
  if (!interactive) return { drag: false, tilt: false, light: false, shatter: false, keyboard: false };
  if (interactive === true) return { drag: true, tilt: true, light: false, shatter: false, keyboard: true };
  return {
    drag: interactive.drag ?? true,
    tilt: interactive.tilt ?? true,
    light: interactive.light ?? false,
    shatter: interactive.shatter ?? false,
    keyboard: interactive.keyboard ?? true,
  };
}

export function resolveOutline(outline: OutlineProp | undefined, isSpread: boolean): OutlineOptions | null {
  if (outline === false) return null;
  if (outline === undefined || outline === true) return { isSpread };
  if (typeof outline === "number" || typeof outline === "string" || Array.isArray(outline)) {
    return { outlineCol: parseColor(outline), isSpread };
  }
  return {
    outlineCol: outline.color !== undefined ? parseColor(outline.color) : undefined,
    creaseCol: outline.crease !== undefined ? parseColor(outline.crease) : undefined,
    sliceRimCol: outline.sliceRim !== undefined ? parseColor(outline.sliceRim) : undefined,
    creaseDepth: outline.creaseDepth,
    isSpread,
  };
}

export function resolveShadow(shadow: ShadowProp | undefined, bgPacked: number, originX: number, originY: number, squash: number): ShadowOptions | null {
  if (shadow === false) return null;
  const defNear = bgPacked === 0 ? packRgba(20, 24, 32, 68) : packRgba(196, 202, 212);
  const defFar = bgPacked === 0 ? packRgba(20, 24, 32, 34) : packRgba(222, 226, 234);
  if (shadow === undefined || shadow === true) {
    return { originX, originY, squash, nearCol: defNear, farCol: defFar };
  }
  return {
    originX,
    originY,
    squash,
    nearCol: shadow.near !== undefined ? parseColor(shadow.near) : defNear,
    farCol: shadow.far !== undefined ? parseColor(shadow.far) : defFar,
    shiftX: shadow.offset?.[0],
    shiftY: shadow.offset?.[1],
    dither: shadow.dither,
    stride: shadow.stride,
  };
}

function fitSize(vol: Volume | null | undefined, requested: SizeProp | undefined, squash: number, spacing: number, spread: number): [number, number] {
  if (typeof requested === "number") return [Math.max(8, Math.round(requested)), Math.max(8, Math.round(requested))];
  if (Array.isArray(requested)) return [Math.max(8, Math.round(requested[0])), Math.max(8, Math.round(requested[1]))];
  if (!vol) return [64, 64];
  const diag = Math.ceil(Math.hypot(vol.w, vol.l)) + 14;
  const h = Math.ceil(diag * 0.78 + vol.h * 1.15) + 12;
  // Tall, widely spaced or straight-down stacks need more: the base sits 30% of the height below
  // the middle, which leaves 70% above it. Spread stretches the 55% above its fixed point.
  const reach = (Math.hypot(vol.w, vol.l) * 0.5 + 1) * squash + vol.h * spacing * (0.7 + 0.55 * (Math.max(1, spread) - 1));
  const s = Math.max(32, diag, h, 2 * Math.ceil(reach + 3));
  return [s, s];
}

function prefersReducedMotion(): boolean {
  if (typeof globalThis.matchMedia !== "function") return false;
  return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Mount an interactive, zero-WebGL sprite-stack turntable onto a `<canvas>`.
 * Renders at 1x art pixels and blits once at integer scale with `imageSmoothingEnabled = false`.
 *
 * @example
 * const ctrl = createSpriteStack(canvas, { volume, scale: 6, interactive: true, autoSpin: true });
 * ctrl.explode();
 * ctrl.destroy();
 */
export function createSpriteStack(canvas: HTMLCanvasElement, initial: SpriteStackOptions = {}): SpriteStackController {
  let opts: SpriteStackOptions = { ...initial };
  let volume: Volume | null = initial.volume ?? null;
  const fit = () => fitSize(volume, opts.size, opts.squash ?? 0.68, opts.spacing ?? 1.0, opts.spread ?? 1.0);
  let [aw, ah] = fit();
  let scale = Math.max(1, Math.round(opts.scale ?? 4));
  let stage = createStage(aw, ah);

  let offCanvas: HTMLCanvasElement | null = null;
  let offCtx: CanvasRenderingContext2D | null = null;
  let offImg: ImageData | null = null;

  const ensureBuffers = () => {
    const [nw, nh] = fit();
    scale = Math.max(1, Math.round(opts.scale ?? 4));
    if (nw !== aw || nh !== ah) {
      aw = nw; ah = nh;
      stage = createStage(aw, ah);
      offCanvas = null; offCtx = null; offImg = null;
    }
    const dw = aw * scale, dh = ah * scale;
    if (canvas.width !== dw) canvas.width = dw;
    if (canvas.height !== dh) canvas.height = dh;
    if (!offCanvas && typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = aw; c.height = ah;
      const ctx = c.getContext("2d");
      if (ctx) {
        offCanvas = c;
        offCtx = ctx;
        offImg = ctx.createImageData(aw, ah);
      }
    }
  };

  let yaw = initial.yaw ?? 0.55;
  let pitch = initial.pitch ?? 0;
  let roll = initial.roll ?? 0;
  let emittedYaw = yaw, emittedPitch = pitch, emittedRoll = roll;
  let yawVel = 0;
  let hoverX = 0, hoverY = 0, hovering = false;
  let tiltPitch = 0, tiltRoll = 0;
  let lightDir: Vec3 = initial.lightDir ? [...initial.lightDir] : [...DEFAULT_LIGHT];
  let spreadOffset = 0, spreadVel = 0;

  let dragging = false;
  let pointerId = -1;
  let lastClientX = 0, lastClientY = 0;
  let lastMoveMs = 0;
  let dragDist = 0;
  let inView = true;
  let destroyed = false;
  let rafId = 0;
  let lastMs = 0;
  let dirty = true;

  const isReduced = () => (opts.reducedMotion ?? true) && prefersReducedMotion();

  const render = () => {
    ensureBuffers();
    const squash = opts.squash ?? 0.68;
    const spacing = opts.spacing ?? 1.0;
    const bg = opts.background !== undefined ? parseColor(opts.background) : 0;
    const totalSpread = Math.max(0.1, (opts.spread ?? 1.0) + spreadOffset);
    stage.clear(bg);
    if (volume) {
      const M = rotZXY(yaw, pitch + tiltPitch, roll + tiltRoll);
      const [px, py, pz] = volume.pivot;
      const bx = -(M[0] * px + M[1] * py + M[2] * pz);
      const by = -(M[3] * px + M[4] * py + M[5] * pz);
      const bz = -(M[6] * px + M[7] * py + M[8] * pz);
      const ox = aw * 0.5;
      const oy = ah * 0.5 + volume.h * spacing * 0.3;
      const light = makeLight(lightDir, squash);
      const inst = { vol: volume, M, bx, by, bz, partId: 1, sliceSpread: totalSpread, spreadZ0: volume.h * 0.45 };
      const shadowOpts = resolveShadow(opts.shadow, bg, ox, oy, squash);
      if (shadowOpts) drawProjectedShadow(stage, [inst], shadowOpts);
      drawVolumeInverse(stage, volume, inst, {
        originX: ox, originY: oy, squash, lift: spacing, light,
        planeHysteresis: opts.planeHysteresis ?? 0,
      });
      const outlineOpts = resolveOutline(opts.outline, totalSpread > 1.05);
      if (outlineOpts) applyOutlines(stage, outlineOpts);
    }
    const displayCtx = canvas.getContext("2d");
    if (displayCtx && offCanvas && offCtx && offImg) {
      offImg.data.set(new Uint8ClampedArray(stage.buf32.buffer, stage.buf32.byteOffset, stage.buf32.byteLength));
      offCtx.putImageData(offImg, 0, 0);
      displayCtx.clearRect(0, 0, canvas.width, canvas.height);
      displayCtx.imageSmoothingEnabled = false;
      displayCtx.drawImage(offCanvas, 0, 0, aw, ah, 0, 0, canvas.width, canvas.height);
    }
    dirty = false;
  };

  const needsLoop = () => {
    if (destroyed || opts.paused || !inView) return false;
    const ix = resolveInteraction(opts.interactive);
    const reduced = isReduced();
    const spin = !reduced && Math.abs(resolveAutoSpin(opts.autoSpin)) > 1e-4;
    const moving = Math.abs(yawVel) > 1e-3 || Math.abs(spreadOffset) > 1e-3 || Math.abs(spreadVel) > 1e-3;
    const tilting = hovering && ((ix.tilt && !reduced) || ix.light);
    const settlingTilt = Math.abs(tiltPitch) > 1e-4 || Math.abs(tiltRoll) > 1e-4;
    const baseLight = opts.lightDir ?? DEFAULT_LIGHT;
    const settlingLight = Math.abs(baseLight[0] - lightDir[0]) > 1e-3 || Math.abs(baseLight[1] - lightDir[1]) > 1e-3 || Math.abs(baseLight[2] - lightDir[2]) > 1e-3;
    return dirty || dragging || spin || moving || tilting || settlingTilt || settlingLight;
  };

  const schedule = () => {
    if (rafId || destroyed || typeof globalThis.requestAnimationFrame !== "function") return;
    if (!needsLoop()) return;
    lastMs = 0;
    rafId = globalThis.requestAnimationFrame(tick);
  };

  const tick = (nowMs: number) => {
    rafId = 0;
    if (destroyed) return;
    const dt = lastMs === 0 ? 1 / 60 : clamp((nowMs - lastMs) / 1000, 0.001, 0.05);
    lastMs = nowMs;
    const reduced = isReduced();
    const ix = resolveInteraction(opts.interactive);
    let changed = dirty;

    if (!dragging && !opts.paused) {
      const spin = reduced ? 0 : resolveAutoSpin(opts.autoSpin);
      if (Math.abs(spin) > 1e-4 && Math.abs(yawVel) < 0.1) {
        yaw = wrapAngle(yaw + spin * dt);
        changed = true;
      }
      if (Math.abs(yawVel) > 1e-3) {
        yaw = wrapAngle(yaw + yawVel * dt);
        yawVel *= Math.exp(-5.5 * dt);
        changed = true;
      } else {
        yawVel = 0;
      }
    }

    const targetTP = (hovering && !reduced && ix.tilt) ? -hoverY * 0.18 : 0;
    const targetTR = (hovering && !reduced && ix.tilt) ? hoverX * 0.18 : 0;
    const k = 1 - Math.exp(-10 * dt);
    if (Math.abs(targetTP - tiltPitch) > 1e-4 || Math.abs(targetTR - tiltRoll) > 1e-4) {
      tiltPitch += (targetTP - tiltPitch) * k;
      tiltRoll += (targetTR - tiltRoll) * k;
      changed = true;
    } else {
      tiltPitch = targetTP;
      tiltRoll = targetTR;
    }

    const baseLight = opts.lightDir ?? DEFAULT_LIGHT;
    const targetLx = (hovering && ix.light) ? -hoverX * 0.85 : baseLight[0];
    const targetLy = (hovering && ix.light) ? -hoverY * 0.85 : baseLight[1];
    if (Math.abs(targetLx - lightDir[0]) > 1e-3 || Math.abs(targetLy - lightDir[1]) > 1e-3 || Math.abs(baseLight[2] - lightDir[2]) > 1e-3) {
      lightDir = [lightDir[0] + (targetLx - lightDir[0]) * k, lightDir[1] + (targetLy - lightDir[1]) * k, baseLight[2]];
      changed = true;
    }

    if (Math.abs(spreadOffset) > 1e-3 || Math.abs(spreadVel) > 1e-3) {
      [spreadOffset, spreadVel] = dampedSpring(spreadOffset, spreadVel, 0, dt, 3.2, 0.42);
      if (spreadOffset < 0) { spreadOffset = 0; spreadVel = Math.abs(spreadVel) * 0.2; }
      changed = true;
    } else {
      spreadOffset = 0;
      spreadVel = 0;
    }

    if (changed) {
      render();
      if (opts.onPoseChange && (yaw !== emittedYaw || pitch !== emittedPitch || roll !== emittedRoll)) {
        emittedYaw = yaw;
        emittedPitch = pitch;
        emittedRoll = roll;
        opts.onPoseChange({ yaw, pitch, roll });
      }
    }
    if (needsLoop()) rafId = globalThis.requestAnimationFrame(tick);
  };

  let ownedTabIndex = false;
  const addedCanvasClass = !canvas.classList.contains("ply2d-canvas");
  if (addedCanvasClass) canvas.classList.add("ply2d-canvas");

  const syncDataAttrs = () => {
    const ix = resolveInteraction(opts.interactive);
    canvas.dataset.interactive = ix.drag ? "true" : "false";
    canvas.dataset.dragging = dragging ? "true" : "false";
    if (ix.keyboard) {
      if (!canvas.hasAttribute("tabindex")) {
        canvas.setAttribute("tabindex", "0");
        ownedTabIndex = true;
      }
    } else if (ownedTabIndex) {
      canvas.removeAttribute("tabindex");
      ownedTabIndex = false;
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    const ix = resolveInteraction(opts.interactive);
    if (!ix.drag || e.button !== 0) return;
    // The first finger keeps its drag, unless its release was lost, say because the canvas moved in the page.
    if (dragging && e.pointerId !== pointerId && (canvas.hasPointerCapture?.(pointerId) ?? true)) return;
    dragging = true;
    pointerId = e.pointerId;
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    dragDist = 0;
    yawVel = 0;
    canvas.setPointerCapture?.(pointerId);
    syncDataAttrs();
    schedule();
  };

  const onPointerMove = (e: PointerEvent) => {
    // A second finger neither steers nor tilts a model that the first one holds.
    if (dragging && e.pointerId !== pointerId) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      hoverX = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      hoverY = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      hovering = true;
    }
    if (dragging) {
      const dx = e.clientX - lastClientX;
      const dy = e.clientY - lastClientY;
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      dragDist += Math.hypot(dx, dy);
      const dYaw = dx * 0.012;
      yaw = wrapAngle(yaw + dYaw);
      yawVel = clamp(dYaw * 48, -12, 12);
      lastMoveMs = e.timeStamp;
      pitch = clamp(pitch + dy * 0.006, -0.55, 0.55);
      dirty = true;
    }
    schedule();
  };

  const onPointerUp = (e: PointerEvent) => {
    const ix = resolveInteraction(opts.interactive);
    const isClickRelease = e.type === "pointerup" && e.button === 0;
    if (dragging && e.pointerId === pointerId) {
      dragging = false;
      // Held still before letting go, or taken away by the browser: no motion left to fling with.
      if (e.type === "pointercancel" || e.timeStamp - lastMoveMs > 100) yawVel = 0;
      canvas.releasePointerCapture?.(pointerId);
      syncDataAttrs();
      if (isClickRelease && dragDist < 5 && ix.shatter && !isReduced()) spreadVel = 14;
      schedule();
    } else if (!ix.drag && isClickRelease && ix.shatter && !isReduced()) {
      spreadVel = 14;
      schedule();
    }
  };

  const onPointerLeave = (e: PointerEvent) => {
    if (dragging && e.pointerId !== pointerId) return;
    hovering = false;
    schedule();
  };

  const restore = () => {
    yaw = initial.yaw ?? 0.55;
    pitch = initial.pitch ?? 0;
    roll = initial.roll ?? 0;
    yawVel = 0;
    tiltPitch = 0;
    tiltRoll = 0;
    opts = { ...opts, spread: initial.spread };
    spreadOffset = 0;
    spreadVel = 0;
    dirty = true;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const ix = resolveInteraction(opts.interactive);
    if (!ix.keyboard || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowLeft") { yaw = wrapAngle(yaw - 0.25); dirty = true; e.preventDefault(); }
    else if (e.key === "ArrowRight") { yaw = wrapAngle(yaw + 0.25); dirty = true; e.preventDefault(); }
    else if (e.key === "ArrowUp") { pitch = clamp(pitch - 0.12, -0.55, 0.55); dirty = true; e.preventDefault(); }
    else if (e.key === "ArrowDown") { pitch = clamp(pitch + 0.12, -0.55, 0.55); dirty = true; e.preventDefault(); }
    else if (e.key === "r" || e.key === "R") {
      restore();
    }
    if (dirty) schedule();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("keydown", onKeyDown);

  let io: IntersectionObserver | null = null;
  const syncObserver = () => {
    const wanted = (opts.pauseOffscreen ?? true) && typeof globalThis.IntersectionObserver === "function";
    if (wanted && !io) {
      io = new globalThis.IntersectionObserver((entries) => {
        // Entries queue up oldest first, so only the last one says where the canvas is now.
        inView = entries[entries.length - 1]?.isIntersecting ?? inView;
        if (inView) schedule();
      });
      io.observe(canvas);
    } else if (!wanted && io) {
      io.disconnect();
      io = null;
      inView = true;
    }
  };

  syncObserver();
  syncDataAttrs();
  render();
  schedule();

  return {
    get stage() { return stage; },
    setVolume(next) {
      volume = next;
      dirty = true;
      render();
      schedule();
    },
    setPose(pose) {
      if (pose.yaw !== undefined) { yaw = pose.yaw; emittedYaw = yaw; }
      if (pose.pitch !== undefined) { pitch = pose.pitch; emittedPitch = pitch; }
      if (pose.roll !== undefined) { roll = pose.roll; emittedRoll = roll; }
      dirty = true;
      render();
    },
    getPose() {
      return { yaw, pitch, roll };
    },
    update(next) {
      opts = { ...opts, ...next };
      if (next.volume !== undefined) volume = next.volume ?? null;
      if (next.yaw !== undefined) { yaw = next.yaw; emittedYaw = yaw; }
      if (next.pitch !== undefined) { pitch = next.pitch; emittedPitch = pitch; }
      if (next.roll !== undefined) { roll = next.roll; emittedRoll = roll; }
      if (next.lightDir) lightDir = [...next.lightDir];
      syncObserver();
      syncDataAttrs();
      dirty = true;
      render();
      schedule();
    },
    explode(strength = 14) {
      if (isReduced()) return;
      spreadVel = strength;
      schedule();
    },
    reset() {
      restore();
      emittedYaw = yaw;
      emittedPitch = pitch;
      emittedRoll = roll;
      render();
    },
    render,
    toDataURL(type = "image/png") {
      return canvas.toDataURL(type);
    },
    destroy() {
      destroyed = true;
      if (rafId && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafId);
      }
      rafId = 0;
      io?.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("keydown", onKeyDown);
      delete canvas.dataset.interactive;
      delete canvas.dataset.dragging;
      if (ownedTabIndex) {
        canvas.removeAttribute("tabindex");
        ownedTabIndex = false;
      }
      if (addedCanvasClass) canvas.classList.remove("ply2d-canvas");
    },
  };
}
