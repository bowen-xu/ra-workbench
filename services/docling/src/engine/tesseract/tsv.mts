// tesseract.rs TSV and crop ownership algorithms (MIT).
import type {RgbImage} from '../../image-preprocessing.mts';
import type {Region} from '../layout/types.mts';
import {cropImm} from '../imageops.mts';
import {encodeRgbPng} from '../image-codec.mts';
import {f32 as f, f32Max, f32Min, f32ToU32, f32Round} from '../document/f32.mts';
export interface Word {block: number; par: number; line: number; l: number; t: number; r: number; b: number; conf: number; text: string;}
export type Unit = [number, number, number, number, string, number];
export interface Crop {ox: number; oy: number; png: Uint8Array; bounds: [number, number, number, number];}
function integer(text: string | undefined): number {
  const raw = text?.trim() ?? ''; if (!/^\+?\d+$/u.test(raw)) return 0;
  const n = Number(raw); return Number.isInteger(n) && n <= 0xffff_ffff ? n : 0;
}
function float(text: string | undefined): number {
  const raw = text?.trim() ?? '';
  if (!/^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|inf(?:inity)?|nan)$/iu.test(raw)) return 0;
  const token = raw.toLowerCase(); return token.includes('inf') ? raw.startsWith('-') ? -Infinity : Infinity : f(Number(raw));
}
export function parseTsv(tsv: string): Word[] {
  const [header, ...rows] = tsv.split(/\r?\n/u); if (header === undefined) return [];
  const columns = header.split('\t'), names = ['level', 'block_num', 'par_num', 'line_num', 'left', 'top', 'width', 'height', 'conf', 'text'];
  const indices = names.map(name => columns.indexOf(name)); if (indices.some(i => i < 0)) return [];
  const [level, block, par, line, left, top, width, height, confidence, text] = indices;
  const words: Word[] = [];
  for (const row of rows) {
    const fields = row.split('\t'); if (fields.length <= text! || fields[level!] !== '5') continue;
    const content = fields[text!]!.trim(); if (!content) continue;
    const l = float(fields[left!]), t = float(fields[top!]), conf = float(fields[confidence!]);
    words.push({block: integer(fields[block!]), par: integer(fields[par!]), line: integer(fields[line!]), l, t,
      r: f(l + float(fields[width!])), b: f(t + float(fields[height!])), conf: Math.min(100, Math.max(0, conf)), text: content});
  }
  return words;
}
export function groupLines(words: readonly Word[]): Unit[] {
  const output: Unit[] = []; let key: string | null = null, n = 0;
  for (const word of words) {
    const next = `${word.block}/${word.par}/${word.line}`;
    if (key === next) {
      const last = output.at(-1)!;
      last[0] = f32Min(last[0], word.l); last[1] = f32Min(last[1], word.t);
      last[2] = f32Max(last[2], word.r); last[3] = f32Max(last[3], word.b);
      last[4] += ' ' + word.text; last[5] = f(f(f(last[5] * n) + f(word.conf / 100)) / f(n + 1)); n = f(n + 1);
    } else {key = next; n = 1; output.push([word.l, word.t, word.r, word.b, word.text, f(word.conf / 100)]);}
  }
  return output;
}
export function wordUnits(words: readonly Word[]): Unit[] {return words.map(w => [w.l, w.t, w.r, w.b, w.text, f(w.conf / 100)]);}
const CROP_PAD = 6, CROP_PAD_RATIO = f(0.3), CROP_PAD_MAX = 48;
export function cropPad(height: number): number {return f32ToU32(f32Min(f32Max(f32Round(f(height * CROP_PAD_RATIO)), CROP_PAD), CROP_PAD_MAX));}
export function cropPng(image: RgbImage, region: Region, scale: number): Crop | null {
  const bounds: [number, number, number, number] = [f(region.l * scale), f(region.t * scale), f(region.r * scale), f(region.b * scale)];
  const pad = cropPad(f(bounds[3] - bounds[1]));
  const l = Math.max(0, f32ToU32(f32Max(bounds[0], 0)) - pad), t = Math.max(0, f32ToU32(f32Max(bounds[1], 0)) - pad);
  const r = Math.min(image.width, f32ToU32(f32Max(bounds[2], 0)) + pad), b = Math.min(image.height, f32ToU32(f32Max(bounds[3], 0)) + pad);
  if (r <= l || b <= t) return null;
  try {return {ox: l, oy: t, png: encodeRgbPng(cropImm(image, l, t, r - l, b - t)), bounds};} catch {return null;}
}
export function unitInRegion(crop: Crop, [l, t, r, b]: Unit): boolean {
  const cx = f(f(crop.ox) + f(f(l + r) / 2)), cy = f(f(crop.oy) + f(f(t + b) / 2)), [bl, bt, br, bb] = crop.bounds;
  return cx >= f(bl - CROP_PAD) && cx <= f(br + CROP_PAD) && cy >= f(bt - CROP_PAD) && cy <= f(bb + CROP_PAD);
}
export function parseOsd(output: string): number | null {
  const line = output.split(/\r?\n/u).map(l => l.trim()).find(l => l.startsWith('Orientation in degrees:'));
  if (line === undefined) return null;
  const raw = line.slice('Orientation in degrees:'.length).trim(); if (!/^\+?\d+$/u.test(raw)) return null;
  const degrees = Number(raw); return [0, 90, 180, 270].includes(degrees) ? degrees : null;
}
