<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/hero-light.png" />
    <img src="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/hero-dark.png" alt="ply2d: zero-WebGL 2.5D pixel-art engine rendered on a plain 2D canvas" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ply2d"><img src="https://img.shields.io/npm/v/ply2d?style=flat-square&label=npm&color=6d28d9&labelColor=18181b" alt="npm version" /></a>
  <a href="https://github.com/danielwh2/ply2d/blob/main/LICENSE"><img src="https://img.shields.io/badge/licence-MIT-18181b?style=flat-square" alt="MIT licence" /></a>
  <a href="#subpath-exports"><img src="https://img.shields.io/badge/renderer-6.9%20KiB%20gzip-18181b?style=flat-square" alt="6.9 KiB gzip renderer" /></a>
  <img src="https://img.shields.io/badge/dependencies-0-18181b?style=flat-square" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/WebGL-none-18181b?style=flat-square" alt="No WebGL required" />
  <img src="https://img.shields.io/badge/TypeScript-strict-18181b?style=flat-square" alt="Strict TypeScript" />
  <img src="https://img.shields.io/badge/React-18%20%7C%2019%20optional-18181b?style=flat-square" alt="React 18 and 19 optional peer" />
  <a href="https://sprite-stacking.dev/gallery"><img src="https://img.shields.io/badge/gallery-sprite--stacking.dev-18181b?style=flat-square" alt="Community gallery" /></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#formats-and-cli">Formats</a> ·
  <a href="#engine-adapters">Adapters</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#coding-agent-skill">Agent skill</a>
</p>

