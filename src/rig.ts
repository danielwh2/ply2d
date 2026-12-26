import { clamp, dampedSpring, mix, mul3, mulVec3, rotAxis, rotXYZ, smootherstep, smoothstep, wrapAngle, wrapAngleDiff } from "./math.js";
import type {
  FlexibleProp,
  GaitAudit,
  GaitAuditFrame,
  GaitController,
  GaitLegSpec,
  GaitOptions,
  GaitStepEvent,
  KinematicsAudit,
  LimbIK2Options,
  LimbIK2Result,
  LimbIK3Options,
  LimbIK3Result,
  Mat3,
  RigPartMeta,
  RigPartState,
  RigTransform,
  RotorcraftState,
  Vec2,
  Vec3,
} from "./types.js";

/**
 * Recursively resolve parent -> child world rotation matrices and offsets for a rig's parts.
 */
export function composeHierarchy(
  parts: RigPartMeta[],
  stateByName: Record<string, RigPartState | undefined> = {},
  center: Vec3 = [0, 0, 0],
  explode = 0,
): Map<string, RigTransform> {
  const [rcx, rcy, rcz] = center;
  const byName = new Map(parts.map((p) => [p.name, p]));
  const resolved = new Map<string, RigTransform>();
  const visiting = new Set<string>();

  function solve(p: RigPartMeta): RigTransform {
    const cached = resolved.get(p.name);
    if (cached) return cached;
    if (visiting.has(p.name)) {
      return { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], base: [0, 0, 0], visible: true };
    }
    visiting.add(p.name);
    const st = stateByName[p.name] || {};
    const visSelf = st.visible !== undefined ? !!st.visible : true;
    const deg = st.angleDeg !== undefined ? st.angleDeg : (p.initialAngle || 0);
    let Rloc: Mat3 = p.axis ? rotAxis(p.axis, (deg * Math.PI) / 180) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (st.rx || st.ry || st.rz) {
      Rloc = mul3(Rloc, rotXYZ(st.rx || 0, st.ry || 0, st.rz || 0));
    }

    const [px, py, pz] = p.pivot;
    const rp = mulVec3(Rloc, px, py, pz);
    const midX = p.offset[0] + p.w * 0.5;
    const midY = p.offset[1] + p.l * 0.5;
    const midZ = p.offset[2] + p.h * 0.5;
    const tloc: Vec3 = [
      px - rp[0] + (st.dx || 0) + (midX - rcx) * explode * 0.55,
      py - rp[1] + (st.dy || 0) + (midY - rcy) * explode * 0.55,
      pz - rp[2] + (st.dz || 0) + midZ * explode * 0.65,
    ];

    let R = Rloc, t = tloc, vis = visSelf;
    const parentMeta = p.parent ? byName.get(p.parent) : undefined;
    if (parentMeta) {
      const par = solve(parentMeta);
      vis = vis && par.visible;
      R = mul3(par.R, Rloc);
      const rt = mulVec3(par.R, tloc[0], tloc[1], tloc[2]);
      t = [rt[0] + par.t[0], rt[1] + par.t[1], rt[2] + par.t[2]];
    }
    const ro = mulVec3(R, p.offset[0], p.offset[1], p.offset[2]);
    const base: Vec3 = [ro[0] + t[0] - rcx, ro[1] + t[1] - rcy, ro[2] + t[2] - rcz];
    const res: RigTransform = { R, t, base, visible: vis };
    resolved.set(p.name, res);
    visiting.delete(p.name);
    return res;
  }

  for (const p of parts) solve(p);
  return resolved;
}

/** Pitch from `a` to `b` in the limb's vertical plane; past vertical when `b` lies back toward the hip. */
function pitchInPlane(a: Vec3, b: Vec3, cy: number, sy: number): number {
  return Math.atan2(b[2] - a[2], (b[0] - a[0]) * cy + (b[1] - a[1]) * sy);
}

/**
 * Exact 2-bone analytical limb IK (coxa yaw + femur/tibia pitch) with sector clamping.
 */
