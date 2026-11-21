/** Original deployment-first/host-font fallback resolver (docling-pdf, MIT). */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname, basename, delimiter } from 'node:path';
import * as ttfParser from './ttf-parser-compat.mts';
import { resolveAsset } from '../../assets.mts';
import { flag, nonempty, debugLog } from '../../env.mts';

export type Family = 'Sans' | 'Serif' | 'Mono' | 'Symbol' | 'Dingbats' | 'Cjk';
export interface Style { family: Family; bold: boolean; italic: boolean }
export interface FallbackFace { data: Uint8Array; path: string }
interface Index { files: Map<string, string> }
interface HostDirs { home: string | null; windir: string | null }
let fontIndex: Index | undefined;
const cache = new Map<string, FallbackFace | null>();
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, c => c.toLowerCase());

function index(): Index {
  if (fontIndex === undefined) {
    const files = new Map<string, string>();
    for (const dir of fontDirs()) scan(dir, 0, files);
    fontIndex = { files };
  }
  return fontIndex;
}

function fontDirs(): string[] {
  const system = nonempty('DOCLING_RS_SYSTEM_FONTS') === null || flag('DOCLING_RS_SYSTEM_FONTS');
  return fontDirsFrom(resolveAsset('.models/fonts'), nonempty('DOCLING_RS_FONT_DIRS'),
    system ? { home: process.env['HOME'] ?? null, windir: process.env['WINDIR'] ?? null } : null);
}

export function fontDirsFrom(models: string, extra: string | null, host: HostDirs | null): string[] {
  const dirs = [models];
  if (extra !== null) dirs.push(...extra.split(delimiter));
  if (host === null) return dirs;
  if (host.home !== null) dirs.push(join(host.home, '.fonts'), join(host.home, '.local/share/fonts'), join(host.home, 'Library/Fonts'));
  dirs.push('/usr/share/fonts', '/usr/local/share/fonts', '/usr/X11R6/lib/X11/fonts', '/Library/Fonts',
    '/System/Library/Fonts', '/System/Library/Fonts/Supplemental', 'C:\\Windows\\Fonts');
  if (host.windir !== null) dirs.push(join(host.windir, 'Fonts'));
  return dirs;
}

function scan(dir: string, depth: number, files: Map<string, string>): void {
  if (depth > 4) return;
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  for (const entry of entries) {
    const path = join(dir, entry);
    let isDirectory: boolean;
    try { isDirectory = statSync(path).isDirectory(); } catch { isDirectory = false; }
    if (isDirectory) { scan(path, depth + 1, files); continue; }
    const ext = asciiLower(extname(path).slice(1));
    if (!['ttf', 'otf', 'ttc'].includes(ext)) continue;
    const stem = basename(path, extname(path));
    const key = asciiLower(stem).replace(/[ _]/g, '');
    if (!files.has(key)) files.set(key, path);
  }
}

