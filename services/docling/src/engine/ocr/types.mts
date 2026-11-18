// docling-pdf 2.45.7 ocr.rs:63-290, original option parsing and model switch.
import {flag, nonempty} from '../env.mts';
import {langArg} from '../tesseract.mts';
const trim = (text: string): string => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const lower = (text: string): string => text.replace(/[A-Z]/g, character => character.toLowerCase());
export type OcrLang = 'en' | 'ch';
export const OcrLang = {
  ACCEPTED: 'en | ch, or a BCP-47 tag for English or Chinese such as en-US, eng, zh, zh-Hans, zh-TW',
  parse(text: string): OcrLang | null {
    const token = lower(trim(text)), tag = trim(token.startsWith('iso:') ? token.slice(4) : token), primary = tag.split(/[-_]/u)[0] ?? '';
    return ['en', 'eng', 'english'].includes(primary) ? 'en' : ['ch', 'chinese_cht', 'zh', 'zho', 'chi', 'cmn', 'chinese', 'ch_sim', 'ch_tra'].includes(primary) ? 'ch' : null;
  },
  fromEnv(): OcrLang {
    const raw = nonempty('DOCLING_RS_OCR_LANG'); if (raw === null) return 'en';
    const lang = OcrLang.parse(raw);
    if (lang !== null) return lang;
    console.error(`docling-pdf: DOCLING_RS_OCR_LANG=${JSON.stringify(raw)} names no language the en/ch recognizers read (${OcrLang.ACCEPTED}); using en`);
    return 'en';
  },
};
export type OcrMode = 'default' | 'full_page' | 'layout_regions' | 'pdf_aware_layout_regions';
export const OcrMode = {
  parse(text: string): OcrMode | null {
    const token = lower(trim(text)); return ['default', 'full_page', 'layout_regions', 'pdf_aware_layout_regions'].includes(token) ? token as OcrMode : null;
  },
  fromEnv(): OcrMode {
    const raw = nonempty('DOCLING_RS_OCR_MODE'); if (raw === null) return 'default';
    const mode = OcrMode.parse(raw); if (mode !== null) return mode;
    console.error(`docling-pdf: DOCLING_RS_OCR_MODE=${JSON.stringify(raw)} is not default|full_page|layout_regions|pdf_aware_layout_regions; using default`); return 'default';
  },
  forcesFullPage(mode: OcrMode): boolean {return mode === 'full_page' || mode === 'layout_regions';},
};
export type OcrEngine = 'ppocr' | 'tesseract';
export const OcrEngine = {
  ACCEPTED: 'ppocr | tesseract',
  parse(text: string): OcrEngine | null {
    const token = lower(trim(text));
    return ['ppocr', 'pp-ocr', 'pp_ocr', 'rapidocr', 'onnx', 'default'].includes(token) ? 'ppocr'
      : ['tesseract', 'tesseract_cli', 'tesseract-cli', 'tesserocr'].includes(token) ? 'tesseract' : null;
  },
  fromEnv(): OcrEngine {
    const raw = nonempty('DOCLING_RS_OCR_ENGINE'); if (raw === null) return 'ppocr';
    const engine = OcrEngine.parse(raw); if (engine !== null) return engine;
    console.error(`docling-pdf: DOCLING_RS_OCR_ENGINE=${JSON.stringify(raw)} is not ppocr|tesseract; using ppocr`); return 'ppocr';
  },
  validateLang(engine: OcrEngine, raw: string): void {
    if (engine === 'ppocr') {if (OcrLang.parse(raw) === null) throw new Error(`ocr_lang ${JSON.stringify(raw)} names no language the OCR models read (${OcrLang.ACCEPTED})`);}
    else langArg(raw);
  },
};
export function positiveScaleEnv(name: string): number | null {
  const raw = nonempty(name); if (raw === null) return null;
  // Number's empty-string/coercion grammar is not Rust's f32 FromStr grammar.
  const parsed = /^[+-]?(?:(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|inf(?:inity)?|NaN)$/iu.test(raw) ? Math.fround(Number(raw)) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  console.error(`docling-pdf: ${name}=${JSON.stringify(raw)} is not a positive number; ignored`); return null;
}
export function scaleFromEnv(): number | null {return positiveScaleEnv('DOCLING_RS_OCR_SCALE');}
export function pictureScaleFromEnv(): number | null {return positiveScaleEnv('DOCLING_RS_PICTURE_OCR_SCALE');}
export function textlineOrientationFromEnv(): boolean {return flag('DOCLING_RS_OCR_TEXTLINE_ORIENTATION');}
let detectorLines: boolean | undefined;
export function detLines(): boolean {
  if (detectorLines !== undefined) return detectorLines;
  const raw = nonempty('DOCLING_RS_OCR_LINES') ?? '', value = lower(trim(raw));
  if (['', 'det', 'detector', 'auto'].includes(value)) return detectorLines = true;
  if (['projection', 'proj', 'off'].includes(value)) return detectorLines = false;
  console.error(`docling-pdf: DOCLING_RS_OCR_LINES=${JSON.stringify(raw)} is not det|projection; using det`); return detectorLines = true;
}
