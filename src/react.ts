import {
  createElement,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CanvasHTMLAttributes,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  createSpriteStack,
  resolveInteraction,
  resolveOutline,
  resolveShadow,
  type InteractionOptions,
  type OutlineConfig,
  type OutlineProp,
  type ShadowConfig,
  type ShadowProp,
  type SizeProp,
  type SpriteStackController,
  type SpriteStackPose,
} from "./controller.js";
import {
  loadVolume,
  type LoadVolumeOptions,
  type VolumeFormat,
  type VolumeSource,
} from "./importers/load.js";
import { mul3, mulVec3, packRgba, parseColor, rotZXY } from "./math.js";
import { applyOutlines, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { composeHierarchy } from "./rig.js";
import {
  createLoop,
  createScene,
  type FixedLoop,
  type Scene,
  type SceneEntity,
} from "./scene.js";
import { createStage } from "./stage.js";
import type {
  ColorInput,
  Light,
  RgbaImage,
  RigPartMeta,
  RigPartState,
  ShadowInstance,
  Vec3,
  Volume,
} from "./types.js";

export type {
  ColorInput,
  InteractionOptions,
  LoadVolumeOptions,
  OutlineConfig,
  OutlineProp,
  ShadowConfig,
  ShadowProp,
  SizeProp,
  SpriteStackController,
  SpriteStackPose,
  VolumeFormat,
  VolumeSource,
};

export type VolumeLoadStatus = "idle" | "loading" | "ready" | "error";

/** Source accepted for an auxiliary sprite-stack map (normals, materials, or emissive). */
export type MapSource = string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;

/** Optional companion PNG/image maps for a horizontal slice strip. */
export interface SpriteStackMaps {
  normals?: MapSource;
  materials?: MapSource;
  emissive?: MapSource;
}

/** Extra importer options forwarded to `loadVolume` (e.g. `resolution`, `colors`, `fill`, `format`). */
export type SpriteStackImportOptions = Omit<
  LoadVolumeOptions,
  "signal" | "slices" | "normalsMap" | "materialsMap" | "emissiveMap"
>;

export interface UseSpriteVolumeResult {
  volume: Volume | null;
  status: VolumeLoadStatus;
  error: Error | null;
  /** Re-run loading for the current source. */
  reload: () => void;
}

const DEFAULT_LIGHT: Vec3 = [-0.52, -0.40, 0.75];
const DEFAULT_SCENE_BG = packRgba(244, 242, 236);

function isVolume(value: unknown): value is Volume {
  return !!value && typeof value === "object" && "voxId" in value && "sliceBounds" in value && "w" in value && "h" in value;
}

function normalizeSize(size: SizeProp): [number, number] {
  if (Array.isArray(size)) return [Math.max(8, Math.round(size[0])), Math.max(8, Math.round(size[1]))];
  const s = Math.max(8, Math.round(size));
  return [s, s];
}

const mapHashes = new WeakMap<object, number>();

/** Tells maps apart by content, so a map built inline on every render does not reload for ever. */
function mapKey(map: MapSource | undefined): string {
  if (!map || typeof map === "string" || map instanceof URL) return String(map ?? "");
  const data = "data" in map ? map.data : map;
  let hash = mapHashes.get(data);
  if (hash === undefined) {
    hash = 0;
    for (const b of data instanceof ArrayBuffer ? new Uint8Array(data) : data) hash = (Math.imul(hash, 31) + b) | 0;
    mapHashes.set(data, hash);
  }
  return `${"width" in map ? map.width : ""}:${data.byteLength}:${hash}`;
}

/**
 * Load a `Volume` from a PNG strip, `.stack.json` manifest, `.vox`, `.aseprite`, `.glb`, `.obj`,
 * binary buffer, or existing `Volume` with automatic `AbortController` cancellation.
 * Pre-decoded `Volume` instances resolve synchronously as `"ready"` on the first render.
 *
 * @example
 * const { volume, status } = useSpriteVolume("/sprites/car.vox");
 */
export function useSpriteVolume(
  source: VolumeSource | null | undefined,
  options?: Omit<LoadVolumeOptions, "signal">,
): UseSpriteVolumeResult {
  const direct = isVolume(source) ? source : null;
  // A `new URL(...)` in the props is a new object on every render, so go by its address.
  const src = source instanceof URL ? source.href : source;
  const [asyncState, setAsyncState] = useState<{ volume: Volume | null; status: VolumeLoadStatus; error: Error | null }>(() => ({
    volume: null,
    status: source && !direct ? "loading" : "idle",
    error: null,
  }));
  const [nonce, setNonce] = useState(0);
  const optsRef = useRef(options);
  optsRef.current = options;

  const optsKey = options
    ? JSON.stringify([
        options.format,
        options.slices,
        options.resolution,
        options.colors,
        options.axisUp,
        options.fill,
        options.normals,
        options.frame,
        options.includeHidden,
        options.modelIndex,
        options.name,
        options.mtl,
        options.defaultColor,
        mapKey(options.normalsMap),
        mapKey(options.materialsMap),
        mapKey(options.emissiveMap),
      ])
    : "";

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!src || direct) {
      setAsyncState((prev) => (prev.status === "idle" && prev.volume === null && prev.error === null ? prev : { volume: null, status: "idle", error: null }));
      return;
    }
    const ac = new AbortController();
    setAsyncState((prev) => ({ volume: prev.volume, status: "loading", error: null }));
    loadVolume(src, { ...optsRef.current, signal: ac.signal })
      .then((vol) => {
        if (ac.signal.aborted) return;
        setAsyncState({ volume: vol, status: "ready", error: null });
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        setAsyncState({ volume: null, status: "error", error: err instanceof Error ? err : new Error(String(err)) });
      });
    return () => ac.abort();
  }, [src, direct, optsKey, nonce]);

  if (direct) return { volume: direct, status: "ready", error: null, reload };
  if (!source) return { volume: null, status: "idle", error: null, reload };
  return { volume: asyncState.volume, status: asyncState.status, error: asyncState.error, reload };
}

