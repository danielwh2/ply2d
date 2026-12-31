export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Color3 = [number, number, number];
export type Color4 = [number, number, number, number];
/** Color accepted by high-level adapters: packed uint32 RGBA, CSS hex (`#rgb`, `#rrggbb`, `#rrggbbaa`, `"transparent"`), or RGB(A) tuple. */
export type ColorInput = number | string | Color3 | Color4;
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Axis = "x" | "y" | "z";
export type MaterialId = 0 | 1 | 2 | 3;

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface VolumeMeta {
  name?: string;
  w: number;
  l: number;
  h: number;
  offset?: Vec3;
  pivot?: Vec3;
}

export interface DecodeStripOptions {
  normals?: RgbaImage | null;
  materials?: RgbaImage | null;
  emissive?: RgbaImage | null;
  yOffset?: number;
  isAtlas?: boolean;
}

export interface SurfaceVoxels {
  count: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  vi: Int32Array;
}

export interface Volume {
  name: string;
  w: number;
  l: number;
  h: number;
  strideZ: number;
  occCount: number;
  palCount: number;
  palRgb: Uint8Array;
  offset: Vec3;
  pivot: Vec3;
  voxId: Uint16Array | Int32Array;
  vPal: Uint8Array | Uint16Array | Uint32Array;
  vNorm: Int8Array | null;
  vMeta: Uint8Array | null;
  hasSpec: boolean;
  hasEmi: boolean;
  sliceBounds: Int16Array;
  sliceNonEmpty: Uint8Array;
  boundsXZ: Int16Array;
  nonEmptyXZ: Uint8Array;
  boundsYZ: Int16Array;
  nonEmptyYZ: Uint8Array;
  _celLut: Uint32Array | null;
  _celAmb: number;
  _celEmi: number;
  _lazyOcc: Uint8Array | null;
  _lazyRgb: Uint8Array | null;
  _lazyNorm: Float32Array | null;
  _lazyMat: Uint8Array | null;
  _lazyEmi: Uint8Array | null;
  _lazySurf: SurfaceVoxels | null;
  readonly surf: SurfaceVoxels;
  readonly occ: Uint8Array;
  readonly rgb: Uint8Array;
  readonly norm: Float32Array;
  readonly mat: Uint8Array;
  readonly emi: Uint8Array;
}

export interface StagePickResult {
  partId: number;
  /** Slice that was hit while the volume was spread, counted modulo 128. Always 0 without spread. */
  sliceId: number;
  rawId: number;
  depth: number;
  emissive: boolean;
  x: number;
  y: number;
}

export interface CompositeStageOptions {
  /**
   * Raw ID (`partId << 7`) written for every visible source pixel in place of its own. Cells that already carry it are
   * depth-tested even with `depthTest: false`, so an actor composited part by part sorts against itself.
   */
  selfId?: number;
  /** Write visible solid source depths/IDs back into the destination stage. */
  writeDepth?: boolean;
  /** Mask out source pixels occluded by closer destination pixels before copying. */
  depthTest?: boolean;
  /** Scale factor applied when mapping destination pixels into source buffer (default 1). */
  scale?: number;
}

export interface Stage {
  aw: number;
  ah: number;
  buf32: Uint32Array;
  zBuf: Float32Array;
  idBuf: Uint16Array;
  shBuf: Uint8Array;
  emiBuf: Uint8Array;
  dirtyX0: number;
  dirtyY0: number;
  dirtyX1: number;
  dirtyY1: number;
  _dirtyAll: boolean;
  markDirty(x0: number, y0: number, x1: number, y1: number): void;
  clear(bgCol?: number): void;
  clearFull(bgCol?: number): void;
  setPixel(x: number, y: number, col: number, depth: number, rawId?: number, emissive?: number): boolean;
  pick(x: number, y: number): StagePickResult | null;
}