export function solveLimbIK2(
  hip: Vec3,
  foot: Vec3,
  L1: number,
  L2: number,
  { nomYaw = null, maxYawDelta = 0.58, coxaLen = 0.0, kneeUp = true }: LimbIK2Options = {},
): LimbIK2Result {
  const dx = foot[0] - hip[0], dy = foot[1] - hip[1], dz = foot[2] - hip[2];
  let yaw = Math.atan2(dy, dx);
  let clamped = false;
  if (nomYaw != null) {
    const delta = wrapAngle(yaw - nomYaw);
    if (Math.abs(delta) > maxYawDelta) {
      yaw = nomYaw + clamp(delta, -maxYawDelta, maxYawDelta);
      clamped = true;
    }
  }
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const rawHoriz = Math.hypot(dx, dy);
  const horiz = Math.max(0.5, rawHoriz - coxaLen);
  if (rawHoriz - coxaLen < 0.5) clamped = true; // under the hip, or inside the coxa
  const rawDist = Math.hypot(horiz, dz);
  const maxReach = L1 + L2 - 0.4;
  const minReach = Math.max(1.0, Math.abs(L1 - L2) + 0.4);
  const dist = clamp(rawDist, minReach, maxReach);
  const phi = Math.atan2(dz, horiz);
  const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const femurPitch = kneeUp ? phi + Math.acos(cosA) : phi - Math.acos(cosA);

  const femX = hip[0] + cy * coxaLen, femY = hip[1] + sy * coxaLen, femZ = hip[2];
  const knee: Vec3 = [
    femX + cy * L1 * Math.cos(femurPitch),
    femY + sy * L1 * Math.cos(femurPitch),
    femZ + L1 * Math.sin(femurPitch),
  ];
  const ankle: Vec3 = [
    femX + cy * dist * Math.cos(phi),
    femY + sy * dist * Math.cos(phi),
    femZ + dist * Math.sin(phi),
  ];
  const tibiaPitch = pitchInPlane(knee, ankle, cy, sy);
  return {
    yaw,
    femurPitch,
    tibiaPitch,
    femurOrigin: [femX, femY, femZ],
    knee,
    ankle,
    reachRatio: rawDist / (L1 + L2),
    clamped: clamped || rawDist > maxReach || rawDist < minReach,
  };
}

/**
 * Exact 3-segment biological arachnid/insect IK (femur, patella-tibia, steep tarsus tip).
 */
export function solveLimbIK3(
  hip: Vec3,
  foot: Vec3,
  L1: number,
  L2: number,
  L3: number,
  { nomYaw = null, maxYawDelta = 0.24, tarsusPitchNear = -1.14, tarsusPitchFar = -0.68 }: LimbIK3Options = {},
): LimbIK3Result {
  const dx = foot[0] - hip[0], dy = foot[1] - hip[1], dz = foot[2] - hip[2];
  let yaw = Math.atan2(dy, dx);
  let clamped = false;
  if (nomYaw != null) {
    const delta = wrapAngle(yaw - nomYaw);
    if (Math.abs(delta) > maxYawDelta) {
      yaw = nomYaw + clamp(delta, -maxYawDelta, maxYawDelta);
      clamped = true;
    }
  }
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const rawHoriz = Math.hypot(dx, dy);
  const horiz = Math.max(1.0, rawHoriz);
  const rawDist = Math.hypot(horiz, dz);
  const reachRatio = rawDist / (L1 + L2 + L3);
  const tarsusPitch = mix(tarsusPitchNear, tarsusPitchFar, clamp((reachRatio - 0.65) / 0.30, 0, 1));
  const rawAr = horiz - L3 * Math.cos(tarsusPitch);
  const ar = Math.max(1.0, rawAr);
  if (rawHoriz < 1 || rawAr < 1) clamped = true; // too close under the hip for the tarsus
  const az = dz - L3 * Math.sin(tarsusPitch);

  const rawAnkleDist = Math.hypot(ar, az);
  const dist = clamp(rawAnkleDist, Math.max(1.0, Math.abs(L1 - L2) + 0.4), L1 + L2 - 0.5);
  if (dist !== rawAnkleDist) clamped = true;
  const phi = Math.atan2(az, ar);
  const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const femurPitch = phi + Math.acos(cosA);

  const knee: Vec3 = [
    hip[0] + cy * L1 * Math.cos(femurPitch),
    hip[1] + sy * L1 * Math.cos(femurPitch),
    hip[2] + L1 * Math.sin(femurPitch),
  ];
  const ankle: Vec3 = [
    hip[0] + cy * dist * Math.cos(phi),
    hip[1] + sy * dist * Math.cos(phi),
    hip[2] + dist * Math.sin(phi),
  ];
  const tibiaPitch = pitchInPlane(knee, ankle, cy, sy);
  return { yaw, femurPitch, tibiaPitch, tarsusPitch, knee, ankle, reachRatio, clamped };
}