/** Imperative ref handle exposed by `<SpriteStack />`. */
export interface SpriteStackHandle {
  readonly canvas: HTMLCanvasElement | null;
  readonly controller: SpriteStackController | null;
  getPose(): SpriteStackPose;
  setPose(pose: Partial<SpriteStackPose>): void;
  /** Trigger a damped spring burst separating slices vertically. */
  explode(strength?: number): void;
  /** Restore initial yaw, pitch, roll, spread, and clear velocity. */
  reset(): void;
  toDataURL(type?: string): string;
}

/** Props for `<SpriteStack />`. Mirrors `createSpriteStack` options with declarative loading. */
export interface SpriteStackProps
  extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "children" | "onError" | "onLoad"> {
  /** URL, binary buffer, `Blob`, `RgbaImage`, or pre-decoded `Volume`. */
  src?: VolumeSource | null;
  /** Required when `src` is a raw horizontal PNG slice strip without a `.stack.json` manifest. */
  slices?: number;
  /** Optional companion maps (`normals`, `materials`, `emissive`) for raw slice strips. */
  maps?: SpriteStackMaps;
  /** Extra importer options (e.g. `{ resolution: 40, colors: 32, fill: true, format: "glb" }`). */
  importOptions?: SpriteStackImportOptions;
  /** Controlled yaw rotation in radians. */
  yaw?: number;
  /** Controlled pitch rotation in radians. */
  pitch?: number;
  /** Controlled roll rotation in radians. */
  roll?: number;
  /** Uncontrolled initial yaw in radians (default `0.55`). */
  defaultYaw?: number;
  /** Uncontrolled initial pitch in radians (default `0`). */
  defaultPitch?: number;
  /** Uncontrolled initial roll in radians (default `0`). */
  defaultRoll?: number;
  /** Continuous yaw spin: `true` uses `0.5` rad/s, `false`/`0` disables, or pass rad/s. */
  autoSpin?: boolean | number;
  /** Enable pointer/keyboard controls. `true` enables drag, hover tilt, and keyboard arrows. */
  interactive?: boolean | InteractionOptions;
  /** Logical art-pixel canvas size (square or `[width, height]`). Auto-fits when omitted. */
  size?: SizeProp;
  /** Integer display scale multiplier applied once on blit (default `4`). */
  scale?: number;
  /** Vertical orthographic pitch squash in `(0.1..1]` (default `0.68`). */
  squash?: number;
  /** Vertical art-pixel spacing per Z slice (default `1`). */
  spacing?: number;
  /** Multiplicative slice separation for exploded views (default `1`). */
  spread?: number;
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
  /** Called after an async `src` resolves into a `Volume`. */
  onLoad?: (volume: Volume) => void;
  /** Called when loading or decoding `src` fails. */
  onError?: (error: Error) => void;
}

