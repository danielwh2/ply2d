import fs from "node:fs";
import path from "node:path";
import { renderSpriteSheet } from "./cache.js";
import { parseAseprite } from "./importers/aseprite.js";
import { parseGlbToVolume } from "./importers/glb.js";
import { parseObjToVolume } from "./importers/obj.js";
import { decodePng, encodePng } from "./importers/png.js";
import { parseVox } from "./importers/vox.js";
import { computeNormals, decodeStripVolume, encodeStrip } from "./volume.js";
import type { RgbaImage, SpriteStackManifest, Volume } from "./types.js";

const HELP = `ply2d: zero-WebGL 2.5D pixel-art converter & inspector

Usage:
  ply2d convert <input> -o <outDir> [options]
  ply2d inspect <input> [--slices <n>]

Supported inputs:
  .glb            glTF 2.0 binary 3D model (auto-voxelized)
  .obj            Wavefront OBJ 3D model (auto-loads companion .mtl if referenced)
  .vox            MagicaVoxel scene/model (preserves palette, scene graph, materials)
  .ase/.aseprite  Aseprite file (stacks visible layers bottom-to-top)
  .stack.json     ply2d-stack/1 manifest written by \`ply2d convert\`
  .png            Horizontal slice strip (pass --slices <n>)

Options:
  -o, --out <dir>       Output directory (default: current directory)
  --name <name>         Override asset base name
  --resolution <n>      Voxel resolution along longest axis for .glb/.obj (default: 32)
  --colors <n>          Palette quantization cap for .glb/.obj, 0 = exact (default: 32)
  --up <y|z>            Up axis for .glb/.obj (default: y)
  --fill                Solid-fill closed mesh interiors
  --slices <n>          Slice count when reading a raw .png strip
  --frame <n>           Frame index for .aseprite (default: 0)
  --no-normals          Skip generating/writing normal map strip
  --sheet <n>           Also export an N-direction turntable sprite sheet PNG (e.g. 16)
  -v, --version         Print package version
  -h, --help            Show this help message
`;

const BOOL_FLAGS = new Set(["fill", "normals", "help", "version"]);
const VALUE_FLAGS = new Set(["out", "name", "resolution", "colors", "up", "slices", "frame", "sheet"]);

function readVersion(): string {
  const pkgPath = new URL("../package.json", import.meta.url);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
  return pkg.version ?? "0.0.0";
}

function parseIntFlag(raw: string | boolean | undefined, name: string, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`--${name} expects an integer between ${min} and ${max}`);
  }
  return n;
}

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-") || a === "-") { positional.push(a); continue; }
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq > 0 ? a.slice(0, eq) : a;
    const key = flag === "-o" ? "out" : flag === "-h" ? "help" : flag === "-v" ? "version" : flag.replace(/^--(no-)?/, "");
    const no = flag.startsWith("--no-");
    if (BOOL_FLAGS.has(key)) {
      const on = eq < 0 || !/^(false|0|no|off)$/i.test(a.slice(eq + 1));
      flags[key] = on !== no;
    } else if (VALUE_FLAGS.has(key) && !no) {
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (!value || (eq < 0 && value.startsWith("-"))) throw new Error(`${flag} expects a value`);
      flags[key] = value;
    } else {
      throw new Error(`Unknown option ${flag} (see ply2d --help)`);
    }
  }
  return { positional, flags };
}

async function readPngFile(filePath: string): Promise<RgbaImage> {
  return decodePng(new Uint8Array(fs.readFileSync(filePath)));
}

