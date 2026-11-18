// Original docling-pdf/orient.rs production algorithm (MIT).
import type {RgbImage} from '../image-preprocessing.mts';
import type {Recognizer} from './pipeline/worker.mts';
import type {OcrModel} from './ocr.mts';
import type {DetBox} from './ocr-det.mts';
import {prepRegionLines, prepRegionLinesDet} from './ocr-prep.mts';
import {rotate180, rotate270} from './imageops.mts';
import {nonempty} from './env.mts';
import {timed, timedAsync} from './timing.mts';
import {f32 as f} from './document/f32.mts';
const PROBES = 6, UPRIGHT_CONF = f(0.9), UPRIGHT_CHARS = 20, OVERTURN = f(1.2), CONF_MARGIN = f(0.1), MIN_CHARS = 8, MIN_CONF = f(0.55);
interface Score {weighted: number; chars: number;}
const mean = (score: Score): number => score.chars === 0 ? 0 : f(score.weighted / f(score.chars));
export function enabled(): boolean {
  const raw = nonempty('DOCLING_RS_OCR_ORIENTATION') ?? '', value = raw.trim().replace(/[A-Z]/g, c => c.toLowerCase());
  if (['', 'auto', 'on', '1', 'true'].includes(value)) return true;
  if (['off', '0', 'false', 'none'].includes(value)) return false;
  console.error(`docling-pdf: DOCLING_RS_OCR_ORIENTATION=${JSON.stringify(raw)} is not auto|off; using auto`); return true;
}
async function probe(image: RgbImage, ocr: OcrModel, boxes: readonly DetBox[]): Promise<Score> {
  const region = {label: 'text', score: 1, l: 0, t: 0, r: f(image.width), b: f(image.height)};
  const [, lines] = timed('orient.prep', () => boxes.length ? prepRegionLinesDet(image, [region], 1, boxes) : prepRegionLines(image, [region], 1));
  const order = lines.map((_, i) => i).sort((a, b) => lines[b]!.w - lines[a]!.w || a - b).slice(0, PROBES).sort((a, b) => a - b);
  const probes = order.reverse().map(index => {const line = lines[index]!; const last = lines.pop()!; if (index < lines.length) lines[index] = last; return line;});
  const [weighted, chars] = await timedAsync('orient.score', () => ocr.scoreLines(probes));
  return {weighted, chars};
}
export function rotateBoxes(boxes: readonly DetBox[], width: number, height: number, degrees: number): DetBox[] {
  const point = ([x, y]: readonly [number, number]): [number, number] => degrees === 90 ? [y, f(width - x)] : degrees === 180 ? [f(width - x), f(height - y)] : degrees === 270 ? [f(height - y), x] : [x, y];
  return boxes.map(box => {
    const [l, t, r, b] = degrees === 90 ? [box.t, f(width - box.r), box.b, f(width - box.l)]
      : degrees === 180 ? [f(width - box.r), f(height - box.b), f(width - box.l), f(height - box.t)]
      : degrees === 270 ? [f(height - box.b), box.l, f(height - box.t), box.r] : [box.l, box.t, box.r, box.b];
    return {...box, l, t, r, b, quad: [point(box.quad[0]), point(box.quad[1]), point(box.quad[2]), point(box.quad[3])]};
  });
}
export async function detect(image: RgbImage, recognizer: Recognizer, scale: number, boxes: readonly DetBox[]): Promise<number> {
  const model = recognizer.model;
  if ('detectOrientation' in model) return await model.detectOrientation(image, scale) ?? 0;
  try {
    const upright = await probe(image, model, boxes);
    if (upright.chars >= UPRIGHT_CHARS && mean(upright) >= UPRIGHT_CONF) return 0;
    const hypotheses: [number, RgbImage][] = [[90, rotate270(image)], [180, rotate180(image)], [270, rotate180(rotate270(image))]];
    let bestDegree = 0, best: Score = {weighted: 0, chars: 0};
    for (const [degree, rotated] of hypotheses) {
      const score = await probe(rotated, model, rotateBoxes(boxes, f(image.width), f(image.height), degree));
      if (score.weighted > best.weighted) {bestDegree = degree; best = score;}
    }
    return bestDegree !== 0 && best.chars >= MIN_CHARS && mean(best) >= MIN_CONF
      && best.weighted > f(OVERTURN * upright.weighted) && mean(best) >= f(mean(upright) + CONF_MARGIN) ? bestDegree : 0;
  } catch {return 0; /* Original orientation failures preserve the unrotated page. */}
}