/**
 * Interactive zero-WebGL sprite-stack turntable rendered on a plain 2D `<canvas>`.
 * Accepts a slice strip, manifest, `.vox`, `.aseprite`, `.glb`, `.obj`, or pre-decoded `Volume`.
 *
 * @example
 * <SpriteStack src="/sprites/car_slices.png" slices={14} scale={6} interactive autoSpin />
 */
export const SpriteStack = /* @__PURE__ */ forwardRef<SpriteStackHandle, SpriteStackProps>(
  function SpriteStack(props, forwardedRef) {
    const {
      src,
      slices,
      maps,
      importOptions,
      yaw,
      pitch,
      roll,
      defaultYaw,
      defaultPitch,
      defaultRoll,
      autoSpin,
      interactive,
      size,
      scale,
      squash,
      spacing,
      spread,
      outline,
      shadow,
      background,
      lightDir,
      planeHysteresis,
      paused,
      pauseOffscreen,
      reducedMotion,
      onPoseChange,
      onLoad,
      onError,
      className,
      tabIndex,
      role,
      ...rest
    } = props;

    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const ctrlRef = useRef<SpriteStackController | null>(null);
    const onLoadRef = useRef(onLoad);
    const onErrorRef = useRef(onError);
    const onPoseRef = useRef(onPoseChange);
    onLoadRef.current = onLoad;
    onErrorRef.current = onError;
    onPoseRef.current = onPoseChange;
    const spreadRef = useRef(spread);
    spreadRef.current = spread;

    const isDirect = isVolume(src);
    const { volume, status, error } = useSpriteVolume(
      src,
      isDirect
        ? undefined
        : {
            ...importOptions,
            slices,
            normalsMap: maps?.normals,
            materialsMap: maps?.materials,
            emissiveMap: maps?.emissive,
          },
    );

    useEffect(() => {
      if (volume && !isDirect) onLoadRef.current?.(volume);
    }, [volume, isDirect]);

    useEffect(() => {
      if (error) onErrorRef.current?.(error);
    }, [error]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctrl = createSpriteStack(canvas, {
        volume,
        yaw: yaw ?? defaultYaw,
        pitch: pitch ?? defaultPitch,
        roll: roll ?? defaultRoll,
        autoSpin,
        interactive,
        size,
        scale,
        squash,
        spacing,
        get spread() { return spreadRef.current; }, // reset() goes back to the prop as it is now
        outline,
        shadow,
        background,
        lightDir,
        planeHysteresis,
        paused,
        pauseOffscreen,
        reducedMotion,
        onPoseChange: (p) => onPoseRef.current?.(p),
      });
      ctrlRef.current = ctrl;
      return () => {
        ctrl.destroy();
        ctrlRef.current = null;
      };
      // Mount controller once per canvas; subsequent prop changes flow through `ctrl.update`.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      ctrlRef.current?.update({
        volume,
        yaw,
        pitch,
        roll,
        autoSpin,
        interactive,
        size,
        scale,
        squash,
        spacing,
        spread,
        outline,
        shadow,
        background,
        lightDir,
        planeHysteresis,
        paused,
        pauseOffscreen,
        reducedMotion,
      });
    }, [
      volume, yaw, pitch, roll, autoSpin, interactive, size, scale, squash,
      spacing, spread, outline, shadow, background, lightDir, planeHysteresis,
      paused, pauseOffscreen, reducedMotion,
    ]);

    useImperativeHandle(forwardedRef, () => ({
      get canvas() { return canvasRef.current; },
      get controller() { return ctrlRef.current; },
      getPose: () => ctrlRef.current?.getPose() ?? { yaw: 0, pitch: 0, roll: 0 },
      setPose: (p) => ctrlRef.current?.setPose(p),
      explode: (s) => ctrlRef.current?.explode(s),
      reset: () => ctrlRef.current?.reset(),
      toDataURL: (t) => ctrlRef.current?.toDataURL(t) ?? "",
    }), []);

    const ix = resolveInteraction(interactive);
    return createElement("canvas", {
      ...rest,
      ref: canvasRef,
      className: className ? `ply2d-canvas ${className}` : "ply2d-canvas",
      role: role ?? "img",
      tabIndex: tabIndex ?? (ix.keyboard ? 0 : undefined),
      "data-status": status,
    });
  },
);

