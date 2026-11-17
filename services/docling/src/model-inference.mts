// RT-DETR and CTC logic adapted from docling-pdf 2.45.7 (MIT).
// See ../THIRD_PARTY_NOTICES.md for the source revision and license.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { InferenceSession, Tensor } from "onnxruntime-node";
import { runtime } from "./inference-runtime.mts";
import { decodeDetections } from "./detection-geometry.mts";
import type { DetectionBox, Quad } from "./detection-geometry.mts";
import { imageTensor, resizeImage } from "./image-preprocessing.mts";
import type { RgbImage } from "./image-preprocessing.mts";
import { verifyModelResources } from "./model-resources.mts";
import type { ModelManifest } from "./model-resources.mts";

export const layoutLabels = ["caption", "footnote", "formula", "list_item", "page_footer",
  "page_header", "picture", "section_header", "table", "text", "title", "document_index",
  "code", "checkbox_selected", "checkbox_unselected", "form", "key_value_region"] as const;
export interface LayoutRegion {
  label: typeof layoutLabels[number];
  score: number;
  bbox: readonly [number, number, number, number];
}
export interface Recognition {
  text: string;
  confidence: number;
  turned180: boolean;
}

export function floatOutput(output: InferenceSession.ReturnType, name: string): Tensor & { data: Float32Array } {
  const tensor = output[name];
  if (!tensor || tensor.type !== "float32" || !(tensor.data instanceof Float32Array)) {
    throw new Error(`DOCLING_MODEL_OUTPUT_INVALID ${name} requires float32`);
  }
  return tensor as Tensor & { data: Float32Array };
}

export function decodeCtc(probability: Float32Array, classes: number, dictionary: readonly string[]): Recognition {
  if (classes !== dictionary.length || probability.length % classes !== 0) {
    throw new Error("DOCLING_OCR_OUTPUT_INVALID dictionary or output dimensions differ");
  }
  const characters: string[] = [];
  let previous = 0;
  let confidence = 0;
  for (let step = 0; step < probability.length; step += classes) {
    let best = 0;
    for (let index = 1; index < classes; index++) {
      if (probability[step + index]! > probability[step + best]!) best = index;
    }
    if (best !== 0 && best !== previous) {
      characters.push(dictionary[best]!);
      confidence += probability[step + best]!;
    }
    previous = best;
  }
  return { text: characters.join(""), confidence: characters.length === 0 ? 0 : confidence / characters.length, turned180: false };
}

/** Rectify the detector's quadrilateral without altering its source-page coordinates. */
export function rectifyLine(image: RgbImage, quad: Quad): RgbImage {
  const width = Math.max(1, Math.round(Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1])));
  const height = Math.max(1, Math.round(Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1])));
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x / Math.max(1, width - 1);
      const v = y / Math.max(1, height - 1);
      const sourceX = quad[0][0] + u * (quad[1][0] - quad[0][0]) + v * (quad[3][0] - quad[0][0]);
      const sourceY = quad[0][1] + u * (quad[1][1] - quad[0][1]) + v * (quad[3][1] - quad[0][1]);
      const left = Math.max(0, Math.min(image.width - 1, Math.floor(sourceX)));
      const top = Math.max(0, Math.min(image.height - 1, Math.floor(sourceY)));
      const right = Math.min(image.width - 1, left + 1);
      const bottom = Math.min(image.height - 1, top + 1);
      const wx = Math.max(0, Math.min(1, sourceX - left));
      const wy = Math.max(0, Math.min(1, sourceY - top));
      for (let channel = 0; channel < 3; channel++) {
        const a = image.data[(top * image.width + left) * 3 + channel]! * (1 - wx) +
          image.data[(top * image.width + right) * 3 + channel]! * wx;
        const b = image.data[(bottom * image.width + left) * 3 + channel]! * (1 - wx) +
          image.data[(bottom * image.width + right) * 3 + channel]! * wx;
        data[(y * width + x) * 3 + channel] = Math.round(a * (1 - wy) + b * wy);
      }
    }
  }
  if (height < width * 1.5) return { width, height, data };
  const rotated = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const target = ((width - 1 - x) * height + y) * 3;
    rotated.set(data.subarray((y * width + x) * 3, (y * width + x + 1) * 3), target);
  }
  return { width: height, height: width, data: rotated };
}

export class DoclingInference {
  readonly sessions = new Map<string, InferenceSession>();
  private readonly dictionary: string[];
  private constructor(dictionary: string[]) { this.dictionary = dictionary; }

  static async open(root: string, manifest: ModelManifest): Promise<DoclingInference> {
    await verifyModelResources(root, manifest);
    const lines = (await readFile(resolve(root, "ocr_rec_v6_dict.txt"), "utf8")).split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    const engine = new DoclingInference(["", ...lines, " "]);
    try {
      for (const file of manifest.files.filter((file) => file.path.endsWith(".onnx"))) {
        engine.sessions.set(file.path, await runtime.InferenceSession.create(resolve(root, file.path), {
          executionProviders: ["cpu"], intraOpNumThreads: 1, interOpNumThreads: 1,
          logSeverityLevel: 3,
        }));
      }
      return engine;
    } catch (cause) {
      await engine.close();
      throw new Error("DOCLING_MODEL_LOAD_FAILED CPU FP32 model loading failed", { cause });
    }
  }