/** Elephant-style lateral-sequence quadruped gait (`RL -> FL -> RR -> FR` for `[FL, FR, RL, RR]`). */
export const GAIT_LATERAL_QUADRUPED: number[][] = [[2], [0], [3], [1]];

function smoothSwingArc(u: number): number {
  if (u < 0.32) return smootherstep(u / 0.32);
  if (u > 0.68) return 1 - smootherstep((u - 0.68) / 0.32);
  return 1;
}

/** Two groups that alternate down each side and across it: a tripod gait for six legs. */
function alternatingGroups(legs: GaitLegSpec[]): number[][] {
  const groups: number[][] = [[], []];
  for (const side of [0, 1]) {
    legs
      .map((leg, li) => ({ li, x: leg.stanceLocal[0], y: leg.stanceLocal[1] }))
      .filter((leg) => (leg.x < 0 ? 0 : 1) === side)
      .sort((a, b) => a.y - b.y)
      .forEach((leg, rank) => groups[(rank + side) % 2].push(leg.li));
  }
  return groups.filter((g) => g.length > 0);
}

/**
 * Deterministic world-space foot-locked multi-legged gait scheduler.
 * Defaults to a C1 `smootherstep` peel-glide-stomp arc with zero lift/land velocity kink.
 */
export function createGaitController(
  legs: GaitLegSpec[],
  {
    groups = null,
    stepDur = 0.13,
    stepHeight = 8.0,
    strideThresh = 5.4,
    stagger = 0.019,
    lead = 0.08,
    flare = 2.4,
    groundZ = () => 0,
    swingCurve = "smooth",
  }: GaitOptions = {},
): GaitController {
  const n = legs.length;
  const gaitGroups = groups || (
    n === 8 ? [[4, 1, 6, 3], [0, 5, 2, 7]]
      : n === 4 ? [[0, 3], [1, 2]]
        : n === 2 ? [[0], [1]]
          : alternatingGroups(legs)
  );
  const fx = new Float64Array(n), fy = new Float64Array(n), fz = new Float64Array(n);
  const active = new Uint8Array(n);
  const startT = new Float64Array(n);
  const fromX = new Float64Array(n), fromY = new Float64Array(n), fromZ = new Float64Array(n);
  const toX = new Float64Array(n), toY = new Float64Array(n), toZ = new Float64Array(n);
  const flareX = new Float64Array(n), flareY = new Float64Array(n);
  const queuedT = new Float64Array(n).fill(-1e9);
  const stepEvents: GaitStepEvent[] = [];
  let lastGroup = gaitGroups.length - 1;

  function idealFoot(li: number, bx: number, by: number, turn: number, stanceScale = 1.0): Vec2 {
    const c = Math.cos(turn), s = Math.sin(turn);
    const lx = legs[li].stanceLocal[0] * stanceScale;
    const ly = legs[li].stanceLocal[1] * stanceScale;
    return [bx + c * lx - s * ly, by + s * lx + c * ly];
  }

  function reset(bx: number, by: number, turn: number, stanceScale = 1.0) {
    lastGroup = gaitGroups.length - 1;
    active.fill(0);
    queuedT.fill(-1e9);
    stepEvents.length = 0;
    for (let li = 0; li < n; li++) {
      const [ix, iy] = idealFoot(li, bx, by, turn, stanceScale);
      fx[li] = ix; fy[li] = iy; fz[li] = groundZ(ix, iy);
    }
  }

  function launch(li: number, tNow: number, tx: number, ty: number, bx: number, by: number, useFlare = true) {
    active[li] = 1;
    startT[li] = tNow;
    fromX[li] = fx[li]; fromY[li] = fy[li]; fromZ[li] = fz[li];
    toX[li] = tx; toY[li] = ty; toZ[li] = groundZ(tx, ty);
    if (useFlare && flare > 0) {
      const rx = tx - bx, ry = ty - by, rl = Math.hypot(rx, ry) || 1;
      flareX[li] = (rx / rl) * flare;
      flareY[li] = (ry / rl) * flare;
    } else {
      flareX[li] = 0; flareY[li] = 0;
    }
    stepEvents.push({ tLand: +(tNow + stepDur).toFixed(4), leg: li, x: +tx.toFixed(2), y: +ty.toFixed(2), z: +toZ[li].toFixed(2) });
  }

  function step(
    t: number,
    { bx, by, turn, vx = 0, vy = 0, angV = 0, walkMode = 1, stanceScale = 1.0 }: {
      bx: number; by: number; turn: number; vx?: number; vy?: number; angV?: number; walkMode?: number; stanceScale?: number;
    },
  ) {
    for (let li = 0; li < n; li++) {
      if (queuedT[li] > -1e8 && t >= queuedT[li]) {
        queuedT[li] = -1e9;
        if (!active[li]) {
          const [lx, ly] = idealFoot(li, bx + vx * lead, by + vy * lead, turn + angV * lead, stanceScale);
          launch(li, t, lx, ly, bx, by, true);
        }
      }
    }

    const anyBusy = gaitGroups.some((g) => g.some((li) => active[li] || queuedT[li] > -1e8));
    if (walkMode === 1 && !anyBusy && n > 0) {
      const nextG = (lastGroup + 1) % gaitGroups.length;
      const errOf = (grp: number[]) => {
        let m = 0;
        for (const li of grp) {
          const [ix, iy] = idealFoot(li, bx, by, turn, stanceScale);
          const d = Math.hypot(fx[li] - ix, fy[li] - iy);
          if (d > m) m = d;
        }
        return m;
      };
      const pick = errOf(gaitGroups[nextG]) > strideThresh
        ? nextG
        : (errOf(gaitGroups[lastGroup]) > strideThresh * 1.55 ? lastGroup : -1);
      if (pick >= 0) {
        lastGroup = pick;
        const grp = gaitGroups[pick];
        for (let k = 0; k < grp.length; k++) {
          const li = grp[k];
          if (k === 0) {
            const [lx, ly] = idealFoot(li, bx + vx * lead, by + vy * lead, turn + angV * lead, stanceScale);
            launch(li, t, lx, ly, bx, by, true);
          } else {
            queuedT[li] = t + k * stagger;
          }
        }
      }
    } else if (walkMode === 2 && !anyBusy) {
      let bestLi = -1, bestErr = strideThresh * 0.65;
      for (let li = 0; li < n; li++) {
        const [ix, iy] = idealFoot(li, bx, by, turn, stanceScale);
        const d = Math.hypot(fx[li] - ix, fy[li] - iy);
        if (d > bestErr) { bestErr = d; bestLi = li; }
      }
      if (bestLi >= 0) {
        const [ix, iy] = idealFoot(bestLi, bx, by, turn, stanceScale);
        launch(bestLi, t, ix, iy, bx, by, false);
      }
    }

    for (let li = 0; li < n; li++) {
      if (active[li]) {
        const u = clamp((t - startT[li]) / stepDur, 0, 1);
        const su = swingCurve === "smooth" ? smootherstep((u - 0.06) / 0.88) : smoothstep(u);
        const arc = Math.sin(u * Math.PI);
        fx[li] = mix(fromX[li], toX[li], su) + flareX[li] * arc;
        fy[li] = mix(fromY[li], toY[li], su) + flareY[li] * arc;
        const zLin = mix(fromZ[li], toZ[li], su);
        const zClear = Math.max(fromZ[li], toZ[li]) - zLin;
        const liftK = swingCurve === "smooth" ? smoothSwingArc(u) : Math.pow(arc, 0.78);
        fz[li] = zLin + (zClear + stepHeight) * liftK;
        if (u >= 1) {
          active[li] = 0;
          fx[li] = toX[li]; fy[li] = toY[li]; fz[li] = toZ[li];
        }
      }
    }
    return { fx, fy, fz, active };
  }

  return { reset, step, idealFoot, fx, fy, fz, active, stepEvents };
}