/** Per-frame pose overrides returned by `SpriteRig`'s `onFrame` callback without React re-renders. */
export interface SpriteRigFrameOverride {
  yaw?: number;
  pitch?: number;
  roll?: number;
  explode?: number;
  pose?: Record<string, RigPartState | undefined>;
}

/** Props for `<SpriteRig />`. Renders an articulated multi-part hierarchy on a 2D `<canvas>`. */
export interface SpriteRigProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "children"> {
  parts: RigPartMeta[];
  volumes: Record<string, Volume | undefined>;
  pose?: Record<string, RigPartState | undefined>;
  center?: Vec3;
  /** Radial part separation distance in art pixels (default `0`). */
  explode?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
  /** Logical art-pixel canvas size (square or `[width, height]`, default `96`). */
  size?: SizeProp;
  scale?: number;
  squash?: number;
  spacing?: number;
  outline?: OutlineProp;
  shadow?: ShadowProp;
  background?: ColorInput;
  lightDir?: Vec3;
  /** Prebuilt `Light` object; takes precedence over `lightDir`. */
  light?: Light;
  paused?: boolean;
  /** Optional animation callback returning per-part overrides without React re-renders. */
  onFrame?: (elapsed: number, dt: number) => SpriteRigFrameOverride | void;
}

/**
 * Multi-part articulated sprite-stack rig renderer with hierarchical transforms and optional
 * zero-re-render `onFrame` driving.
 *
 * @example
 * <SpriteRig parts={meta} volumes={vols} size={112} onFrame={(t) => ({ yaw: t * 0.6 })} />
 */