export interface Light {
  lx: number;
  ly: number;
  lz: number;
  hx: number;
  hy: number;
  hz: number;
  sinE: number;
  cosE: number;
  ambient: number;
  emissiveBoost: number;
}

export type ShadeVoxelFn = (
  r8: number,
  g8: number,
  b8: number,
  wnx: number,
  wny: number,
  wnz: number,
  matId: number,
  isEmi: number,
  light: Light,
) => number;

export interface DrawInstance {
  M: Mat3;
  bx: number;
  by: number;
  bz: number;
  partId?: number;
  sliceSpread?: number;
  spreadZ0?: number;
  swayX?: number;
  swayY?: number;
  swayPow?: number;
}

export interface ShadowInstance extends DrawInstance {
  vol: Volume;
}

export interface DrawContext {
  originX: number;
  originY: number;
  squash?: number;
  lift?: number;
  light: Light;
  shadeFn?: ShadeVoxelFn;
  /** Minimum |detXY| threshold to keep using XY slices instead of switching planes mid-bank (0 disables preference). */
  planeHysteresis?: number;
}

export interface ShadowOptions {
  originX: number;
  originY: number;
  squash?: number;
  shiftX?: number;
  shiftY?: number;
  nearCol?: number;
  farCol?: number;
  dither?: boolean;
  /** Override surface voxel sampling stride (use 1 to preserve thin 1-voxel wings). */
  stride?: number;
}

export interface OutlineOptions {
  outlineCol?: number;
  creaseCol?: number;
  sliceRimCol?: number;
  creaseDepth?: number;
  isSpread?: boolean;
}

export interface SpanSprite {
  runCount: number;
  runs: Int16Array | Int32Array;
  px: Uint32Array;
  dz: Float32Array;
  /** 1 for an outline pixel added by a turntable cache, which is drawn but not pickable. */
  outline?: Uint8Array;
  minDx: number;
  minDy: number;
  maxDx: number;
  maxDy: number;
}

export interface TurntableCacheOptions {
  steps?: number;
  size?: number;
  anchorX?: number;
  anchorY?: number;
  outline?: boolean;
  outlineOpts?: OutlineOptions;
}

export interface TurntableCache {
  steps: number;
  get(angleRad: number): SpanSprite;
  clear(): void;
  stats(): { hits: number; misses: number; steps: number };
}

export interface RigPartMeta extends VolumeMeta {
  name: string;
  parent?: string | null;
  axis?: Axis | null;
  initialAngle?: number;
  offset: Vec3;
  pivot: Vec3;
}

export interface RigPartState {
  angleDeg?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  dx?: number;
  dy?: number;
  dz?: number;
  visible?: boolean;
}

export interface RigTransform {
  R: Mat3;
  t: Vec3;
  base: Vec3;
  visible: boolean;
}

export interface RigAtlasMeta {
  atlas?: {
    parts?: Record<string, { y: number; w: number; l: number; h: number }>;
  };
}

export interface AtlasImages {
  slices: RgbaImage;
  normals?: RgbaImage | null;
  materials?: RgbaImage | null;
  emissive?: RgbaImage | null;
}

export interface LimbIK2Options {
  nomYaw?: number | null;
  maxYawDelta?: number;
  coxaLen?: number;
  kneeUp?: boolean;
}

export interface LimbIK2Result {
  yaw: number;
  femurPitch: number;
  tibiaPitch: number;
  femurOrigin: Vec3;
  knee: Vec3;
  /** Solved end-effector world position after clamping to [minReach, maxReach] (audit this for rendered foot slide). */
  ankle: Vec3;
  reachRatio: number;
  clamped: boolean;
}

export interface LimbIK3Options {
  nomYaw?: number | null;
  maxYawDelta?: number;
  tarsusPitchNear?: number;
  tarsusPitchFar?: number;
}

export interface LimbIK3Result {
  yaw: number;
  femurPitch: number;
  tibiaPitch: number;
  tarsusPitch: number;
  knee: Vec3;
  ankle: Vec3;
  reachRatio: number;
  clamped: boolean;
}