/**
 * Audit a recorded multi-legged simulation for over-extension, adjacent leg crossing,
 * target stance foot-slide, and solved IK ankle rendered foot-slide.
 */
export function auditGait(frames: GaitAuditFrame[]): GaitAudit {
  let maxReach = 0;
  let minClearanceDeg = 180;
  let maxStanceSlide = 0;
  let maxRenderedSlide = 0;
  let prev: GaitAuditFrame | null = null;

  for (const fr of frames) {
    const yaws: number[] = [];
    for (let li = 0; li < fr.legs.length; li++) {
      const lg = fr.legs[li];
      if (lg.reachRatio > maxReach) maxReach = lg.reachRatio;
      yaws.push(lg.yaw);
      if (prev && !lg.active && !prev.legs[li].active) {
        const slide = Math.hypot(lg.foot[0] - prev.legs[li].foot[0], lg.foot[1] - prev.legs[li].foot[1]);
        if (slide > maxStanceSlide) maxStanceSlide = slide;
        const pAnkle = prev.legs[li].ankle;
        if (lg.ankle && pAnkle) {
          const rSlide = Math.hypot(lg.ankle[0] - pAnkle[0], lg.ankle[1] - pAnkle[1]);
          if (rSlide > maxRenderedSlide) maxRenderedSlide = rSlide;
        }
      }
    }
    for (let i = 0; i < yaws.length; i++) {
      for (let j = i + 1; j < yaws.length; j++) {
        const sep = Math.abs(wrapAngle(yaws[i] - yaws[j])) * (180 / Math.PI);
        if (sep < minClearanceDeg) minClearanceDeg = sep;
      }
    }
    prev = fr;
  }
  return { maxReach, minClearanceDeg, maxStanceSlide, maxRenderedSlide };
}