function candidates(style: Style): string[] {
  const suffixDash = (regular: string, bold: string, italic: string, boldItalic: string): string =>
    style.bold ? (style.italic ? boldItalic : bold) : (style.italic ? italic : regular);
  const out: string[] = [];
  const push = (s: string): void => { out.push(asciiLower(s).replace(/[ _]/g, '')); };
  switch (style.family) {
    case 'Sans':
      push(`LiberationSans-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push(`arial${suffixDash('', 'bd', 'i', 'bi')}`);
      push(`Arial${suffixDash('', ' Bold', ' Italic', ' Bold Italic')}`);
      push(`NimbusSans-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push(`DejaVuSans${suffixDash('', '-Bold', '-Oblique', '-BoldOblique')}`);
      push(`FreeSans${suffixDash('', 'Bold', 'Oblique', 'BoldOblique')}`);
      push(`NotoSans-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push('Helvetica'); push('DejaVuSans'); push('LiberationSans-Regular');
      break;
    case 'Serif':
      push(`LiberationSerif-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push(`times${suffixDash('', 'bd', 'i', 'bi')}`);
      push(`Times New Roman${suffixDash('', ' Bold', ' Italic', ' Bold Italic')}`);
      push(`NimbusRoman-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push(`DejaVuSerif${suffixDash('', '-Bold', '-Italic', '-BoldItalic')}`);
      push(`FreeSerif${suffixDash('', 'Bold', 'Italic', 'BoldItalic')}`);
      push(`NotoSerif-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push('Times'); push('DejaVuSerif'); push('LiberationSerif-Regular');
      break;
    case 'Mono':
      push(`LiberationMono-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push(`cour${suffixDash('', 'bd', 'i', 'bi')}`);
      push(`Courier New${suffixDash('', ' Bold', ' Italic', ' Bold Italic')}`);
      push(`NimbusMonoPS-${suffixDash('Regular', 'Bold', 'Italic', 'BoldItalic')}`);
      push(`DejaVuSansMono${suffixDash('', '-Bold', '-Oblique', '-BoldOblique')}`);
      push(`FreeMono${suffixDash('', 'Bold', 'Oblique', 'BoldOblique')}`);
      push('Courier'); push('DejaVuSansMono'); push('LiberationMono-Regular');
      break;
    case 'Symbol': for (const n of ['StandardSymbolsPS', 'Symbol', 'symbol', 'DejaVuSans']) push(n); break;
    case 'Dingbats': for (const n of ['D050000L', 'Dingbats', 'ZapfDingbats', 'DejaVuSans']) push(n); break;
    case 'Cjk':
      for (const n of ['NotoSansCJK-Regular', 'NotoSansCJKjp-Regular', 'NotoSansCJKsc-Regular', 'DroidSansFallbackFull',
        'DroidSansFallback', 'wqy-microhei', 'wqy-zenhei', 'fonts-japanese-gothic', 'ipag', 'msgothic', 'simsun', 'PingFang', 'DejaVuSans']) push(n);
      break;
  }
  return out;
}

export function face(style: Style): FallbackFace | null {
  const key = `${style.family}:${style.bold}:${style.italic}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const idx = index();
  let found: FallbackFace | null = null;
  for (const cand of candidates(style)) {
    const path = idx.files.get(cand);
    if (path === undefined) continue;
    let data: Uint8Array;
    try { data = readFileSync(path); } catch { continue; }
    if (ttfParser.Face.parse(data, 0) !== null) { found = { data, path }; break; }
  }
  if (found === null && (style.bold || style.italic)) found = face({ family: style.family, bold: false, italic: false });
  else debugLog(`docling-pdf fallback font: ${style.family} bold=${style.bold} italic=${style.italic} → ${found?.path ?? 'none'}`);
  cache.set(key, found);
  return found;
}

export function styleFor(baseFont: string, flags: bigint | null, serifHint: boolean | null): Style {
  const name = asciiLower(baseFont);
  const stylePart = name.split(/[-,]/, 2)[1] ?? '';
  const bold = stylePart.includes('bold') || name.includes('bold') || name.includes('black') || name.includes('heavy')
    || name.includes('semibold') || (flags !== null && (flags & (1n << 18n)) !== 0n);
  const italic = name.includes('italic') || name.includes('oblique') || (flags !== null && (flags & (1n << 6n)) !== 0n);
  let family: Family;
  if (name.includes('symbol')) family = 'Symbol';
  else if (name.includes('dingbat') || name.includes('wingding')) family = 'Dingbats';
  else if (['courier', 'mono', 'consolas', 'menlo'].some(n => name.includes(n)) || (flags !== null && (flags & 1n) !== 0n && !name.includes('arial'))) family = 'Mono';
  else if (['times', 'georgia', 'garamond', 'book', 'palatino', 'century', 'cambria', 'minion', 'nimbusrom', 'roman'].some(n => name.includes(n))
    || (name.includes('serif') && !name.includes('sans')) || (name.startsWith('cm') && ['cmr', 'cmbx', 'cmti'].some(n => name.startsWith(n)))) family = 'Serif';
  else if (['arial', 'helvetica', 'verdana', 'calibri', 'sans', 'tahoma', 'segoe'].some(n => name.includes(n))) family = 'Sans';
  else if (serifHint === true || (flags !== null && (flags & 2n) !== 0n)) family = 'Serif';
  else family = 'Sans';
  return { family, bold, italic };
}
