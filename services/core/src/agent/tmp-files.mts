// Core-owned ephemeral visual scratch store for `source://tmp/<filename>`.
// Stored strictly on local cache disk (never in SQLite) with automatic TTL & count pruning.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ContentPart, ModelMessage } from '@research-assistant/agent-core/model';
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ensureProcessFontsRegistered, normalizeSvgFontFamilies } from '../fonts/index.mts';

const execFileAsync = promisify(execFile);

export const TMP_SOURCE_PREFIX = 'source://tmp/';
export const EPHEMERAL_VISUAL_MARKER = '[source://tmp visual inspection]';

const SAFE_TMP_FILENAME_RE = /^([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})\.(png|jpg|jpeg|webp)$/u;
const TMP_IMAGE_URL_RE = /source:\/\/tmp\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\.(?:png|jpg|jpeg|webp)/gu;

const MAX_TMP_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TMP_SVG_BYTES = 8 * 1024 * 1024;
const MAX_TMP_FILES = 128;
const TMP_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_HYDRATED_IMAGES = 3;
const DEFAULT_MAX_HYDRATED_BYTES = 1_500_000;

export type EphemeralImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface EphemeralImageInput {
  readonly mediaType: string;
  readonly base64: string;
  readonly label?: string;
  readonly nameHint?: string;
  readonly maxWidth?: number;
}

export interface StoredTmpImageMeta {
  readonly path: string;
  readonly mediaType: EphemeralImageMediaType;
  readonly byteSize: number;
  readonly label?: string;
}

export interface LoadedTmpImage extends StoredTmpImageMeta {
  readonly bytes: Uint8Array;
}

interface SharpLike {
  (input: Buffer, options?: { density?: number }): {
    flatten(opts: { background: { r: number; g: number; b: number } }): ReturnType<SharpLike>;
    resize(opts: { width?: number; height?: number; fit?: string; withoutEnlargement?: boolean }): ReturnType<SharpLike>;
    png(opts?: { compressionLevel?: number }): { toBuffer(): Promise<Buffer> };
  };
}

let cachedSharp: SharpLike | null | undefined;

function loadSharp(): SharpLike | null {
  if (cachedSharp !== undefined) return cachedSharp;
  try {
    const req = createRequire(import.meta.url);
    cachedSharp = req('sharp') as SharpLike;
    return cachedSharp;
  } catch {
    // Also probe pnpm's hoisted node_modules in monorepo dev environments.
    try {
      const req = createRequire(path.resolve(process.cwd(), 'package.json'));
      cachedSharp = req('sharp') as SharpLike;
      return cachedSharp;
    } catch {
      const roots = [path.dirname(fileURLToPath(import.meta.url)), process.cwd()];
      for (const start of roots) {
        let cursor = path.resolve(start);
        for (let depth = 0; depth < 8; depth += 1) {
          const hoisted = path.join(cursor, 'node_modules', '.pnpm', 'node_modules', 'sharp');
          if (existsSync(hoisted)) {
            try {
              const req = createRequire(path.join(hoisted, 'package.json'));
              cachedSharp = req(hoisted) as SharpLike;
              return cachedSharp;
            } catch {
              // Keep probing parent directories.
            }
          }
          const parent = path.dirname(cursor);
          if (parent === cursor) break;
          cursor = parent;
        }
      }
      cachedSharp = null;
      return null;
    }
  }
}

function mediaTypeForExt(ext: string): EphemeralImageMediaType {
  switch (ext.toLowerCase()) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    default:
      return 'image/png';
  }
}

function extForMediaType(mediaType: EphemeralImageMediaType): string {
  switch (mediaType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    default:
      return 'png';
  }
}

export function isTmpSourceUrl(value: string): boolean {
  return value.startsWith(TMP_SOURCE_PREFIX);
}

export function parseTmpSourceUrl(sourceUrl: string): { readonly filename: string; readonly mediaType: EphemeralImageMediaType } | null {
  if (!sourceUrl.startsWith(TMP_SOURCE_PREFIX)) return null;
  const filename = sourceUrl.slice(TMP_SOURCE_PREFIX.length);
  const match = SAFE_TMP_FILENAME_RE.exec(filename);
  if (!match) return null;
  return {
    filename,
    mediaType: mediaTypeForExt(match[2]!),
  };
}