/**
 * Zero-phase multi-pass 1D Gaussian smoother (no phase lag, no C0 clamp kinks).
 */
export function gaussianSmooth(values: ArrayLike<number>, sigmaSamples: number, passes = 2): Float64Array {
  const n = values.length;
  let src = new Float64Array(n);
  for (let i = 0; i < n; i++) src[i] = values[i];
  if (n <= 1 || !(sigmaSamples > 0) || passes <= 0) return src;
  const radius = Math.max(1, Math.ceil(sigmaSamples * 3));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  const inv2s2 = 1 / (2 * sigmaSamples * sigmaSamples);
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-k * k * inv2s2);
    kernel[k + radius] = w;
    sum += w;
  }
  for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;

  let dst = new Float64Array(n);
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const j = i + k < 0 ? 0 : i + k >= n ? n - 1 : i + k;
        acc += src[j] * kernel[k + radius];
      }
      dst[i] = acc;
    }
    const tmp = src; src = dst; dst = tmp;
  }
  return src;
}

/**
 * Centered finite-difference derivative with one-sided endpoints (avoids phase shift of backward diffs).
 */
export function centeredDiff(values: ArrayLike<number>, dt: number): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  if (n < 2) return out;
  out[0] = (values[1] - values[0]) / dt;
  const inv2 = 1 / (2 * dt);
  for (let i = 1; i < n - 1; i++) out[i] = (values[i + 1] - values[i - 1]) * inv2;
  out[n - 1] = (values[n - 1] - values[n - 2]) / dt;
  return out;
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline evaluator (zero overshoot between keyframes).
 */
