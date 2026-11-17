import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeModelManifest, modelIdentity, readManifest } from "../../services/docling/src/model-resources.mts";

const directory = dirname(fileURLToPath(import.meta.url));
const manifest = await readManifest(resolve(directory, "../fixtures/docling/legacy-model-manifest.json"));
const identity = "docling-rs:2.45.7:fp32:53423cab99efe16946e6bf692119646d49e191d1a6d08e35cdd325c8c563d6ca";
assert.equal(modelIdentity(manifest), identity);
assert.equal(modelIdentity(decodeModelManifest({ ...manifest, version: "display-version-only" })), identity);
assert.equal(modelIdentity(decodeModelManifest({ ...manifest, files: [...manifest.files].reverse() })), identity);
const invalid: unknown[] = [
  null,
  { ...manifest, precision: "int8" },
  { ...manifest, engineVersion: "2.46.0" },
  { ...manifest, unrecognized: true },
  { ...manifest, version: "../../outside" },
  { ...manifest, files: [] },
  { ...manifest, files: [...manifest.files, manifest.files[0]] },
  { ...manifest, files: [{ ...manifest.files[0], path: "../outside.onnx" }, ...manifest.files.slice(1)] },
  { ...manifest, files: [{ ...manifest.files[0], sizeBytes: Number.MAX_SAFE_INTEGER }, ...manifest.files.slice(1)] },
  { ...manifest, files: [{ ...manifest.files[0], sha256: "invalid" }, ...manifest.files.slice(1)] },
  { ...manifest, files: [{ ...manifest.files[0], unrecognized: true }, ...manifest.files.slice(1)] },
];
for (const value of invalid) assert.throws(() => decodeModelManifest(value), /DOCLING_MODEL_MANIFEST_INVALID/);
console.log(JSON.stringify({ passed: true, exactLegacyIdentity: identity, identityInvarianceCases: 3, rejectedManifestCases: invalid.length }));