export interface GaitLegSpec {
  stanceLocal: Vec2;
  localYaw?: number;
  hip?: Vec3;
  L1?: number;
  L2?: number;
  L3?: number;
}

export interface GaitOptions {
  groups?: number[][] | null;
  stepDur?: number;
  stepHeight?: number;
  strideThresh?: number;
  stagger?: number;
  lead?: number;
  flare?: number;
  groundZ?: (x: number, y: number) => number;
  /** Swing arc curve: "smooth" uses C1 smootherstep peel/glide/stomp (zero velocity kink); "power" matches legacy sin^0.78. */
  swingCurve?: "smooth" | "power";
}

export interface GaitStepEvent {
  tLand: number;
  leg: number;
  x: number;
  y: number;
  z: number;
}

export interface GaitController {
  reset(bx: number, by: number, turn: number, stanceScale?: number): void;
  step(
    t: number,
    input: { bx: number; by: number; turn: number; vx?: number; vy?: number; angV?: number; walkMode?: number; stanceScale?: number },
  ): { fx: Float64Array; fy: Float64Array; fz: Float64Array; active: Uint8Array };
  idealFoot(li: number, bx: number, by: number, turn: number, stanceScale?: number): Vec2;
  fx: Float64Array;
  fy: Float64Array;
  fz: Float64Array;
  active: Uint8Array;
  /** Every footfall since `reset()`, oldest first. In a long run, empty it with `stepEvents.length = 0` once read. */
  stepEvents: GaitStepEvent[];
}

export interface GaitAuditFrame {
  legs: Array<{
    reachRatio: number;
    yaw: number;
    foot: Vec3;
    ankle?: Vec3;
    active: boolean;
  }>;
}

export interface GaitAudit {
  maxReach: number;
  minClearanceDeg: number;
  maxStanceSlide: number;
  maxRenderedSlide: number;
}

export interface RotorcraftState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alt: number;
  vz: number;
  turn: number;
  turnV: number;
  pitch: number;
  pitchV: number;
  roll: number;
  rollV: number;
}

export interface FlexibleProp {
  x: number;
  y: number;
  flex: number;
  freq?: number;
  zeta?: number;
  bx?: number;
  vbx?: number;
  by?: number;
  vby?: number;
}

export interface VfxStripSpec {
  frames: number;
  fw: number;
  fh: number;
  anchor?: Vec2;
}

export interface VfxStrip {
  frames: number;
  fw: number;
  fh: number;
  ax: number;
  ay: number;
  list: Array<{ px32: Uint32Array; occ: Uint8Array }>;
}

export interface KinematicsAudit {
  maxSpeed: number;
  maxAccel: number;
  maxTurnRateDeg: number;
  maxPitchRateDeg: number;
  maxRollRateDeg: number;
}

export interface EncodedStrip {
  slices: RgbaImage;
  normals?: RgbaImage;
  materials?: RgbaImage;
  emissive?: RgbaImage;
  manifest: SpriteStackManifest;
}

export interface SpriteStackManifest {
  format: "ply2d-stack/1";
  name: string;
  size: Vec3;
  slices: number;
  pivot: Vec3;
  offset: Vec3;
  voxels: number;
  colors: number;
  files?: {
    slices: string;
    normals?: string;
    materials?: string;
    emissive?: string;
    sheet?: string;
  };
}

export interface MeshTriangle {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  ca?: Color3;
  cb?: Color3;
  cc?: Color3;
  uva?: Vec2;
  uvb?: Vec2;
  uvc?: Vec2;
  color: Color3;
  material: MaterialId;
  emissive: boolean;
  texture?: RgbaImage | null;
  /** MASK cutoff and per-vertex alpha, including the material factor. */
  alphaMask?: { cutoff: number; a: number; b: number; c: number };
}

export interface MeshData {
  name: string;
  triangles: MeshTriangle[];
}