export function createMonotoneSpline<K extends string>(
  keys: Array<{ t: number } & Record<K, number>>,
  channels: K[],
): (t: number) => { val: Record<K, number>; vel: Record<K, number> } {
  const n = keys.length;
  if (n < 2) throw new Error("createMonotoneSpline needs at least 2 keyframes");
  const ts = keys.map((k) => k.t);
  const tangents = {} as Record<K, { ys: number[]; m: Float64Array }>;

  for (const ch of channels) {
    const ys = keys.map((k) => k[ch]);
    const d = new Float64Array(n - 1);
    const m = new Float64Array(n);
    for (let i = 0; i < n - 1; i++) {
      const h = Math.max(1e-6, ts[i + 1] - ts[i]);
      d[i] = (ys[i + 1] - ys[i]) / h;
    }
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      m[i] = (d[i - 1] * d[i] <= 0) ? 0 : 0.5 * (d[i - 1] + d[i]);
    }
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-9) {
        m[i] = 0; m[i + 1] = 0;
      } else {
        const a = m[i] / d[i], b = m[i + 1] / d[i];
        const s2 = a * a + b * b;
        if (s2 > 9) {
          const tau = 3 / Math.sqrt(s2);
          m[i] = tau * a * d[i];
          m[i + 1] = tau * b * d[i];
        }
      }
    }
    tangents[ch] = { ys, m };
  }

  return function evalAt(t: number) {
    const val = {} as Record<K, number>;
    const vel = {} as Record<K, number>;
    if (t <= ts[0]) {
      for (const ch of channels) { val[ch] = tangents[ch].ys[0]; vel[ch] = 0; }
      return { val, vel };
    }
    if (t >= ts[n - 1]) {
      for (const ch of channels) { val[ch] = tangents[ch].ys[n - 1]; vel[ch] = 0; }
      return { val, vel };
    }
    let i = 0;
    while (i < n - 2 && t > ts[i + 1]) i++;
    const h = Math.max(1e-6, ts[i + 1] - ts[i]);
    const u = (t - ts[i]) / h;
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const d00 = 6 * u2 - 6 * u;
    const d10 = 3 * u2 - 4 * u + 1;
    const d01 = -6 * u2 + 6 * u;
    const d11 = 3 * u2 - 2 * u;

    for (const ch of channels) {
      const { ys, m } = tangents[ch];
      val[ch] = h00 * ys[i] + h10 * h * m[i] + h01 * ys[i + 1] + h11 * h * m[i + 1];
      vel[ch] = (d00 * ys[i] + d01 * ys[i + 1]) / h + d10 * m[i] + d11 * m[i + 1];
    }
    return { val, vel };
  };
}

export function stepRotorcraftCoupled(
  state: RotorcraftState,
  target: { x: number; y: number; alt: number; turn: number; pitchBias?: number; rollBias?: number },
  dt: number,
  {
    posFreq = 1.4, posZeta = 0.94,
    altFreq = 1.8, altZeta = 0.90,
    yawFreq = 1.25, yawZeta = 0.92,
    maxTurnRate = 1.55,
    attFreq = 2.0, attZeta = 0.85,
    pitchAccelGain = 0.0024,
    pitchDragGain = 0.0014,
    rollAccelGain = 0.0038,
    maxPitch = 0.28,
    maxRoll = 0.38,
  } = {},
): RotorcraftState {
  if (!(dt > 0)) return state; // no time, no acceleration to divide out
  const prevVx = state.vx, prevVy = state.vy;
  [state.x, state.vx] = dampedSpring(state.x, state.vx, target.x, dt, posFreq, posZeta);
  [state.y, state.vy] = dampedSpring(state.y, state.vy, target.y, dt, posFreq, posZeta);
  [state.alt, state.vz] = dampedSpring(state.alt, state.vz, target.alt, dt, altFreq, altZeta);
  if (state.alt < 0) { state.alt = 0; state.vz = 0; }

  const wantTurn = wrapAngleDiff(target.turn, state.turn);
  const wY = 2 * Math.PI * yawFreq;
  const aY = wY * wY * (wantTurn - state.turn) - 2 * yawZeta * wY * state.turnV;
  state.turnV = clamp(state.turnV + aY * dt, -maxTurnRate, maxTurnRate);
  state.turn += state.turnV * dt;

  const ax = (state.vx - prevVx) / dt;
  const ay = (state.vy - prevVy) / dt;
  const fwdX = Math.sin(state.turn), fwdY = -Math.cos(state.turn);
  const rgtX = Math.cos(state.turn), rgtY = Math.sin(state.turn);

  const aFwd = ax * fwdX + ay * fwdY;
  const vFwd = state.vx * fwdX + state.vy * fwdY;
  const aLat = ax * rgtX + ay * rgtY;

  const airK = clamp(state.alt / 4.0, 0, 1);
  const tPitch = airK * clamp(aFwd * pitchAccelGain + vFwd * pitchDragGain + (target.pitchBias || 0), -maxPitch, maxPitch);
  const tRoll = airK * clamp(-aLat * rollAccelGain + (target.rollBias || 0), -maxRoll, maxRoll);

  [state.pitch, state.pitchV] = dampedSpring(state.pitch, state.pitchV, tPitch, dt, attFreq, attZeta);
  [state.roll, state.rollV] = dampedSpring(state.roll, state.rollV, tRoll, dt, attFreq, attZeta);
  return state;
}