export const SpriteRig = /* @__PURE__ */ forwardRef<HTMLCanvasElement, SpriteRigProps>(
  function SpriteRig(props, forwardedRef) {
    const {
      parts, volumes, pose, center = [0, 0, 0], explode = 0,
      yaw = 0.55, pitch = 0, roll = 0,
      size = 96, scale = 4, squash = 0.68, spacing = 1,
      outline = true, shadow = true, background = 0, lightDir, light,
      paused = false, onFrame, className, role, ...rest
    } = props;

    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;
    const overrideRef = useRef<SpriteRigFrameOverride | void>(undefined);
    const scratchRef = useRef<{
      aw: number;
      ah: number;
      stage: ReturnType<typeof createStage>;
      off: HTMLCanvasElement | null;
      octx: CanvasRenderingContext2D | null;
      img: ImageData | null;
    } | null>(null);

    const setCanvasEl = useCallback((el: HTMLCanvasElement | null) => {
      canvasRef.current = el;
      if (typeof forwardedRef === "function") forwardedRef(el);
      else if (forwardedRef) forwardedRef.current = el;
    }, [forwardedRef]);

    const drawOnce = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const cur = propsRef.current;
      // The last onFrame pose stays on through re-renders and pauses.
      const override = cur.onFrame ? overrideRef.current : undefined;
      const [aw, ah] = normalizeSize(cur.size ?? 96);
      const sc = Math.max(1, Math.round(cur.scale ?? 4));
      if (canvas.width !== aw * sc) canvas.width = aw * sc;
      if (canvas.height !== ah * sc) canvas.height = ah * sc;
      let scBuf = scratchRef.current;
      if (!scBuf || scBuf.aw !== aw || scBuf.ah !== ah) {
        const off = typeof document !== "undefined" ? document.createElement("canvas") : null;
        if (off) { off.width = aw; off.height = ah; }
        const octx = off?.getContext("2d") ?? null;
        const img = octx ? octx.createImageData(aw, ah) : null;
        scBuf = { aw, ah, stage: createStage(aw, ah), off, octx, img };
        scratchRef.current = scBuf;
      }
      const { stage, off, octx, img } = scBuf;
      const sq = cur.squash ?? 0.68;
      const sp = cur.spacing ?? 1;
      const bg = cur.background !== undefined ? parseColor(cur.background) : 0;
      const activeExplode = override?.explode ?? cur.explode ?? 0;
      stage.clear(bg);
      const lit = cur.light ?? makeLight(cur.lightDir ?? DEFAULT_LIGHT, sq);
      const Mroot = rotZXY(override?.yaw ?? cur.yaw ?? 0.55, override?.pitch ?? cur.pitch ?? 0, override?.roll ?? cur.roll ?? 0);
      const xf = composeHierarchy(cur.parts, override?.pose ?? cur.pose ?? {}, cur.center ?? [0, 0, 0], activeExplode);
      const ox = aw * 0.5, oy = ah * 0.58;
      const shadowOpts = resolveShadow(cur.shadow, bg, ox, oy, sq);
      const shadows: ShadowInstance[] = [];
      const drawList: Array<{ vol: Volume; inst: { M: ReturnType<typeof rotZXY>; bx: number; by: number; bz: number; partId: number } }> = [];
      for (let i = 0; i < cur.parts.length; i++) {
        const p = cur.parts[i];
        const vol = cur.volumes[p.name];
        const tr = xf.get(p.name);
        if (!vol || !tr || !tr.visible) continue;
        const M = mul3(Mroot, tr.R);
        const [bx, by, bz] = mulVec3(Mroot, tr.base[0], tr.base[1], tr.base[2]);
        const inst = { M, bx, by, bz, partId: i + 1 };
        drawList.push({ vol, inst });
        if (shadowOpts) shadows.push({ vol, ...inst });
      }
      if (shadowOpts && shadows.length > 0) drawProjectedShadow(stage, shadows, shadowOpts);
      for (const item of drawList) {
        drawVolumeInverse(stage, item.vol, item.inst, { originX: ox, originY: oy, squash: sq, lift: sp, light: lit });
      }
      const outlineOpts = resolveOutline(cur.outline, activeExplode > 0.05);
      if (outlineOpts) applyOutlines(stage, outlineOpts);
      const ctx = canvas.getContext("2d");
      if (ctx && off && octx && img) {
        img.data.set(new Uint8ClampedArray(stage.buf32.buffer, stage.buf32.byteOffset, stage.buf32.byteLength));
        octx.putImageData(img, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(off, 0, 0, aw, ah, 0, 0, canvas.width, canvas.height);
      }
    }, []);

    const hasOnFrame = typeof onFrame === "function";
    useEffect(() => {
      if (!hasOnFrame || paused) return;
      let prevElapsed: number | null = null;
      const loop = createLoop(
        () => {},
        (_alpha, elapsed) => {
          // Screens faster than the 60 Hz step get frames in which no time has passed.
          if (elapsed === prevElapsed) return;
          const dt = elapsed - (prevElapsed ?? 0);
          prevElapsed = elapsed;
          overrideRef.current = propsRef.current.onFrame?.(elapsed, dt);
          drawOnce();
        },
      );
      loop.start();
      return () => loop.stop();
    }, [drawOnce, hasOnFrame, paused]);

    const [sizeW, sizeH] = normalizeSize(size);
    useEffect(() => {
      drawOnce();
    }, [drawOnce, parts, volumes, pose, center, explode, yaw, pitch, roll, sizeW, sizeH, scale, squash, spacing, outline, shadow, background, lightDir, light]);

    return createElement("canvas", {
      ...rest,
      ref: setCanvasEl,
      className: className ? `ply2d-canvas ${className}` : "ply2d-canvas",
      role: role ?? "img",
    });
  },
);