async function readInputVolume(filePath: string, flags: Record<string, string | boolean>): Promise<Volume> {
  const ext = path.extname(filePath).toLowerCase();
  const baseName = typeof flags.name === "string" && flags.name ? flags.name : path.basename(filePath, path.extname(filePath)).replace(/\.stack$/i, "");
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const resolution = parseIntFlag(flags.resolution, "resolution", 32, 2, 256);
  const colors = parseIntFlag(flags.colors, "colors", 32, 0, 255);
  const axisUp = String(flags.up ?? "y").toLowerCase();
  if (axisUp !== "y" && axisUp !== "z") throw new Error(`--up expects y or z, got ${axisUp}`);
  const fill = flags.fill === true;
  const normals = flags.normals !== false;

  if (ext === ".vox") return parseVox(bytes, { name: baseName, normals });
  if (ext === ".ase" || ext === ".aseprite") {
    const frame = parseIntFlag(flags.frame, "frame", 0, 0, 10000);
    return parseAseprite(bytes, { name: baseName, frame, normals });
  }
  if (ext === ".glb") {
    return parseGlbToVolume(bytes, { name: baseName, resolution, colors, axisUp, fill, normals });
  }
  if (ext === ".obj") {
    const text = new TextDecoder().decode(bytes);
    const mtlMatch = text.match(/^\s*mtllib\s+(.+)$/m);
    let mtlText: string | undefined;
    if (mtlMatch) {
      const mtlPath = path.resolve(path.dirname(filePath), mtlMatch[1].trim());
      if (fs.existsSync(mtlPath)) mtlText = fs.readFileSync(mtlPath, "utf8");
    }
    return parseObjToVolume(text, { name: baseName, mtl: mtlText, resolution, colors, axisUp, fill, normals });
  }
  if (ext === ".json") {
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as SpriteStackManifest;
    if (!manifest.files?.slices) throw new Error("Manifest is missing `files.slices`");
    const dir = path.dirname(filePath);
    const sImg = await readPngFile(path.resolve(dir, manifest.files.slices));
    const nImg = manifest.files.normals ? await readPngFile(path.resolve(dir, manifest.files.normals)) : null;
    const mImg = manifest.files.materials ? await readPngFile(path.resolve(dir, manifest.files.materials)) : null;
    const eImg = manifest.files.emissive ? await readPngFile(path.resolve(dir, manifest.files.emissive)) : null;
    const h = manifest.slices ?? manifest.size?.[2] ?? 0;
    if (!Number.isInteger(h) || h < 1 || sImg.width % h !== 0) {
      throw new Error(`Manifest slice count ${h} does not divide strip width ${sImg.width}`);
    }
    const vol = decodeStripVolume(sImg, {
      name: typeof flags.name === "string" ? flags.name : manifest.name || baseName,
      w: manifest.size?.[0] ?? sImg.width / h,
      l: manifest.size?.[1] ?? sImg.height,
      h,
      pivot: manifest.pivot,
      offset: manifest.offset,
    }, { normals: nImg, materials: mImg, emissive: eImg });
    if (!nImg && normals) computeNormals(vol);
    return vol;
  }
  if (ext === ".png") {
    const slices = parseIntFlag(flags.slices, "slices", 0, 1, 1024);
    if (slices < 1) {
      throw new Error("Reading a raw .png strip requires --slices <n>");
    }
    const img = await decodePng(bytes);
    if (img.width % slices !== 0) {
      throw new Error(`PNG width ${img.width} is not divisible by --slices ${slices}`);
    }
    const vol = decodeStripVolume(img, { name: baseName, w: img.width / slices, l: img.height, h: slices });
    if (normals) computeNormals(vol);
    return vol;
  }
  throw new Error(`Unsupported input extension '${ext}' (expected .glb, .obj, .vox, .ase, .aseprite, .stack.json, or .png)`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.version) {
    process.stdout.write(`${readVersion()}\n`);
    return;
  }
  const cmd = positional[0];
  if (!cmd || flags.help) {
    process.stdout.write(HELP);
    return;
  }
  if (positional.length > 2) throw new Error(`Expected one input file, got ${positional.length - 1}: ${positional.slice(1).join(", ")}`);
  const input = positional[1];
  if (!input) {
    process.stderr.write(`Missing input file.\n\n${HELP}`);
    process.exitCode = 1;
    return;
  }
  const absIn = path.resolve(input);
  if (!fs.existsSync(absIn)) {
    throw new Error(`Input file not found: ${absIn}`);
  }
  const vol = await readInputVolume(absIn, flags);

  if (cmd === "inspect") {
    process.stdout.write(JSON.stringify({
      name: vol.name,
      size: [vol.w, vol.l, vol.h],
      slices: vol.h,
      voxels: vol.occCount,
      colors: vol.palCount,
      hasNormals: vol.vNorm !== null,
      hasSpecular: vol.hasSpec,
      hasEmissive: vol.hasEmi,
      pivot: vol.pivot,
    }, null, 2) + "\n");
    return;
  }

  if (cmd === "convert") {
    if (/[\\/]/.test(vol.name)) throw new Error(`Asset name '${vol.name}' must not contain a path; use --out for the folder and --name for the name`);
    const outDir = path.resolve(typeof flags.out === "string" && flags.out ? flags.out : ".");
    fs.mkdirSync(outDir, { recursive: true });
    const wantNormals = flags.normals !== false;
    const encoded = encodeStrip(vol, { normals: wantNormals, materials: true, emissive: true });
    const files: NonNullable<typeof encoded.manifest.files> = { slices: `${vol.name}_slices.png` };
    fs.writeFileSync(path.join(outDir, files.slices), await encodePng(encoded.slices));
    if (encoded.normals) {
      files.normals = `${vol.name}_normals.png`;
      fs.writeFileSync(path.join(outDir, files.normals), await encodePng(encoded.normals));
    }
    if (encoded.materials) {
      files.materials = `${vol.name}_materials.png`;
      fs.writeFileSync(path.join(outDir, files.materials), await encodePng(encoded.materials));
    }
    if (encoded.emissive) {
      files.emissive = `${vol.name}_emissive.png`;
      fs.writeFileSync(path.join(outDir, files.emissive), await encodePng(encoded.emissive));
    }
    if (flags.sheet !== undefined) {
      const dirs = parseIntFlag(flags.sheet, "sheet", 16, 1, 360);
      const sheet = renderSpriteSheet(vol, { directions: dirs, outline: true });
      files.sheet = `${vol.name}_sheet_${dirs}.png`;
      fs.writeFileSync(path.join(outDir, files.sheet), await encodePng(sheet));
    }
    encoded.manifest.files = files;
    const manifestName = `${vol.name}.stack.json`;
    fs.writeFileSync(path.join(outDir, manifestName), JSON.stringify(encoded.manifest, null, 2) + "\n");
    const colorUnit = vol.palCount === 1 ? "color" : "colors";
    process.stdout.write(`wrote ${manifestName} (${vol.w}x${vol.l}x${vol.h}, ${vol.occCount} voxels, ${vol.palCount} ${colorUnit})\n`);
    return;
  }

  throw new Error(`Unknown command '${cmd}' (expected 'convert' or 'inspect')`);
}

main().catch((err: unknown) => {
  process.stderr.write(`ply2d error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