export function stepFlexibleProps(
  props: FlexibleProp[],
  {
    t = 0,
    dt = 1 / 240,
    downwash = null,
    wind = [0.6, 0.2] as Vec2,
    blasts = [] as Array<{ t: number; x: number; y: number; power: number; speed?: number }>,
  }: {
    t?: number;
    dt?: number;
    downwash?: { x: number; y: number; alt: number; strength: number; radius?: number; geHeight?: number } | null;
    wind?: Vec2;
    blasts?: Array<{ t: number; x: number; y: number; power: number; speed?: number }>;
  } = {},
): void {
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    if (!p.flex) continue;
    let fx = wind[0] * (0.7 + 0.3 * Math.sin(t * 1.4 + i * 1.7));
    let fy = wind[1] * (0.7 + 0.3 * Math.cos(t * 1.1 + i * 2.3));

    if (downwash && downwash.strength > 0.01) {
      const dx = p.x - downwash.x, dy = p.y - downwash.y;
      const dist = Math.hypot(dx, dy);
      const R = downwash.radius || 95;
      const Hge = downwash.geHeight || 24;
      const ge = 1.0 / (1.0 + (Math.max(0, downwash.alt) / Hge) ** 2);
      const mag = downwash.strength * ge * Math.exp(-((dist / R) ** 2)) * (dist > 2 ? 1 : dist / 2);
      const flutter = 1.0 + 0.16 * Math.sin(t * 28.0 + i * 1.9);
      const invD = 1.0 / Math.max(1.0, dist);
      fx += dx * invD * mag * flutter * p.flex;
      fy += dy * invD * mag * flutter * p.flex;
    }

    for (let bi = 0; bi < blasts.length; bi++) {
      const b = blasts[bi];
      const age = t - b.t;
      if (age < 0 || age > 1.2) continue;
      const dx = p.x - b.x, dy = p.y - b.y;
      const dist = Math.hypot(dx, dy);
      const waveR = age * (b.speed || 320);
      const ring = Math.exp(-(((dist - waveR) / 26) ** 2)) * Math.exp(-age * 2.8);
      if (ring > 0.01) {
        const invD = 1.0 / Math.max(4.0, dist);
        fx += dx * invD * ring * b.power * 18.0 * p.flex;
        fy += dy * invD * ring * b.power * 18.0 * p.flex;
      }
    }

    [p.bx, p.vbx] = dampedSpring(p.bx || 0, p.vbx || 0, fx, dt, p.freq || 1.65, p.zeta || 0.56);
    [p.by, p.vby] = dampedSpring(p.by || 0, p.vby || 0, fy, dt, p.freq || 1.65, p.zeta || 0.56);
  }
}

export function auditKinematics(
  samples: Array<{ x: number; y: number; turn: number; pitch?: number; roll?: number }>,
  dt: number,
): KinematicsAudit {
  let maxSpeed = 0, maxAccel = 0, maxTurnRateDeg = 0, maxPitchRateDeg = 0, maxRollRateDeg = 0;
  let prevVx = 0, prevVy = 0;
  const r2d = 180 / Math.PI;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
    const spd = Math.hypot(vx, vy);
    if (spd > maxSpeed) maxSpeed = spd;
    if (i > 1) {
      const acc = Math.hypot(vx - prevVx, vy - prevVy) / dt;
      if (acc > maxAccel) maxAccel = acc;
    }
    const tr = Math.abs(wrapAngle(b.turn - a.turn)) / dt * r2d;
    const pr = Math.abs((b.pitch || 0) - (a.pitch || 0)) / dt * r2d;
    const rr = Math.abs((b.roll || 0) - (a.roll || 0)) / dt * r2d;
    if (tr > maxTurnRateDeg) maxTurnRateDeg = tr;
    if (pr > maxPitchRateDeg) maxPitchRateDeg = pr;
    if (rr > maxRollRateDeg) maxRollRateDeg = rr;
    prevVx = vx; prevVy = vy;
  }
  return { maxSpeed, maxAccel, maxTurnRateDeg, maxPitchRateDeg, maxRollRateDeg };
}