/** Imperative ref handle exposed by `<SpriteScene />`. */
export interface SpriteSceneHandle {
  readonly canvas: HTMLCanvasElement | null;
  readonly scene: Scene | null;
  readonly loop: FixedLoop | null;
}

/** Props for `<SpriteScene />`. Hosts a fixed-timestep 2.5D `Scene` with pixel-exact picking. */
export interface SpriteSceneProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "children"> {
  /** Logical art-pixel viewport (square or `[width, height]`, default `[320, 200]`). */
  size?: SizeProp;
  /** Integer display scale multiplier (default `3`). */
  scale?: number;
  squash?: number;
  spacing?: number;
  background?: ColorInput;
  outline?: OutlineProp;
  shadow?: boolean;
  lightDir?: Vec3;
  /** Prebuilt `Light` object; takes precedence over `lightDir`. */
  light?: Light;
  planeHysteresis?: number;
  /** Fixed simulation step in seconds (default `1 / 60`). */
  fixedDt?: number;
  paused?: boolean;
  onReady?: (scene: Scene) => void;
  onTick?: (dt: number, scene: Scene, elapsed: number) => void;
  onRender?: (scene: Scene, alpha: number, ctx: CanvasRenderingContext2D | null) => void;
  /** Fired on pointer down with the pixel-exact `SceneEntity` under the cursor, or `null`. */
  onPick?: (entity: SceneEntity | null, event: ReactPointerEvent<HTMLCanvasElement>) => void;
}

/**
 * Full 2.5D game viewport with quantized sub-pixel camera panning, fixed-timestep loop,
 * and pixel-exact entity picking on a plain 2D `<canvas>`.
 *
 * @example
 * <SpriteScene size={[320, 200]} scale={3} onReady={(s) => s.add({ id: "hero", volume })} />
 */
