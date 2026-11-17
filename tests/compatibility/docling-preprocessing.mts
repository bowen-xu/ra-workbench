import assert from "node:assert/strict";
import { resizeImage } from "../../services/docling/src/image-preprocessing.mts";
import type { ResizeFilter, RgbImage } from "../../services/docling/src/image-preprocessing.mts";
import { decodeDetections, minimumRectangle } from "../../services/docling/src/detection-geometry.mts";
import { mergeSourceFragments } from "../../services/docling/src/source-provenance.mts";
import { displayBox } from "../../services/docling/src/pdfium-source.mts";
import { decodeCtc } from "../../services/docling/src/model-inference.mts";

let state = 0x2545f491n;
const data = Uint8Array.from({ length: 61 * 47 * 3 }, () => {
  state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
  return Number((state >> 33n) & 255n);
});
const image: RgbImage = { width: 61, height: 47, data };
function fnv1a(bytes: Uint8Array): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
}
// Fixed hashes from the archived MIT resample.rs Pillow 12.3.0 conformance test.
const cases: readonly [number, number, ResizeFilter, string][] = [
  [40, 30, "bilinear", "2ac8262283746b4c"],
  [97, 83, "bilinear", "031c9b4dae3ce142"],
  [40, 30, "bicubic", "b450da21946e06c3"],
  [97, 83, "bicubic", "c3134a9cff63718d"],
  [640, 640, "bilinear", "967d65f732845b9f"],
];
for (const [width, height, filter, hash] of cases) {
  assert.equal(fnv1a(resizeImage(image, width, height, filter).data), hash, `${filter} ${width}x${height}`);
}
const probability = new Float32Array(100 * 60);
for (let y = 20; y < 30; y++) for (let x = 10; x < 70; x++) probability[y * 100 + x] = 0.95;
const boxes = decodeDetections(probability, 100, 60, 500, 300);
assert.equal(boxes.length, 1);
assert.ok(boxes[0]!.left < 50 && boxes[0]!.right > 350);
assert.ok(boxes[0]!.top < 100 && boxes[0]!.bottom > 150);
assert.equal(minimumRectangle([[0, 0], [20, 0], [20, 10], [0, 10]])?.shortSide, 10);
const merged = mergeSourceFragments([
  { text: "中文𝛼", pageNo: 1, bbox: [1, 2, 20, 30] },
  { text: "e\u0301\u0000尾", pageNo: 2, bbox: [4, 5, 25, 35] },
], " ");
assert.equal(merged.text, "中文𝛼 e\u0301\u0000尾");
assert.deepEqual(merged.prov.map((source) => source.charspan), [[0, 3], [4, 8]]);
assert.deepEqual(merged.prov.map((source) => source.page_no), [1, 2]);
assert.deepEqual(mergeSourceFragments([{ text: "", pageNo: 5, bbox: [1, 2, 3, 4] }], "").prov[0]!.charspan, [0, 0]);
assert.deepEqual(displayBox([10, 20, 30, 40], 600, 800, 90), [760, 10, 780, 30]);
assert.deepEqual(displayBox([10, 20, 30, 40], 600, 800, 180), [570, 760, 590, 780]);
assert.deepEqual(displayBox([10, 20, 30, 40], 600, 800, 270), [20, 570, 40, 590]);
const probabilities = Float32Array.from([0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
assert.equal(decodeCtc(probabilities, 3, ["", "中", "文"]).text, "中中文");
console.log(JSON.stringify({ passed: true, pillowReferenceCases: cases.length, dbGeometryCases: 2,
  unicodeMergeCases: 2, coordinateRotationCases: 3, ctcCases: 1 }));