function sanitizeNameHint(hint: string | undefined): string {
  if (!hint) return 'img';
  const cleaned = hint
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48);
  return cleaned.length > 0 && /^[a-z0-9]/u.test(cleaned) ? cleaned : 'img';
}

function wrapSquareWhiteSvg(svgText: string): string {
  const vbMatch = /\bviewBox\s*=\s*["']\s*(-?[\d.]+)\s+(-?[\d.]+)\s+([\d.]+)\s+([\d.]+)\s*["']/iu.exec(svgText);
  const wMatch = /\bwidth\s*=\s*["']\s*([\d.]+)/iu.exec(svgText);
  const hMatch = /\bheight\s*=\s*["']\s*([\d.]+)/iu.exec(svgText);
  const width = Math.max(100, Math.round(Number(vbMatch?.[3] ?? wMatch?.[1] ?? 900)));
  const height = Math.max(100, Math.round(Number(vbMatch?.[4] ?? hMatch?.[1] ?? 600)));
  const pad = 20;
  const side = Math.max(width, height) + pad * 2;
  const ox = Math.round((side - width) / 2);
  const oy = Math.round((side - height) / 2);
  const stripped = svgText.replace(/^<\?xml[^>]*>\s*/u, '');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}">`,
    `<rect x="0" y="0" width="${side}" height="${side}" fill="#ffffff"/>`,
    `<g transform="translate(${ox},${oy})">${stripped}</g>`,
    `</svg>`,
  ].join('\n');
}

export async function rasterizeSvgToPng(svgBytes: Uint8Array, maxWidth = 1400): Promise<Uint8Array | null> {
  if (svgBytes.byteLength === 0 || svgBytes.byteLength > MAX_TMP_SVG_BYTES) {
    return null;
  }
  const boundedWidth = Math.max(256, Math.min(2048, Math.round(maxWidth)));
  await ensureProcessFontsRegistered().catch(() => undefined);
  const rawSvg = Buffer.from(svgBytes).toString('utf8');
  const normalizedSvg = normalizeSvgFontFamilies(rawSvg);
  const normalizedBytes = normalizedSvg === rawSvg ? svgBytes : Buffer.from(normalizedSvg, 'utf8');
  const sharp = loadSharp();
  if (sharp !== null) {
    try {
      const out = await sharp(Buffer.from(normalizedBytes), { density: 144 })
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .resize({ width: boundedWidth, fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 8 })
        .toBuffer();
      if (out.byteLength > 0 && out.byteLength <= MAX_TMP_IMAGE_BYTES) {
        return new Uint8Array(out);
      }
    } catch {
      // Fall through to OS fallback if sharp fails on unusual SVG constructs.
    }
  }
  if (process.platform === 'darwin') {
    let scratchDir: string | null = null;
    try {
      scratchDir = await mkdtemp(path.join(os.tmpdir(), 'ra-tmp-svg-'));
      const svgPath = path.join(scratchDir, 'preview.svg');
      const wrapped = wrapSquareWhiteSvg(normalizedSvg);
      await writeFile(svgPath, wrapped, 'utf8');
      await execFileAsync('qlmanage', ['-t', '-s', String(boundedWidth), '-o', scratchDir, svgPath], { timeout: 8000 });
      const pngPath = `${svgPath}.png`;
      const png = await readFile(pngPath);
      if (png.byteLength > 0 && png.byteLength <= MAX_TMP_IMAGE_BYTES) {
        return new Uint8Array(png);
      }
    } catch {
      return null;
    } finally {
      if (scratchDir !== null) {
        await rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
  return null;
}

async function pruneTmpDirectory(tmpDir: string): Promise<void> {
  try {
    const entries = await readdir(tmpDir);
    if (entries.length === 0) return;
    const now = Date.now();
    const metas: { filename: string; mtimeMs: number }[] = [];
    for (const filename of entries) {
      if (!SAFE_TMP_FILENAME_RE.test(filename)) continue;
      try {
        const info = await stat(path.join(tmpDir, filename));
        if (now - info.mtimeMs > TMP_TTL_MS) {
          await unlink(path.join(tmpDir, filename)).catch(() => undefined);
        } else {
          metas.push({ filename, mtimeMs: info.mtimeMs });
        }
      } catch {
        // Ignore racing deletions.
      }
    }
    if (metas.length > MAX_TMP_FILES) {
      metas.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const excess = metas.length - MAX_TMP_FILES;
      for (let i = 0; i < excess; i += 1) {
        await unlink(path.join(tmpDir, metas[i]!.filename)).catch(() => undefined);
      }
    }
  } catch {
    // Best-effort pruning never blocks tool execution.
  }
}

export async function writeTmpImage(tmpDir: string, input: EphemeralImageInput): Promise<StoredTmpImageMeta | null> {
  const rawMedia = input.mediaType.trim().toLowerCase();
  const base64Clean = input.base64.replace(/^data:[^;]+;base64,/iu, '').trim();
  if (base64Clean.length === 0) return null;
  const decoded = Buffer.from(base64Clean, 'base64');
  if (decoded.byteLength === 0) return null;

  let finalMedia: EphemeralImageMediaType;
  let finalBytes: Uint8Array;
  if (rawMedia === 'image/svg+xml') {
    const rasterized = await rasterizeSvgToPng(decoded, input.maxWidth ?? 1400);
    if (rasterized === null) return null;
    finalMedia = 'image/png';
    finalBytes = rasterized;
  } else if (rawMedia === 'image/png' || rawMedia === 'image/jpeg' || rawMedia === 'image/webp') {
    if (decoded.byteLength > MAX_TMP_IMAGE_BYTES) return null;
    finalMedia = rawMedia;
    finalBytes = new Uint8Array(decoded);
  } else {
    return null;
  }

  await mkdir(tmpDir, { recursive: true });
  const digest = createHash('sha256').update(finalBytes).digest('hex').slice(0, 12);
  const hint = sanitizeNameHint(input.nameHint);
  const ext = extForMediaType(finalMedia);
  const filename = `${hint}-${digest}.${ext}`;
  const fullPath = path.join(tmpDir, filename);
  await writeFile(fullPath, finalBytes);
  void pruneTmpDirectory(tmpDir);

  return {
    path: `${TMP_SOURCE_PREFIX}${filename}`,
    mediaType: finalMedia,
    byteSize: finalBytes.byteLength,
    ...(typeof input.label === 'string' && input.label.trim().length > 0 ? { label: input.label.trim() } : {}),
  };
}

export async function readTmpImage(tmpDir: string, sourceUrl: string): Promise<LoadedTmpImage | null> {
  const parsed = parseTmpSourceUrl(sourceUrl);
  if (parsed === null) return null;
  const fullPath = path.join(tmpDir, parsed.filename);
  try {
    const buf = await readFile(fullPath);
    if (buf.byteLength === 0 || buf.byteLength > MAX_TMP_IMAGE_BYTES) return null;
    return {
      path: `${TMP_SOURCE_PREFIX}${parsed.filename}`,
      mediaType: parsed.mediaType,
      byteSize: buf.byteLength,
      bytes: new Uint8Array(buf),
    };
  } catch {
    return null;
  }
}

/** Strips `_ephemeralImages` from a plugin tool result before it enters the Agent database,
 * persisting each image to `source://tmp/<id>.<ext>` on disk and attaching lightweight metadata. */
export async function materializePluginEphemeralImages(tmpDir: string, result: JsonValue): Promise<JsonValue> {
  if (!isJsonObject(result) || !Array.isArray(result._ephemeralImages)) {
    return result;
  }
  const rawItems = result._ephemeralImages;
  const next: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(result)) {
    if (key === '_ephemeralImages') continue;
    next[key] = value;
  }
  const stored: Record<string, JsonValue>[] = [];
  for (const entry of rawItems) {
    if (!isJsonObject(entry)) continue;
    const mediaType = typeof entry.mediaType === 'string' ? entry.mediaType : '';
    const base64 = typeof entry.base64 === 'string' ? entry.base64 : '';
    if (!mediaType || !base64) continue;
    const saved = await writeTmpImage(tmpDir, {
      mediaType,
      base64,
      ...(typeof entry.label === 'string' ? { label: entry.label } : {}),
      ...(typeof entry.nameHint === 'string' ? { nameHint: entry.nameHint } : {}),
      ...(typeof entry.maxWidth === 'number' && Number.isFinite(entry.maxWidth) ? { maxWidth: entry.maxWidth } : {}),
    });
    if (saved !== null) {
      stored.push({
        path: saved.path,
        mediaType: saved.mediaType,
        byteSize: BigInt(saved.byteSize),
        ...(saved.label === undefined ? {} : { label: saved.label }),
      });
    }
  }
  if (stored.length > 0) {
    next.ephemeralImages = stored;
  }
  return next;
}

export function extractTmpImageUrlsFromText(text: string): string[] {
  if (!text.includes(TMP_SOURCE_PREFIX)) return [];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const match of text.matchAll(TMP_IMAGE_URL_RE)) {
    const uri = match[0]!;
    if (!seen.has(uri)) {
      seen.add(uri);
      urls.push(uri);
    }
  }
  return urls;
}

export function isEphemeralVisualMessage(message: ModelMessage): boolean {
  return (
    message.kind === 'user'
    && message.sourceItemId === null
    && message.content.length > 0
    && message.content[0]?.kind === 'text'
    && message.content[0].text.startsWith(EPHEMERAL_VISUAL_MARKER)
  );
}

export function stripEphemeralVisualMessages(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.filter(message => !isEphemeralVisualMessage(message));
}

/** Hydrates ephemeral `source://tmp/...` images referenced in the trailing tool-result batch
 * (plus the most recent distinct earlier tmp image from the same turn, e.g. a template reference)
 * as an in-memory multimodal user message right after the tool results. Never persisted to SQLite. */
export async function hydrateTrailingTmpImages(
  tmpDir: string,
  messages: readonly ModelMessage[],
  options: { readonly maxImages?: number; readonly maxTotalBytes?: number } = {},
): Promise<ModelMessage[]> {
  const cleaned = stripEphemeralVisualMessages(messages);
  if (cleaned.length === 0) return cleaned;
  const last = cleaned[cleaned.length - 1];
  if (last?.kind !== 'toolResult') return cleaned;

  // Collect URLs from the contiguous trailing toolResult batch.
  const trailingUrls: string[] = [];
  const seen = new Set<string>();
  let batchStart = cleaned.length - 1;
  while (batchStart >= 0 && cleaned[batchStart]?.kind === 'toolResult') {
    batchStart -= 1;
  }
  for (let i = batchStart + 1; i < cleaned.length; i += 1) {
    const msg = cleaned[i]!;
    if (msg.kind !== 'toolResult' || msg.isError) continue;
    for (const url of extractTmpImageUrlsFromText(msg.content)) {
      if (!seen.has(url)) {
        seen.add(url);
        trailingUrls.push(url);
      }
    }
  }
  if (trailingUrls.length === 0) return cleaned;

  const maxImages = options.maxImages ?? DEFAULT_MAX_HYDRATED_IMAGES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_HYDRATED_BYTES;

  // If the trailing batch references only 1 image (e.g. latest render_preview), also attach
  // the most recent distinct earlier tmp image from the current turn (e.g. template original)
  // so the vision model can inspect original vs adapted side-by-side.
  const candidateUrls = [...trailingUrls];
  if (candidateUrls.length < maxImages) {
    for (let i = batchStart; i >= 0; i -= 1) {
      const msg = cleaned[i]!;
      if (msg.kind === 'user') break;
      if (msg.kind !== 'toolResult' || msg.isError) continue;
      const earlier = extractTmpImageUrlsFromText(msg.content);
      for (let k = earlier.length - 1; k >= 0; k -= 1) {
        const url = earlier[k]!;
        if (!seen.has(url)) {
          seen.add(url);
          candidateUrls.unshift(url);
          break;
        }
      }
      if (candidateUrls.length >= maxImages) break;
    }
  }

  const loaded: LoadedTmpImage[] = [];
  let totalBytes = 0;
  for (const url of candidateUrls.slice(-maxImages)) {
    const img = await readTmpImage(tmpDir, url);
    if (img === null) continue;
    if (totalBytes + img.byteSize > maxTotalBytes && loaded.length > 0) continue;
    totalBytes += img.byteSize;
    loaded.push(img);
  }
  if (loaded.length === 0) return cleaned;

  const lines = loaded.map((img, idx) => `${idx + 1}. ${img.path} (${img.mediaType}, ${img.byteSize} bytes)`);
  const content: ContentPart[] = [
    {
      kind: 'text',
      text: `${EPHEMERAL_VISUAL_MARKER}\n以下是工具生成的临时预览图（已存放在 source://tmp，不落入对话数据库），请结合画面直接检查布局、文字清晰度、对齐与视觉保真：\n${lines.join('\n')}`,
    },
    ...loaded.map(img => ({
      kind: 'image' as const,
      mediaType: img.mediaType,
      bytes: img.bytes,
    })),
  ];

  return [
    ...cleaned,
    {
      kind: 'user',
      content,
      sourceItemId: null,
    },
  ];
}
