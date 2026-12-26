import type { Axis, ColorInput, Mat3, MaterialId, Vec3 } from "./types.js";

export const MAT_MATTE: MaterialId = 0;
export const MAT_SATIN: MaterialId = 1;
export const MAT_CHROME: MaterialId = 2;
export const MAT_GLASS: MaterialId = 3;

export const BAYER4 = new Uint8Array([
   0,  8,  2, 10,
  12,  4, 14,  6,
   3, 11,  1,  9,
  15,  7, 13,  5,
]);

export const clamp = (x: number, lo = 0, hi = 1): number => (x < lo ? lo : x > hi ? hi : x);
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
export const smoothstep = (x: number): number => {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
};
export const smootherstep = (x: number): number => {
  const u = clamp(x);
  return u * u * u * (u * (u * 6 - 15) + 10);
};

export const packRgba = (r: number, g: number, b: number, a = 255): number =>
  (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;

export const unpackRgba = (packed: number): [number, number, number, number] => [
  packed & 255,
  (packed >>> 8) & 255,
  (packed >>> 16) & 255,
  (packed >>> 24) & 255,
];

/**
 * Convert a `ColorInput` (packed uint32 RGBA, CSS hex string, `"transparent"`, or RGB/RGBA tuple)
 * into a packed little-endian uint32 RGBA value suitable for `Stage.buf32`.
 */
export function parseColor(input: ColorInput): number {
  if (typeof input === "number") return input >>> 0;
  if (Array.isArray(input)) {
    return packRgba(input[0], input[1], input[2], input.length >= 4 ? input[3] : 255);
  }
  const s = input.trim().toLowerCase();
  if (s === "transparent" || s === "none" || s === "") return 0;
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) {
      throw new RangeError(`Invalid color "${input}" (expected packed uint32, #rgb/#rrggbb/#rrggbbaa, "transparent", or [r, g, b, a?])`);
    }
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
      if ([r, g, b, a].every(Number.isFinite)) return packRgba(r, g, b, a);
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      if ([r, g, b, a].every(Number.isFinite)) return packRgba(r, g, b, a);
    }
  }
  throw new RangeError(`Invalid color "${input}" (expected packed uint32, #rgb/#rrggbb/#rrggbbaa, "transparent", or [r, g, b, a?])`);
}

export function wrapAngle(a: number): number {
  // Stepping by 2π takes forever on a huge angle and never ends on an infinite one.
  if (!(Math.abs(a) < 1e4)) a %= Math.PI * 2;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function wrapAngleDiff(target: number, cur: number): number {
  return cur + wrapAngle(target - cur);
}

export function dampedSpring(x: number, v: number, target: number, dt: number, freq: number, zeta: number): [number, number] {
  const w = 2 * Math.PI * freq;
  // One step this long would overshoot further every time (below about 22 fps at 3.2 Hz), so take shorter ones.
  const k = w * dt;
  if (k > 0 && k < Infinity && k * (k + 4 * zeta) >= 4) {
    const n = Math.min(1000, Math.ceil(k * (1 + 2 * zeta)));
    for (let i = 0; i < n; i++) [x, v] = dampedSpring(x, v, target, dt / n, freq, zeta);
    return [x, v];
  }
  const a = w * w * (target - x) - 2 * zeta * w * v;
  const vn = v + a * dt;
  return [x + vn * dt, vn];
}

export function rotAxis(axis: Axis | string, rad: number): Mat3 {
  const c = Math.cos(rad), s = Math.sin(rad);
  if (axis === "x") return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === "y") return [c, 0, s, 0, 1, 0, -s, 0, c];
  if (axis === "z") return [c, -s, 0, s, c, 0, 0, 0, 1];
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

export function rotXYZ(rx: number, ry: number, rz: number): Mat3 {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy,     cy * sx,                cy * cx,
  ];
}

export function rotZXY(turn: number, pitch: number, roll: number): Mat3 {
  const ct = Math.cos(turn), st = Math.sin(turn);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  return [
    ct * cr - st * sp * sr, -st * cp, ct * sr + st * sp * cr,
    st * cr + ct * sp * sr,  ct * cp, st * sr - ct * sp * cr,
    -cp * sr,                sp,      cp * cr,
  ];
}

export const rotMatrix = rotZXY;

export function mul3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function mulVec3(m: Mat3, x: number, y: number, z: number): Vec3 {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z,
  ];
}
