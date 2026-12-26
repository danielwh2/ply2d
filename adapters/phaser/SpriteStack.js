// Drop-in Phaser 3 adapter for ply2d horizontal slice strips (zero runtime dependency on Phaser globals).
// Load the strip with `this.load.spritesheet("car", "car_slices.png", { frameWidth: w, frameHeight: l })`
// and enable `pixelArt: true` in your Phaser.Game config for crisp nearest-neighbor rendering.

const TWO_PI = Math.PI * 2;
const SPRING_OMEGA = TWO_PI * 3.2;
const SPRING_ZETA = 0.42;

function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value;
}

function wrapAngle(rad) {
  let a = rad;
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

function shadeTint(z, slices, heightShade) {
  const t = z / Math.max(1, slices - 1);
  const c = clamp(Math.round((1 - heightShade * (1 - t)) * 255), 0, 255);
  return (c << 16) | (c << 8) | c;
}

/** Every how many slices one casts a shadow: past 16 layers each would be too faint for 8-bit colour. */
function shadowStride(slices) {
  return Math.ceil(slices / 16);
}

/** The shadow layers overlap, so each gets the share that adds up to the requested opacity. */
function layerAlpha(alpha, slices) {
  return 1 - Math.pow(1 - alpha, 1 / Math.ceil(slices / shadowStride(slices)));
}

/**
 * Orthographic sprite-stack display object for Phaser 3.
 * Rotates each slice before applying Y-squash on its parent container so turns never shear sideways.
 *
 * @example
 * const car = new SpriteStack(this, 240, 160, "car", 14, { autoSpin: 0.4 });
 * // Inside Phaser.Scene#update(time, delta):
 * car.update(delta / 1000);
 */
export class SpriteStack {
  /**
   * @param {import("./SpriteStack.d.ts").PhaserSceneLike} scene
   * @param {number} x
   * @param {number} y
   * @param {string} textureKey
   * @param {number} slices
   * @param {import("./SpriteStack.d.ts").SpriteStackOptions} [opts]
   */
  constructor(scene, x, y, textureKey, slices, opts = {}) {
    this.scene = scene;
    this.textureKey = textureKey;
    this.slices = Math.max(1, Math.floor(slices));
    this._x = x;
    this._y = y;
    this._z = opts.z ?? 0;
    this._yaw = opts.yaw ?? 0;
    this._initialYaw = this._yaw;
    this._squash = clamp(opts.squash ?? 0.68, 0.1, 1);
    this._spacing = Math.max(0.1, opts.spacing ?? 1.0);
    this._spread = Math.max(0.1, opts.spread ?? 1.0);
    this._spreadOffset = 0;
    this._spreadVel = 0;
    this.autoSpin = opts.autoSpin ?? 0;
    this._shadow = opts.shadow ?? true;
    this._shadowColor = opts.shadowColor ?? 0x141a24;
    this._shadowAlpha = clamp(opts.shadowAlpha ?? 0.28, 0, 1);
    const off = opts.shadowOffset ?? [0.4, 0.22];
    this._shadowOffset = [off[0], off[1]];
    this._heightShade = clamp(opts.heightShade ?? 0.12, 0, 0.5);

    this.container = scene.add.container(Math.round(x), Math.round(y - this._z * this._spacing));
    this.container.setDepth(y);
    this.shadowPivots = [];
    this.shadowLayers = [];
    this.pivots = [];
    this.layers = [];

    if (this._shadow) this._ensureShadows();

    for (let z = 0; z < this.slices; z++) {
      // Rotate the child image first, then squash Y on the parent container so turns never shear sideways.
      const pivot = scene.add.container(0, 0);
      pivot.setScale(1, this._squash);
      const sp = scene.add.image(0, 0, textureKey, z);
      sp.setRotation(this._yaw);
      pivot.add(sp);
      this.container.add(pivot);
      this.pivots.push(pivot);
      this.layers.push(sp);
    }

    this._applyTints();
    this._applyLayout();
  }

  _ensureShadows() {
    if (this.shadowLayers.length > 0) return;
    for (let z = 0; z < this.slices; z += shadowStride(this.slices)) {
      const pivot = this.scene.add.container(0, 0);
      pivot.setScale(1, this._squash);
      const sp = this.scene.add.image(0, 0, this.textureKey, z);
      sp.setRotation(this._yaw);
      sp.setTintFill(this._shadowColor);
      sp.setAlpha(layerAlpha(this._shadowAlpha, this.slices));
      pivot.add(sp);
      this.container.addAt(pivot, this.shadowPivots.length);
      this.shadowPivots.push(pivot);
      this.shadowLayers.push(sp);
    }
  }

  _applyRotation() {
    for (let z = 0; z < this.layers.length; z++) this.layers[z].setRotation(this._yaw);
    for (let z = 0; z < this.shadowLayers.length; z++) this.shadowLayers[z].setRotation(this._yaw);
  }

  _applySquash() {
    for (let z = 0; z < this.pivots.length; z++) this.pivots[z].setScale(1, this._squash);
    for (let z = 0; z < this.shadowPivots.length; z++) this.shadowPivots[z].setScale(1, this._squash);
  }

  _applyTints() {
    for (let z = 0; z < this.layers.length; z++) {
      const sp = this.layers[z];
      if (this._heightShade <= 0) {
        sp.clearTint();
      } else {
        const tint = shadeTint(z, this.slices, this._heightShade);
        if (tint === 0xffffff) sp.clearTint();
        else sp.setTint(tint);
      }
    }
  }

  _applyLayout() {
    const totalSpread = Math.max(0.1, this._spread + this._spreadOffset);
    const step = this._spacing * totalSpread;
    for (let z = 0; z < this.pivots.length; z++) {
      this.pivots[z].y = -Math.round(z * step);
    }
    if (this._shadow && this.shadowPivots.length > 0) {
      const [ox, oy] = this._shadowOffset;
      for (let z = 0; z < this.shadowPivots.length; z++) {
        const lift = z * shadowStride(this.slices) * step;
        const p = this.shadowPivots[z];
        p.x = Math.round(lift * ox);
        p.y = Math.round(lift * oy * this._squash);
      }
    }
  }

  get x() { return this._x; }
  set x(v) { this.setPosition(v, this._y, this._z); }

  get y() { return this._y; }
  set y(v) { this.setPosition(this._x, v, this._z); }

  get z() { return this._z; }
  set z(v) { this.setPosition(this._x, this._y, v); }

  get visible() { return this.container.visible; }
  set visible(v) { this.container.setVisible(Boolean(v)); }

  get yaw() { return this._yaw; }
  set yaw(rad) {
    this._yaw = rad;
    this._applyRotation();
  }

  get squash() { return this._squash; }
  set squash(v) {
    this._squash = clamp(v, 0.1, 1);
    this._applySquash();
    this._applyLayout();
  }

  get spacing() { return this._spacing; }
  set spacing(v) {
    this._spacing = Math.max(0.1, v);
    this.container.setPosition(Math.round(this._x), Math.round(this._y - this._z * this._spacing));
    this._applyLayout();
  }

  get spread() { return this._spread; }
  set spread(v) {
    this._spread = Math.max(0.1, v);
    this._applyLayout();
  }

  get shadow() { return this._shadow; }
  set shadow(v) {
    const enabled = Boolean(v);
    this._shadow = enabled;
    if (enabled) this._ensureShadows();
    for (let z = 0; z < this.shadowPivots.length; z++) this.shadowPivots[z].setVisible(enabled);
    if (enabled) this._applyLayout();
  }

  get shadowColor() { return this._shadowColor; }
  set shadowColor(hex) {
    this._shadowColor = hex;
    for (let z = 0; z < this.shadowLayers.length; z++) this.shadowLayers[z].setTintFill(hex);
  }

  get shadowAlpha() { return this._shadowAlpha; }
  set shadowAlpha(v) {
    this._shadowAlpha = clamp(v, 0, 1);
    for (let z = 0; z < this.shadowLayers.length; z++) this.shadowLayers[z].setAlpha(layerAlpha(this._shadowAlpha, this.slices));
  }

  get shadowOffset() { return [this._shadowOffset[0], this._shadowOffset[1]]; }
  set shadowOffset(offset) {
    this._shadowOffset = [offset[0], offset[1]];
    this._applyLayout();
  }

  get heightShade() { return this._heightShade; }
  set heightShade(v) {
    this._heightShade = clamp(v, 0, 0.5);
    this._applyTints();
  }

  setPosition(x, y, z = this._z) {
    this._x = x;
    this._y = y;
    this._z = z;
    this.container.setPosition(Math.round(x), Math.round(y - z * this._spacing));
    this.container.setDepth(y);
    return this;
  }

  /** Trigger a damped spring burst separating slices vertically. Call `update(dtSec)` each frame. */
  explode(strength = 14) {
    this._spreadVel = strength;
    return this;
  }

  /** Restore initial yaw and settle any active explode burst. */
  resetPose() {
    this._yaw = this._initialYaw;
    this._spreadOffset = 0;
    this._spreadVel = 0;
    this._applyRotation();
    this._applyLayout();
    return this;
  }

  /** Advance `autoSpin` and `explode()` spring physics. Pass elapsed seconds (e.g. `delta / 1000`). */
  update(dtSec) {
    const dt = clamp(dtSec, 0, 0.05);
    if (dt <= 0) return;
    if (Math.abs(this.autoSpin) > 1e-4) {
      this._yaw = wrapAngle(this._yaw + this.autoSpin * dt);
      this._applyRotation();
    }
    if (Math.abs(this._spreadOffset) > 1e-3 || Math.abs(this._spreadVel) > 1e-3) {
      const accel = -SPRING_OMEGA * SPRING_OMEGA * this._spreadOffset - 2 * SPRING_ZETA * SPRING_OMEGA * this._spreadVel;
      this._spreadVel += accel * dt;
      this._spreadOffset += this._spreadVel * dt;
      if (this._spreadOffset < 0) {
        this._spreadOffset = 0;
        this._spreadVel = Math.abs(this._spreadVel) * 0.2;
      }
      this._applyLayout();
    } else if (this._spreadOffset !== 0 || this._spreadVel !== 0) {
      this._spreadOffset = 0;
      this._spreadVel = 0;
      this._applyLayout();
    }
  }

  destroy() {
    this.container.destroy(true);
    this.shadowPivots.length = 0;
    this.shadowLayers.length = 0;
    this.pivots.length = 0;
    this.layers.length = 0;
  }
}