export const SpriteScene = /* @__PURE__ */ forwardRef<SpriteSceneHandle, SpriteSceneProps>(
  function SpriteScene(props, forwardedRef) {
    const {
      size = [320, 200],
      scale = 3,
      squash = 0.68,
      spacing = 1,
      background,
      outline,
      shadow = true,
      lightDir,
      light,
      planeHysteresis,
      fixedDt = 1 / 60,
      paused = false,
      onReady,
      onTick,
      onRender,
      onPick,
      onPointerDown,
      className,
      ...rest
    } = props;

    const [artWidth, artHeight] = normalizeSize(size);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const sceneRef = useRef<Scene | null>(null);
    const loopRef = useRef<FixedLoop | null>(null);
    const renderRef = useRef<((alpha: number) => void) | null>(null);
    /** Where the last frame put the art buffer, in canvas pixels. */
    const originRef = useRef<[number, number]>([0, 0]);
    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    const cbRef = useRef({ onReady, onTick, onRender, onPick });
    cbRef.current = { onReady, onTick, onRender, onPick };

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const sc = Math.max(1, Math.round(scale));
      const pad = 2;
      const outOpts = resolveOutline(outline, false);
      const scene = createScene(artWidth + pad * 2, artHeight + pad * 2, {
        background: background !== undefined ? parseColor(background) : DEFAULT_SCENE_BG,
        squash,
        lift: spacing,
        light: light ?? makeLight(lightDir ?? DEFAULT_LIGHT, squash),
        outline: outOpts !== null,
        outlineOpts: outOpts ?? undefined,
        shadows: shadow,
        planeHysteresis,
      });
      sceneRef.current = scene;
      canvas.width = artWidth * sc;
      canvas.height = artHeight * sc;

      const off = typeof document !== "undefined" ? document.createElement("canvas") : null;
      if (off) { off.width = scene.stage.aw; off.height = scene.stage.ah; }
      const octx = off?.getContext("2d") ?? null;
      const img = octx ? octx.createImageData(scene.stage.aw, scene.stage.ah) : null;

      cbRef.current.onReady?.(scene);

      const renderFrame = (alpha: number) => {
        const q = scene.render({ scale: sc });
        const dx = Math.round(-pad * sc + q.offsetX);
        const dy = Math.round(-pad * sc + q.offsetY);
        originRef.current = [dx, dy];
        const dctx = canvas.getContext("2d");
        if (dctx && off && octx && img) {
          img.data.set(new Uint8ClampedArray(scene.stage.buf32.buffer, scene.stage.buf32.byteOffset, scene.stage.buf32.byteLength));
          octx.putImageData(img, 0, 0);
          dctx.clearRect(0, 0, canvas.width, canvas.height);
          dctx.imageSmoothingEnabled = false;
          dctx.drawImage(
            off, 0, 0, scene.stage.aw, scene.stage.ah,
            dx,
            dy,
            scene.stage.aw * sc,
            scene.stage.ah * sc,
          );
        }
        cbRef.current.onRender?.(scene, alpha, dctx);
      };

      const loop = createLoop(
        (dt, elapsed) => cbRef.current.onTick?.(dt, scene, elapsed),
        (alpha) => renderFrame(alpha),
        { fixedDt },
      );
      loopRef.current = loop;
      renderRef.current = renderFrame;
      renderFrame(0);
      if (!paused) loop.start();

      return () => {
        loop.stop();
        loopRef.current = null;
        renderRef.current = null;
        sceneRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [artWidth, artHeight, scale, fixedDt]);

    useEffect(() => {
      const scene = sceneRef.current;
      if (!scene) return;
      scene.background = background !== undefined ? parseColor(background) : DEFAULT_SCENE_BG;
      const outOpts = resolveOutline(outline, false);
      scene.outline = outOpts !== null;
      scene.outlineOpts = outOpts ?? undefined;
      scene.shadows = shadow;
      scene.camera.squash = squash;
      scene.camera.lift = spacing;
      scene.light = light ?? makeLight(lightDir ?? DEFAULT_LIGHT, squash);
      scene.planeHysteresis = planeHysteresis ?? 0;
      if (pausedRef.current) renderRef.current?.(0);
    }, [background, outline, shadow, squash, spacing, light, lightDir, planeHysteresis]);

    useEffect(() => {
      if (paused) loopRef.current?.stop();
      else loopRef.current?.start();
    }, [paused]);

    useImperativeHandle(forwardedRef, () => ({
      get canvas() { return canvasRef.current; },
      get scene() { return sceneRef.current; },
      get loop() { return loopRef.current; },
    }), []);

    const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      onPointerDown?.(e);
      if (!cbRef.current.onPick || !canvasRef.current || !sceneRef.current) return;
      const rect = canvasRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const sc = Math.max(1, Math.round(scale));
      const ax = (((e.clientX - rect.left) / rect.width) * artWidth * sc - originRef.current[0]) / sc;
      const ay = (((e.clientY - rect.top) / rect.height) * artHeight * sc - originRef.current[1]) / sc;
      cbRef.current.onPick(sceneRef.current.pick(ax, ay), e);
    };

    return createElement("canvas", {
      ...rest,
      ref: canvasRef,
      onPointerDown: handlePointerDown,
      className: className ? `ply2d-canvas ${className}` : "ply2d-canvas",
    });
  },
);
