import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const SOURCE_ENGINE_VERSION = "2.45.7";
export const SOURCE_ENGINE_COMMIT = "a90192cd3096b5db26db928ded4d3f024d7e4ed4";
export const PARSER_REVISION = 2;
export const SERVICE_REVISION = 2;
export const PROTOCOL_VERSION = 2;
export const DEFAULT_MANIFEST_URL = "http://127.0.0.1:4174/models/docling/latest.json";
export const PARSER_IDENTITY = "research-docling-typescript:spike-1";

export const REQUIRED_FILES = [
  "layout_heron.onnx", "ocr_det.onnx", "ocr_rec_v6.onnx",
  "ocr_rec_v6_dict.txt", "ocr_textline_ori.onnx", "tableformer/encoder.onnx",
  "tableformer/decoder.onnx", "tableformer/bbox.onnx",
];

export interface ModelFile {
  path: string;
  sha256: string;
  sizeBytes: number;
}

export interface ModelManifest {
  schemaVersion: 1;
  engineVersion: string;
  engineCommit: string;
  precision: "fp32";
  version: string;
  files: ModelFile[];
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("DOCLING_MODEL_MANIFEST_INVALID expected an object");
  }
  return value as Record<string, unknown>;
}

function rejectUnknownFields(input: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new Error("DOCLING_MODEL_MANIFEST_INVALID unknown field");
  }
}

export function decodeModelManifest(value: unknown): ModelManifest {
  const input = record(value);
  rejectUnknownFields(input, ["schemaVersion", "engineVersion", "engineCommit", "precision", "version", "files"]);
  if (input.schemaVersion !== 1 || input.engineVersion !== SOURCE_ENGINE_VERSION ||
      input.engineCommit !== SOURCE_ENGINE_COMMIT || input.precision !== "fp32" ||
      typeof input.version !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(input.version) ||
      !Array.isArray(input.files)) {
    throw new Error("DOCLING_MODEL_MANIFEST_INVALID incompatible FP32 source identity");
  }
  const files = input.files.map((value: unknown): ModelFile => {
    const file = record(value);
    rejectUnknownFields(file, ["path", "sha256", "sizeBytes"]);
    if (typeof file.path !== "string" || typeof file.sha256 !== "string" ||
        typeof file.sizeBytes !== "number" || !Number.isSafeInteger(file.sizeBytes) ||
        file.sizeBytes <= 0 || file.sizeBytes > 2 * 1024 ** 3 ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !(REQUIRED_FILES.includes(file.path) || /^tableformer\/(encoder|decoder|bbox)\.onnx\.data$/.test(file.path) ||
          /^licenses\/[A-Za-z0-9._-]+$/.test(file.path) && !["licenses/.", "licenses/.."].includes(file.path))) {
      throw new Error("DOCLING_MODEL_MANIFEST_INVALID invalid file entry");
    }
    return { path: file.path, sha256: file.sha256, sizeBytes: file.sizeBytes };
  });
  const paths = new Set(files.map((file) => file.path));
  if (files.length > 32 || paths.size !== files.length || REQUIRED_FILES.some((path) => !paths.has(path)) ||
      !files.some((file) => file.path.startsWith("licenses/")) ||
      files.reduce((total, file) => total + file.sizeBytes, 0) > 4 * 1024 ** 3) {
    throw new Error("DOCLING_MODEL_MANIFEST_INVALID incomplete or oversized model bundle");
  }
  return {
    schemaVersion: 1, engineVersion: input.engineVersion, engineCommit: input.engineCommit,
    precision: "fp32", version: input.version, files,
  };
}

/** Preserve the archived model content identity independently of the new parser. */
export function modelIdentity(manifest: ModelManifest): string {
  decodeModelManifest(manifest);
  const files = [...manifest.files].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const bytes = JSON.stringify([SOURCE_ENGINE_VERSION, SOURCE_ENGINE_COMMIT, "fp32", files]);
  return `docling-rs:${SOURCE_ENGINE_VERSION}:fp32:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function modelDirectoryName(manifest: ModelManifest): string {
  return modelIdentity(manifest).split(":").at(-1) ?? "";
}

export function executionIdentity(manifest: ModelManifest): string {
  return `${modelIdentity(manifest)}:parser=${PARSER_REVISION}`;
}

export function instanceDirectoryName(manifest: ModelManifest): string {
  return `${modelDirectoryName(manifest)}-parser-${PARSER_REVISION}-service-${SERVICE_REVISION}`;
}

export async function readManifest(path: string): Promise<ModelManifest> {
  const size = (await stat(path)).size;
  if (size > 64 * 1024) throw new Error("DOCLING_MODEL_MANIFEST_INVALID exceeds 64 KiB");
  return decodeModelManifest(JSON.parse(await readFile(path, "utf8")) as unknown);
}

export async function verifyModelResources(root: string, manifest: ModelManifest): Promise<void> {
  decodeModelManifest(manifest);
  const directory = await realpath(root);
  for (const file of manifest.files) {
    const path = await realpath(resolve(directory, file.path));
    const child = relative(directory, path);
    if (child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
      throw new Error(`DOCLING_MODEL_OUTSIDE_ROOT ${file.path}`);
    }
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size !== file.sizeBytes) {
      throw new Error(`DOCLING_MODEL_SIZE_MISMATCH ${file.path}`);
    }
    const [size, hash] = await hashFile(path);
    if (size !== file.sizeBytes || hash !== file.sha256) throw new Error(`DOCLING_MODEL_HASH_MISMATCH ${file.path}`);
  }
}

/** Original docling-runtime hash_file, streamed in bounded 64KiB chunks. */
export async function hashFile(path: string): Promise<readonly [number, string]> {
  const digest = createHash('sha256'); let size = 0;
  for await (const bytes of createReadStream(path, { highWaterMark: 64 * 1024 })) {
    size += bytes.length;
    if (!Number.isSafeInteger(size)) throw new Error('DOCLING_MODEL_FILE_SIZE_OUT_OF_RANGE');
    digest.update(bytes);
  }
  return [size, digest.digest('hex')];
}
