import type { RgbaImage, Volume } from "../types.js";
import { computeNormals, decodeStripVolume } from "../volume.js";
import { inflateZlib } from "./deflate.js";

const decoder = new TextDecoder();

export function isAsepriteBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 128 && bytes[4] === 0xe0 && bytes[5] === 0xa5;
}

export interface ParseAsepriteOptions {
  name?: string;
  /** Zero-based frame index to import (default 0). */
  frame?: number;
  /** Include hidden Aseprite layers as slices (default false). */
  includeHidden?: boolean;
  /** Compute smooth 3D normals automatically (default true). */
  normals?: boolean;
}

interface RawCel {
  layerIndex: number;
  x: number;
  y: number;
  opacity: number;
  w: number;
  h: number;
  pixels: Uint8Array;
}

/**
 * Parse an Aseprite `.ase` / `.aseprite` file, turning each visible layer (bottom-to-top)
 * into a Z slice of a `Volume`. Supports 32-bit RGBA, 16-bit grayscale, 8-bit indexed,
 * raw & zlib-compressed cels, and linked cels.
 */
export async function parseAseprite(input: Uint8Array | ArrayBuffer, opts: ParseAsepriteOptions = {}): Promise<Volume> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isAsepriteBytes(bytes)) {
    throw new Error("Invalid Aseprite header (expected magic 0xA5E0)");
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frameCount = dv.getUint16(6, true);
  const width = dv.getUint16(8, true);
  const height = dv.getUint16(10, true);
  const colorDepth = dv.getUint16(12, true);
  const headerFlags = dv.getUint32(14, true);
  const transparentIndex = bytes[28];
  const targetFrame = opts.frame ?? 0;

  if (!Number.isInteger(targetFrame) || targetFrame < 0 || targetFrame >= frameCount) {
    throw new RangeError(`Aseprite frame ${targetFrame} out of range (file has ${frameCount} frame(s))`);
  }
  if (colorDepth !== 32 && colorDepth !== 16 && colorDepth !== 8) {
    throw new Error(`Unsupported Aseprite color depth: ${colorDepth}`);
  }

  const layers: Array<{ name: string; visible: boolean; isImage: boolean; isTilemap: boolean; background: boolean; opacity: number }> = [];
  /** Visibility of the enclosing group at each nesting level, itself included. */
  const groupVisible: boolean[] = [];
  /** The same for opacity, 0..1. */
  const groupOpacity: number[] = [];
  let hasNewPalette = false;
  const palette = new Uint8ClampedArray(256 * 4);
  const frameCels: Array<Map<number, RawCel>> = [];

  let off = 128;
  for (let f = 0; f <= targetFrame; f++) {
    if (off + 16 > bytes.length) throw new Error(`Truncated Aseprite frame ${f}`);
    const frameBytes = dv.getUint32(off, true);
    const frameMagic = dv.getUint16(off + 4, true);
    if (frameMagic !== 0xf1fa) throw new Error(`Invalid Aseprite frame magic 0x${frameMagic.toString(16)}`);
    const oldChunks = dv.getUint16(off + 6, true);
    const newChunks = dv.getUint32(off + 12, true);
    const numChunks = newChunks !== 0 ? newChunks : oldChunks;
    const frameEnd = off + frameBytes;
    let cOff = off + 16;
    const cels = new Map<number, RawCel>();

    for (let c = 0; c < numChunks; c++) {
      if (cOff + 6 > frameEnd) throw new Error(`Truncated Aseprite chunk in frame ${f}`);
      const cSize = dv.getUint32(cOff, true);
      const cType = dv.getUint16(cOff + 4, true);
      const dStart = cOff + 6;
      const dEnd = cOff + cSize;
      if (dEnd > frameEnd) throw new Error(`Aseprite chunk 0x${cType.toString(16)} exceeds frame bounds`);

      if (cType === 0x2004 && dStart + 18 <= dEnd) {
        const flags = dv.getUint16(dStart, true);
        const layerType = dv.getUint16(dStart + 2, true);
        // Older files leave the opacity byte unset and say so in the header.
        const own = headerFlags & (layerType === 1 ? 2 : 1) ? bytes[dStart + 12] / 255 : 1;
        const nameLen = dv.getUint16(dStart + 16, true);
        const name = decoder.decode(bytes.subarray(dStart + 18, Math.min(dEnd, dStart + 18 + nameLen)));
        const level = dv.getUint16(dStart + 4, true);
        const reference = (flags & 64) !== 0;
        const visible = (flags & 1) !== 0 && !reference && (level === 0 || (groupVisible[level - 1] ?? true));
        groupVisible[level] = visible;
        const opacity = own * (level > 0 ? groupOpacity[level - 1] ?? 1 : 1);
        groupOpacity[level] = opacity;
        layers.push({ name, visible, isImage: layerType === 0 && !reference, isTilemap: layerType === 2, background: (flags & 8) !== 0, opacity });
      } else if (cType === 0x2019 && dStart + 20 <= dEnd) {
        hasNewPalette = true;
        const first = dv.getUint32(dStart + 4, true);
        const last = dv.getUint32(dStart + 8, true);
        let p = dStart + 20;
        for (let i = first; i <= last && p + 6 <= dEnd; i++) {
          const entryFlags = dv.getUint16(p, true);
          const pi = (i & 255) * 4;
          palette[pi] = bytes[p + 2];
          palette[pi + 1] = bytes[p + 3];
          palette[pi + 2] = bytes[p + 4];
          palette[pi + 3] = bytes[p + 5];
          p += 6;
          if (entryFlags & 1) {
            const nLen = dv.getUint16(p, true);
            p += 2 + nLen;
          }
        }
      } else if ((cType === 0x0004 || cType === 0x0011 || cType === 0x000b) && !hasNewPalette && dStart + 2 <= dEnd) {
        // The oldest palette holds 0..63. The file spec numbers it 0x0011, the FLC format it comes from 11.
        const scale = cType === 0x0004 ? 1 : 255 / 63;
        const packets = dv.getUint16(dStart, true);
        let p = dStart + 2, idx = 0;
        for (let pk = 0; pk < packets && p + 2 <= dEnd; pk++) {
          idx += bytes[p];
          const count = bytes[p + 1] === 0 ? 256 : bytes[p + 1];
          p += 2;
          for (let i = 0; i < count && p + 3 <= dEnd; i++, idx++) {
            const pi = (idx & 255) * 4;
            palette[pi] = bytes[p] * scale; palette[pi + 1] = bytes[p + 1] * scale; palette[pi + 2] = bytes[p + 2] * scale; palette[pi + 3] = 255;
            p += 3;
          }
        }
      } else if (cType === 0x2005 && dStart + 16 <= dEnd) {
        const layerIndex = dv.getUint16(dStart, true);
        const x = dv.getInt16(dStart + 2, true);
        const y = dv.getInt16(dStart + 4, true);
        const opacity = bytes[dStart + 6];
        const celType = dv.getUint16(dStart + 7, true);
        if (celType === 0 && dStart + 20 <= dEnd) {
          const cw = dv.getUint16(dStart + 16, true);
          const ch = dv.getUint16(dStart + 18, true);
          cels.set(layerIndex, { layerIndex, x, y, opacity, w: cw, h: ch, pixels: bytes.subarray(dStart + 20, dEnd) });
        } else if (celType === 1 && dStart + 18 <= dEnd) {
          const linkedFrame = dv.getUint16(dStart + 16, true);
          const linked = frameCels[linkedFrame]?.get(layerIndex);
          // A link shares only image data. Position and opacity are local to this frame.
          if (linked) cels.set(layerIndex, { ...linked, x, y, opacity });
        } else if (celType === 2 && dStart + 20 <= dEnd) {
          const cw = dv.getUint16(dStart + 16, true);
          const ch = dv.getUint16(dStart + 18, true);
          const pixels = await inflateZlib(bytes.subarray(dStart + 20, dEnd));
          cels.set(layerIndex, { layerIndex, x, y, opacity, w: cw, h: ch, pixels });
        }
      }
      cOff = dEnd;
    }
    frameCels.push(cels);
    off = frameEnd;
  }

  const keptLayerIndices: number[] = [];
  for (let i = 0; i < layers.length; i++) {
    if (layers[i].isTilemap && (opts.includeHidden || layers[i].visible)) {
      throw new Error(`Aseprite layer '${layers[i].name}' is a tilemap, which is not supported; convert it to a normal layer or hide it`);
    }
    if (layers[i].isImage && (opts.includeHidden || layers[i].visible)) keptLayerIndices.push(i);
  }
  const h = keptLayerIndices.length;
  if (h === 0) throw new Error("No visible image layers found in Aseprite file");

  const sw = width * h;
  const stripData = new Uint8ClampedArray(sw * height * 4);
  const cels = frameCels[targetFrame];
  const bpp = colorDepth >> 3;

  for (let z = 0; z < h; z++) {
    const li = keptLayerIndices[z];
    const cel = cels.get(li);
    if (!cel) continue;
    const xOff = z * width;
    const alpha = (cel.opacity / 255) * layers[li].opacity;
    for (let cy = 0; cy < cel.h; cy++) {
      const dy = cel.y + cy;
      if (dy < 0 || dy >= height) continue;
      for (let cx = 0; cx < cel.w; cx++) {
        const dx = cel.x + cx;
        if (dx < 0 || dx >= width) continue;
        const si = (cy * cel.w + cx) * bpp;
        const di = (dy * sw + xOff + dx) * 4;
        if (colorDepth === 32) {
          stripData[di] = cel.pixels[si];
          stripData[di + 1] = cel.pixels[si + 1];
          stripData[di + 2] = cel.pixels[si + 2];
          stripData[di + 3] = Math.round(cel.pixels[si + 3] * alpha);
        } else if (colorDepth === 16) {
          const g = cel.pixels[si];
          stripData[di] = g; stripData[di + 1] = g; stripData[di + 2] = g;
          stripData[di + 3] = Math.round(cel.pixels[si + 1] * alpha);
        } else {
          const idx = cel.pixels[si];
          if (idx === transparentIndex && !layers[li].background) continue;
          const pi = idx * 4;
          stripData[di] = palette[pi];
          stripData[di + 1] = palette[pi + 1];
          stripData[di + 2] = palette[pi + 2];
          stripData[di + 3] = Math.round(palette[pi + 3] * alpha);
        }
      }
    }
  }

  const strip: RgbaImage = { width: sw, height, data: stripData };
  const vol = decodeStripVolume(strip, { name: opts.name ?? "aseprite", w: width, l: height, h });
  if (opts.normals ?? true) computeNormals(vol);
  return vol;
}