Bring a `.glb`, `.obj`, `.vox`, `.aseprite`, or PNG slice strip and render shaded, outlined fake-3D sprites on a plain 2D canvas. No WebGL context, no shaders, and zero runtime dependencies. Includes drop-in adapters for React, Godot 4, Phaser 3, and Unity, plus the original coding-agent skill. By [Daniel White](https://github.com/danielwh2).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/turntable-dark.gif" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/turntable-light.gif" />
    <img src="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/turntable-dark.gif" alt="Five sprite-stacked models spinning: Monaco F1 car, alpine cottage, headland lighthouse, riviera villa, and superyacht" width="100%" />
  </picture>
  <br />
  <sub>Rendered directly with <code>ply2d</code> on a CPU 2D buffer (no WebGL): Monaco F1, Alpine Cottage, Headland Lighthouse, Riviera Villa, and Superyacht. <a href="https://sprite-stacking.dev/gallery">Browse the gallery</a>.</sub>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/anatomy-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/anatomy-light.png" />
    <img src="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/anatomy-dark.png" alt="From a 1.2 KiB 14-layer PNG slice strip to an exploded stack to a shaded and outlined sprite" width="100%" />
  </picture>
</p>

## Install

Library and CLI (Node 20+ or any modern browser):

```bash
npm i ply2d
```

React (`>= 18 < 20`) is an optional peer dependency. Vanilla JS, TypeScript, and the CLI have zero dependencies and do not require Python.

Coding-agent skill (Claude Code, Codex, Cursor, OpenCode, Gemini CLI, Pi):

```bash
npx skills add danielwh2/ply2d
```

## Quick start

### React

```tsx
import { SpriteStack } from "ply2d/react";
import "ply2d/style.css";

export function HeroCar() {
  return (
    <SpriteStack
      src="/sprites/car_slices.png"
      slices={14}
      scale={6}
      interactive={{ light: true, shatter: true }}
      autoSpin
      aria-label="Spinning pixel-art car"
    />
  );
}
```

Pass a `.stack.json` manifest, `.vox`, `.aseprite`, `.glb`, `.obj`, or pre-decoded `Volume` straight to `src`. Pre-decoded volumes render synchronously on the first frame, and non-PNG parsers load lazily only when needed.

### Vanilla JS and TypeScript

```ts
import { createSpriteStack, createVolume, MAT_GLASS } from "ply2d";
import "ply2d/style.css";

const car = createVolume(16, 26, 12)
  .fillBox(2, 2, 2, 13, 23, 5, [214, 62, 52])
  .fillBox(3, 8, 6, 12, 17, 9, [232, 78, 66])
  .fillBox(4, 7, 6, 11, 8, 8, [118, 178, 214], MAT_GLASS)
  .mirrorX()
  .bevel(1)
  .build({ normals: true });

const stack = createSpriteStack(canvas, {
  volume: car,
  scale: 6,
  interactive: true,
  autoSpin: true,
});
```

### 2.5D game loop and depth-sorted FX

```ts
import { packRgba } from "ply2d";
import { createScene, createLoop, resolveOverlaps2D } from "ply2d/scene";
import { createFxBuffer, splatFxDiscZ, compositeFxZ } from "ply2d/fx";

const scene = createScene(320, 200);
const fx = createFxBuffer(320, 200);
const dustRamp = [packRgba(178, 170, 154), packRgba(204, 198, 184), packRgba(232, 228, 218)];
const player = scene.add({ id: "player", volume: car, radius: 9 });

createLoop(
  (dt) => {
    player.x += 60 * dt;
    resolveOverlaps2D([player]);
    scene.camera.follow(player.x, player.y, dt);
  },
  () => {
    fx.clear();
    scene.render({
      onAfterOutlines: (stage, ox, oy) => {
        splatFxDiscZ(fx, stage, ox + player.x, oy + player.y * 0.68, 4, 200, 1, scene.camera.depthOf(player.y, 0));
        compositeFxZ(fx, stage, { 1: dustRamp });
      },
    });
  },
).start();
```

Call `scene.pick(artX, artY)` for pixel-exact hit-testing, `createTurntableCache` from `ply2d/cache` for hundreds of spinning sprites, and `solveLimbIK2`, `solveLimbIK3`, `createGaitController`, or `composeHierarchy` from `ply2d/rig` for articulated walkers and vehicles.

## Formats and CLI

Convert any supported asset into a horizontal slice strip, optional normal, material, and emissive maps, a `ply2d-stack/1` manifest, and an optional N-direction turntable sprite sheet:

```bash
npx ply2d convert model.glb -o out --resolution 36 --colors 32 --fill --sheet 16
npx ply2d convert tank.vox -o out
npx ply2d convert hero.aseprite -o out
npx ply2d convert crate.obj -o out --resolution 24
npx ply2d inspect out/model.stack.json
npx ply2d inspect out/model_slices.png --slices 36
```

| Format | Importer | Preserved data |
| --- | --- | --- |
| `.glb` (glTF 2.0 binary) | `ply2d/importers/glb` | Node TRS and matrix hierarchy, triangles, strips and fans, `COLOR_0`, `TEXCOORD_0`, metallic, glass, emissive, embedded PNG textures |
| `.obj` (with `.mtl`) | `ply2d/importers/obj` | Quads and n-gons, negative indices, vertex colors, companion `Kd`, `Ke`, `Ns`, `d` materials |
| `.vox` (MagicaVoxel) | `ply2d/importers/vox` | `SIZE`, `XYZI`, custom or default 256-color palette, `MATL` (metal, glass, emissive), `nTRN`, `nGRP`, `nSHP` scene graph, hidden layers skipped |
| `.ase` / `.aseprite` | `ply2d/importers/aseprite` | Visible layers stacked bottom to top, 32-bit RGBA, 16-bit grayscale, 8-bit indexed, raw and zlib cels, linked cels, layer and group opacity (tilemap layers are refused) |
| 4 orthographic views | `ply2d/importers/carve` | Visual-hull carving with `round` ellipse lathe (keeps gapped rows like legs square) and `bevel` |
| `.png` slice strip | `ply2d/importers/png` | Zero-dependency 8-bit PNG decode and encode (RGBA, RGB, indexed, grayscale) with `loadVolume` auto-detection |

Imported models face the camera at yaw 0: `+Z` is the front of a `.glb` or `.obj`, `-Y` the front of a `.vox`.

<details>
<summary>Upgrading from 0.1.1</summary>

- `.glb`, `.obj`, `.vox`, and `carveFourViews` used to import mirrored and back to front. Remove any `.mirrorX()` or yaw offset you added to compensate. PNG strips are not affected.
- `.glb` colors are read as linear light, so they come out brighter. Plain `.vox` colors are matte.
- `renderSpriteSheet` turns models about their pivot and sizes frames to fit, so automatic frame sizes can change.
- The Unity adapter now turns the same way as the others, and adapter shadows no longer stack to black.
- The CLI refuses unknown options, and `createLoop` refuses a `fixedDt` of 0.

</details>

## Engine adapters

`ply2d convert` writes an open `ply2d-stack/1` JSON manifest alongside each strip (`format`, `name`, `size`, `slices`, `pivot`, `offset`, `voxels`, `colors`, `files`). Every adapter uses the same core model (`yaw`, `squash`, `spacing`, `spread`, `autoSpin`, `shadow`, `explode`) and rotates each slice before squashing Y so turns never shear sideways.

| Target | Entry | Manifest loader | Shadow and shading | Spin and explode |
| --- | --- | --- | --- | --- |
| Vanilla DOM | `ply2d` (`createSpriteStack`) | via `loadVolume` | Projected shadow, cel lighting, outlines | `autoSpin`, `explode()` |
| React 18 / 19 | `ply2d/react` (`SpriteStack`, `SpriteRig`, `SpriteScene`) | `src` prop | Projected shadow, cel lighting, outlines | `autoSpin`, `ref.explode()` |
| Godot 4 | [`adapters/godot/SpriteStack2D.gd`](https://github.com/danielwh2/ply2d/blob/main/adapters/godot/SpriteStack2D.gd) | `load_manifest(path)` | `shadow`, `shadow_color`, `height_shade` | `auto_spin`, `explode()` |
| Phaser 3 | [`adapters/phaser/SpriteStack.js`](https://github.com/danielwh2/ply2d/blob/main/adapters/phaser/SpriteStack.js) + `.d.ts` | manual `slices` | `shadow`, `shadowColor`, `heightShade` | `autoSpin`, `explode()` |
| Unity | [`adapters/unity/SpriteStack.cs`](https://github.com/danielwh2/ply2d/blob/main/adapters/unity/SpriteStack.cs) | `TextAsset manifest` | `shadow`, `shadowColor`, `heightShade` | `autoSpinDegrees`, `Explode()` |

<details>
<summary>Godot 4, Phaser 3, and Unity snippets</summary>

**Godot 4 (GDScript)**

```gdscript
var car := SpriteStack2D.new()
car.load_manifest("res://sprites/car.stack.json")
car.auto_spin = 0.5
add_child(car)
car.explode()
```

**Phaser 3 (JS or TypeScript)**

```ts
// Copy adapters/phaser/SpriteStack.js (and SpriteStack.d.ts) into your project.
import { SpriteStack } from "./SpriteStack.js";

// In create(), after loading the strip as a spritesheet with pixelArt: true:
this.car = new SpriteStack(this, 240, 160, "car", 14, { autoSpin: 0.4 });
// In update(time, delta):
this.car.update(delta / 1000);
```

**Unity (C#)**

```csharp
using Ply2D;

stack.manifest = carManifest;
stack.sliceStrip = carSlices;
stack.autoSpinDegrees = 30f;
stack.RebuildIfNeeded();
stack.Explode();
```

</details>

## Subpath exports

Every entrypoint is strict TypeScript (`.d.ts` included), pure ESM, and tree-shakeable (`sideEffects: ["./style.css"]`). Measured with `bun build --minify --target=browser` and `gzip -9`.

| Entrypoint | Contents | Gzip (`-9`) |
| --- | --- | ---: |
| `ply2d` (renderer only) | Stage, depth-buffered multi-axis rasterizer, shadows, outlines, decals, safe stage compositing | 6.9 KiB |
| `ply2d` + `ply2d/cache` | Adds span-packed RLE turntable cache (`createTurntableCache`) and sprite-sheet renderer | 7.6 KiB |
| `ply2d` (`createSpriteStack`) | Interactive canvas controller (drag inertia, hover tilt, cursor light, shatter, reduced motion, off-screen pause) | 8.2 KiB |
| `ply2d/scene` | Camera with quantized sub-pixel pan, entity registry, pixel picking, 2D overlap separation, fixed-timestep loop | 7.6 KiB |
| `ply2d/fx` | Depth-sorted spherical puff buffer with outline-bleed guard, VFX strips, full-res depth-masked wires | 2.0 KiB |
| `ply2d/rig` | Parent-child hierarchy, 2-bone and 3-bone analytical IK, C1 gait controller, Gaussian smoothing, rotorcraft and sway physics | 5.1 KiB |
| `ply2d/react` | `SpriteStack`, `SpriteRig`, `SpriteScene`, `useSpriteVolume` (`SpriteStack` + core + PNG decoder; other importers lazy; `react` external) | 17.0 KiB initial |
| `ply2d/importers` | All importers together (split: `vox` 3.1, `glb` 2.8, `aseprite` 1.7, `obj` 1.2, shared voxelizer 3.1 KiB) | 18.5 KiB |
| `ply2d/style.css` | `image-rendering: pixelated`, `touch-action: none`, grab cursor, focus ring | 0.2 KiB |

## Benchmarks

Measured on 0.1.1. Sprite stacking is not a 3D engine. There is no WebGL context, no shader compile, and no GPU requirement. Chromium caps active WebGL2 contexts at 16 per page (a 17th evicts the oldest), while 24 separate 2D canvases all stayed alive.

`ply2d`'s tree-shaken renderer + cache (`7.4 KiB` gzip) is 17.6x smaller than minimal `three` 0.187.0 (`130.6 KiB`), 1.8x smaller than `ogl` (`13.2 KiB`), and 47x smaller than `@babylonjs/core` (`353.4 KiB`).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/benchmarks-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/benchmarks-light.png" />
    <img src="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/benchmarks-dark.png" alt="Bundle size comparison and 1,000-car frame time chart vs Three.js" width="100%" />
  </picture>
</p>

### Frame time vs Three.js

Spinning `26x48x14` Monaco F1 car (3,576 voxels, 6,712 culled tris) at `640x360` in Chromium 159 using the standalone runtime bundle. `ply2d` includes outlines and `putImageData`; Three.js uses `InstancedMesh` with plain `MeshLambertMaterial` (no outlines or shadows) and shows GPU-completed time.

| Cars | Live (CPU) | Cached, depth (CPU) | Cached, sorted (CPU) | Three.js (Metal GPU) | Three.js (no GPU) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.078 ms | 0.051 ms | 0.049 ms | 0.015 ms | 0.685 ms |
| 20 | 0.987 ms | 0.133 ms | 0.049 ms | 0.072 ms | - |
| 100 | 3.522 ms | 0.278 ms | 0.092 ms | 0.292 ms | 50.916 ms |
| 1,000 | 23.859 ms | 1.914 ms | 0.582 ms | 2.777 ms | - |

- **Live uncached.** A real GPU wins at every count, and 1,000 uncached cars exceed a 16.6 ms 60 fps frame on CPU.
- **72-angle cache.** Copying only visible opaque spans beats Metal end to end at 100 and 1,000 cars. The tradeoff is fixed lighting and 5-degree steps.
- **No GPU (SwiftShader).** Uncached CPU is 14.7x faster at 100 cars. Cached is 179x to 579x faster.

### Memory

| Asset | PNG | `ply2d` RAM | Culled mesh RAM |
| --- | ---: | ---: | ---: |
| F1 car (`26x48x14`, 3,576 voxels) | 1.2 KiB | 38.3 KiB | 511.3 KiB (6,712 tris) |
| 12 ship parts (3 rigs, 97,718 voxels) | 47.4 KiB slices | 1.22 MiB | 10.73 MiB (144,236 tris) |

### Use a 3D engine instead when

- You need perspective cameras or full free-look.
- You need fullscreen 1080p or 4K fill rate, or thousands of unique uncached objects.
- You need PBR reflections, dynamic shadow maps, or skeletal skinning.
- You already load Three.js, Babylon.js, or PlayCanvas on the page.

<details>
<summary>Benchmark notes and methodology</summary>

Measured on Apple M4 Pro, macOS 27.2.1, Node `v24.14.0`, Bun `1.4.3`, and Chromium `159.0.8154.6` (`ANGLE Metal` via `--use-gl=angle --use-angle=metal --ignore-gpu-blocklist`, plus default `SwiftShader`) against the standalone runtime bundle (`skills/sprite-stacking/scripts/runtime.js`, rebuilt from `src/`). Pages used `COOP`/`COEP` headers and a `1x1` `gl.readPixels` barrier on Three.js batches because `gl.finish()` does not block Chromium's headless GPU process. First frame after script load and PNG decode was `5.6 ms` GPU and `5.7 ms` no-GPU vs `21.1 ms` and `69.5 ms` for minimal Three.js. Synthetic 100-instance `26x48x14` live Node parity check after the TypeScript split measured `4.36 ms` median vs `4.22 ms` baseline.

</details>

## How it works

A sprite-stacked asset is a compact 3D grid of voxels flattened into a horizontal PNG strip, ground layer first. At runtime, `ply2d` decodes occupied voxels into a palette-indexed table with `Int8` normals and tight per-axis bounds. On each draw, it picks the best-facing slice plane (`XY`, `XZ`, or `YZ`) and walks front to back with early-Z rejection, exact rotated-quad scanline clipping, 16.16 fixed-point DDA stepping, and a cached cel-shading LUT, all on a plain 2D canvas.

<p align="center">
  <img src="https://raw.githubusercontent.com/danielwh2/ply2d/main/media/pipeline.png" alt="Four orthographic pixel-art views carved into 42 horizontal slices and stacked at four rotation angles" width="100%" />
</p>

## Coding-agent skill

The original standalone skill stays intact under [`skills/sprite-stacking/`](https://github.com/danielwh2/ply2d/tree/main/skills/sprite-stacking), including the Python 4-view slicer, interactive turntable and rig viewers, and the self-contained runtime bundle rebuilt on every `npm run build`. Install with `npx skills add danielwh2/ply2d` or copy the folder into `~/.claude/skills/` or `~/.agents/skills/`. The Python 4-view slicer requires Python 3 with Pillow and NumPy (`pip install pillow numpy`).

## Examples

- [Vanilla turntable](https://github.com/danielwh2/ply2d/blob/main/examples/vanilla/index.html) using procedural `createVolume`.
- [React component](https://github.com/danielwh2/ply2d/blob/main/examples/react.tsx) with `maps`, `interactive`, and imperative `explode()`.
- [Top-down 2.5D drift demo](https://github.com/danielwh2/ply2d/blob/main/examples/game-drift/index.html) with depth-sorted dust puffs and collision separation.
- [Model importer script](https://github.com/danielwh2/ply2d/blob/main/examples/import-models.ts) loading `.glb`, `.obj`, `.vox`, and `.aseprite` into volumes and PNG strips.
- Browse or submit spinning sprites at [sprite-stacking.dev/gallery](https://sprite-stacking.dev/gallery).

## Contributing

```bash
npm run check
npm run build
npm test
npm run test:py
```

## Prior art

Sprite stacking is a long-standing indie game technique, not invented here. `ply2d` builds a zero-WebGL TypeScript runtime, asset importers, React components, engine adapters, and the agent skill workflow around it.

## Licence

MIT