  session(name: string): InferenceSession {
    const session = this.sessions.get(name);
    if (!session) throw new Error(`DOCLING_MODEL_UNAVAILABLE ${name}`);
    return session;
  }

  async close(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(sessions.map((session) => session.release()));
  }

  async layout(image: RgbImage, pageWidth: number, pageHeight: number): Promise<LayoutRegion[]> {
    const resized = resizeImage(image, 640, 640, "bilinear");
    const output = await this.session("layout_heron.onnx").run({
      pixel_values: new runtime.Tensor("float32", imageTensor(resized, 255), [1, 3, 640, 640]),
    });
    const logits = floatOutput(output, "logits");
    const boxes = floatOutput(output, "pred_boxes");
    const queries = logits.dims[1];
    if (logits.dims.length !== 3 || queries === undefined || logits.dims[2] !== layoutLabels.length ||
        boxes.data.length !== queries * 4) throw new Error("DOCLING_LAYOUT_OUTPUT_INVALID tensor dimensions");
    const ordered = Array.from(logits.data, (logit, index) => ({ score: 1 / (1 + Math.exp(-logit)), index }))
      .sort((left, right) => right.score - left.score).slice(0, queries);
    const regions: LayoutRegion[] = [];
    for (const detection of ordered) {
      const label = layoutLabels[detection.index % layoutLabels.length]!;
      const threshold = ["section_header", "title", "code", "checkbox_selected", "checkbox_unselected",
        "form", "key_value_region", "document_index"].includes(label) ? 0.45 : 0.5;
      if (detection.score < threshold) continue;
      const index = Math.floor(detection.index / layoutLabels.length) * 4;
      const [cx, cy, width, height] = boxes.data.subarray(index, index + 4);
      if (cx === undefined || cy === undefined || width === undefined || height === undefined) throw new Error("DOCLING_LAYOUT_OUTPUT_INVALID missing box");
      regions.push({ label, score: detection.score, bbox: [(cx - width / 2) * pageWidth,
        (cy - height / 2) * pageHeight, (cx + width / 2) * pageWidth, (cy + height / 2) * pageHeight] });
    }
    return regions;
  }

  async detect(image: RgbImage): Promise<DetectionBox[]> {
    let ratio = Math.max(1, 736 / Math.min(image.width, image.height));
    ratio = Math.min(ratio, 2000 / Math.max(image.width, image.height));
    const width = Math.max(32, Math.round(Math.trunc(image.width * ratio) / 32) * 32);
    const height = Math.max(32, Math.round(Math.trunc(image.height * ratio) / 32) * 32);
    const resized = resizeImage(image, width, height, "bilinear");
    const data = imageTensor(resized, 127.5, -1);
    const pixels = width * height;
    const red = data.slice(0, pixels);
    data.copyWithin(0, 2 * pixels, 3 * pixels);
    data.set(red, 2 * pixels);
    const output = await this.session("ocr_det.onnx").run({ x: new runtime.Tensor("float32", data, [1, 3, height, width]) });
    const probability = floatOutput(output, "fetch_name_0");
    if (probability.dims.length !== 4 || probability.dims[0] !== 1 || probability.dims[1] !== 1) {
      throw new Error("DOCLING_DETECTOR_OUTPUT_INVALID tensor dimensions");
    }
    return decodeDetections(probability.data, probability.dims[3]!, probability.dims[2]!, image.width, image.height);
  }

  async recognize(line: RgbImage): Promise<Recognition> {
    const width = Math.max(8, Math.min(2400, Math.round(line.width * 48 / line.height)));
    const input = imageTensor(resizeImage(line, width, 48, "bilinear"), 127.5, -1);
    const output = await this.session("ocr_rec_v6.onnx").run({ x: new runtime.Tensor("float32", input, [1, 3, 48, width]) });
    const probability = floatOutput(output, "fetch_name_0");
    return decodeCtc(probability.data, probability.dims[2]!, this.dictionary);
  }

  async recognizeOriented(line: RgbImage): Promise<Recognition> {
    const width = Math.max(1, Math.min(160, Math.ceil(line.width / line.height * 80)));
    const resized = resizeImage(line, width, 80, "bilinear");
    const data = new Float32Array(3 * 80 * 160);
    for (let y = 0; y < 80; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < 3; channel++) {
      data[channel * 80 * 160 + y * 160 + x] = resized.data[(y * width + x) * 3 + 2 - channel]! / 127.5 - 1;
    }
    const output = await this.session("ocr_textline_ori.onnx").run({ x: new runtime.Tensor("float32", data, [1, 3, 80, 160]) });
    const probability = floatOutput(output, "fetch_name_0");
    const turned180 = probability.data[1]! > probability.data[0]! && probability.data[1]! > 0.9;
    if (!turned180) return this.recognize(line);
    const rotated = new Uint8Array(line.data.length);
    for (let pixel = 0; pixel < line.width * line.height; pixel++) {
      rotated.set(line.data.subarray(pixel * 3, pixel * 3 + 3), line.data.length - pixel * 3 - 3);
    }
    return { ...await this.recognize({ ...line, data: rotated }), turned180 };
  }
}
