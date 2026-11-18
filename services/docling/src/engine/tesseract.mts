// Original tesseract.rs CLI engine (MIT). No project-owned native executable.
import {spawn} from 'node:child_process';
import type {RgbImage} from '../image-preprocessing.mts';
import type {Region} from './layout/types.mts';
import type {TextCell} from './pdfium-backend/page.mts';
import {nonempty, positiveInteger, flag} from './env.mts';
import {isTextLabel} from './ocr-prep.mts';
import {isTableLike} from './assembly/overlap.mts';
import {timed, timedAsync} from './timing.mts';
import {encodeRgbPng} from './image-codec.mts';
import {f32 as f, f32Max, f32Round, f32ToU32} from './document/f32.mts';
import {parseTsv, groupLines, wordUnits, cropPng, unitInRegion, parseOsd, type Crop, type Word, type Unit} from './tesseract/tsv.mts';
export {langArg} from './tesseract/language.mts';
export class TesseractOptions {
  constructor(readonly cmd: string, readonly lang: string | null, readonly psm: number | null, readonly tessdataDir: string | null) {}
  static fromEnv(language: string | null): TesseractOptions {
    const raw = nonempty('DOCLING_RS_TESSERACT_PSM'), value = raw !== null && /^\+?\d+$/u.test(raw.trim()) ? Number(raw.trim()) : NaN;
    const psm = value >= 0 && value <= 13 && Number.isInteger(value) ? value : null;
    if (raw !== null && psm === null) console.error(`docling-pdf: DOCLING_RS_TESSERACT_PSM=${JSON.stringify(raw)} is not a page segmentation mode 0-13; using Tesseract's default`);
    return new TesseractOptions(nonempty('DOCLING_TESSERACT') ?? 'tesseract', language, psm, nonempty('DOCLING_RS_TESSDATA_DIR'));
  }
}
interface ProcessOutput {stdout: Buffer; stderr: Buffer; code: number | null; signal: NodeJS.Signals | null;}
function runCommand(command: string, args: string[], input: Uint8Array | null, captureErrors: boolean, singleThread: boolean): Promise<ProcessOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {env: singleThread ? {...process.env, OMP_THREAD_LIMIT: '1'} : process.env,
      stdio: [input === null ? 'ignore' : 'pipe', 'pipe', captureErrors ? 'pipe' : 'ignore']});
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    child.stdout?.on('data', (bytes: Buffer) => stdout.push(bytes)); child.stderr?.on('data', (bytes: Buffer) => stderr.push(bytes));
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), code, signal}));
    // Both output and input pipes are live concurrently; failed writes do not
    // replace the original child status (Rust ignored writer.join()'s result).
    child.stdin?.on('error', () => {});
    if (input !== null) child.stdin?.end(input);
  });
}
export class TesseractOcr {
  private readonly operations = new Set<Promise<unknown>>();
  private closed = false;
  private constructor(private readonly options: TesseractOptions, private readonly lanes: number, private readonly hasOsd: boolean) {}
  static async load(options: TesseractOptions, requestedLanes: number): Promise<TesseractOcr> {
    const lanes = Math.max(1, Math.min(16, positiveInteger('DOCLING_RS_OCR_SESSIONS') ?? requestedLanes));
    let version: ProcessOutput;
    try {version = await runCommand(options.cmd, ['--version'], null, true, false);}
    catch (cause) {throw new Error(`tesseract binary ${JSON.stringify(options.cmd)} not runnable (${String(cause)}); install tesseract-ocr or point DOCLING_TESSERACT at it`, {cause});}
    const banner = [version.stdout.toString('utf8').trim(), version.stderr.toString('utf8').trim()].find(s => s.length)?.split(/\r?\n/u)[0] ?? '';
    const args = ['--list-langs']; if (options.tessdataDir !== null) args.push('--tessdata-dir', options.tessdataDir);
    const list = await runCommand(options.cmd, args, null, true, false);
    const installed = list.stdout.toString('utf8').split(/\r?\n/u).slice(1).map(line => line.trim().replaceAll('\\', '/')).filter(Boolean);
    if (!installed.length) throw new Error(`${banner}: no traineddata found (tesseract --list-langs printed nothing); install a language pack (e.g. tesseract-ocr-eng) or set DOCLING_RS_TESSDATA_DIR / TESSDATA_PREFIX`);
    const wanted = (options.lang ?? 'eng').split('+'), missing = wanted.filter(stem => !installed.includes(stem));
    if (missing.length) throw new Error(`${banner}: no traineddata for ${missing.join(', ')} (installed: ${installed.join(', ')}); install the language pack or pick an installed one with ocr_lang`);
    return new TesseractOcr(options, lanes, installed.includes('osd'));
  }
  private own<Value>(operation: () => Promise<Value>): Promise<Value> {
    if (this.closed) return Promise.reject(new Error('tesseract: engine is closed'));
    const promise = operation(); this.operations.add(promise); return promise.finally(() => this.operations.delete(promise));
  }
  private args(): string[] {return this.options.tessdataDir === null ? [] : ['--tessdata-dir', this.options.tessdataDir];}
  private async run(args: string[], png: Uint8Array): Promise<string> {
    const output = await runCommand(this.options.cmd, args, png, false, true);
    if (output.code !== 0) throw new Error(`tesseract exited with ${output.signal === null ? output.code : output.signal}`);
    return output.stdout.toString('utf8');
  }
  private async recognize(png: Uint8Array, dpi: number): Promise<Word[]> {
    const args = this.args(); if (this.options.lang !== null) args.push('-l', this.options.lang);
    if (this.options.psm !== null) args.push('--psm', String(this.options.psm));
    args.push('--dpi', String(dpi), 'stdin', 'stdout', 'tsv'); return parseTsv(await this.run(args, png));
  }
  private async recognizeAll(jobs: Crop[], scale: number, units: (words: readonly Word[]) => Unit[]): Promise<[TextCell, number][]> {
    const dpi = f32ToU32(f32Max(f32Round(f(scale * 72)), 1)), lanes = Math.max(1, Math.min(this.lanes, jobs.length));
    let next = 0; const results: Word[][] = jobs.map(() => []);
    await Promise.all(Array.from({length: lanes}, async () => {
      for (;;) {
        const i = next++, job = jobs[i]; if (job === undefined) break;
        try {results[i] = await this.recognize(job.png, dpi);}
        catch (cause) {if (flag('DOCLING_RS_DEBUG')) console.error(`docling-pdf: tesseract: crop ${i}: ${String(cause)}; no text`);}
      }
    }));
    const cells: [TextCell, number][] = [];
    jobs.forEach((job, i) => {for (const unit of units(results[i]!)) {
      if (!unitInRegion(job, unit)) continue;
      const [l, t, r, b, raw, conf] = unit, text = raw.trim(); if (!text) continue;
      cells.push([{text, l: f(f(f(job.ox) + l) / scale), t: f(f(f(job.oy) + t) / scale), r: f(f(f(job.ox) + r) / scale), b: f(f(f(job.oy) + b) / scale)}, conf]);
    }});
    return cells;
  }
  private crops(image: RgbImage, regions: readonly Region[], scale: number, keep: (label: string) => boolean): Crop[] {
    return regions.filter(region => keep(region.label)).flatMap(region => {const crop = cropPng(image, region, scale); return crop === null ? [] : [crop];});
  }
  ocrPage(image: RgbImage, regions: readonly Region[], scale: number): Promise<[TextCell, number][]> {
    return this.own(async () => {const jobs = timed('ocr.prep', () => this.crops(image, regions, scale, isTextLabel)); return timedAsync('ocr.rec', () => this.recognizeAll(jobs, scale, groupLines));});
  }
  ocrTableWords(image: RgbImage, regions: readonly Region[], scale: number): Promise<[TextCell, number][]> {
    return this.own(() => this.recognizeAll(this.crops(image, regions, scale, isTableLike), scale, wordUnits));
  }
  detectOrientation(image: RgbImage, scale: number): Promise<number | null> {
    return this.own(async () => {
      if (!this.hasOsd) return null;
      try {
        const png = encodeRgbPng(image), dpi = f32ToU32(f32Max(f32Round(f(scale * 72)), 1));
        return parseOsd(await this.run([...this.args(), '--psm', '0', '-l', 'osd', '--dpi', String(dpi), 'stdin', 'stdout'], png));
      } catch (cause) {if (flag('DOCLING_RS_DEBUG')) console.error(`docling-pdf: tesseract OSD failed (${String(cause)}); assuming upright`); return null;}
    });
  }
  async close(): Promise<void> {this.closed = true; while (this.operations.size) await Promise.allSettled([...this.operations]);}
}
