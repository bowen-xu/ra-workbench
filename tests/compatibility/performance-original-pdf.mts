import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, homedir, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import koffi from "koffi";
import { PDFDocument } from "pdf-lib";
import { modelIdentity, readManifest, verifyModelResources } from "../../services/docling/src/model-resources.mts";
import { decodeLegacyDocument } from "./docling-baseline.mts";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = resolve(project, "tests/fixtures/docling");
const output = resolve(project, ".tmp/stages-1-2/performance-baseline/pdf");
const repetitions = Number(process.argv[2] ?? "20");
const pageCount = Number(process.argv[3] ?? "100");
assert.ok(Number.isSafeInteger(repetitions) && repetitions >= 1 && repetitions <= 20);
assert.ok(Number.isSafeInteger(pageCount) && pageCount >= 5 && pageCount <= 200 && pageCount % 5 === 0);
await mkdir(output, { recursive: true });
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const legacyRun: unknown = JSON.parse(await readFile(resolve(fixtures, "legacy-run.json"), "utf8"));
assert.ok(legacyRun && typeof legacyRun === "object");
assert.ok("binarySha256" in legacyRun && "fixtureSha256" in legacyRun);
const binary = resolve(project, ".tmp/docling-spike/rust-target/release/examples/migration_baseline");
assert.equal(digest(await readFile(binary)), legacyRun.binarySha256, "PERFORMANCE_PDF_BINARY_MISMATCH");
const source = await readFile(resolve(fixtures, "difficult-owned.pdf"));
assert.equal(digest(source), legacyRun.fixtureSha256, "PERFORMANCE_PDF_FIXTURE_MISMATCH");
const manifest = await readManifest(resolve(fixtures, "legacy-model-manifest.json"));
const identity = modelIdentity(manifest);
const modelDirectory = process.env.DOCLING_SPIKE_MODEL_DIRECTORY ?? resolve(homedir(),
  ".research-assistant/services/docling-rs-v2/models", identity.split(":").at(-1)!);
await verifyModelResources(modelDirectory, manifest);
const sourcePdf = await PDFDocument.load(source, { updateMetadata: false });
assert.equal(sourcePdf.getPageCount(), 5);
const document = await PDFDocument.create();
document.setCreationDate(new Date("2026-11-17T00:00:00Z"));
document.setModificationDate(new Date("2026-11-17T00:00:00Z"));
document.setTitle("Owned long-document baseline");
const pages = await document.copyPages(sourcePdf, Array.from({ length: pageCount }, (_, index) => index % 5));
for (const page of pages) document.addPage(page);
const input = await document.save({ useObjectStreams: false });
assert.equal((await PDFDocument.load(input)).getPageCount(), pageCount);
const inputPath = resolve(output, "owned-long.pdf");
await writeFile(inputPath, input);
const usageLibrary = koffi.load("/usr/lib/libproc.dylib");
const queryUsage = usageLibrary.func("int proc_pid_rusage(int pid, int flavor, void *buffer)");
let activeStop: (() => void) | undefined;
let interrupted = false;
const interrupt = () => { interrupted = true; activeStop?.(); };
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
const samples: Record<string, unknown>[] = [];
async function run(iteration: number): Promise<Record<string, unknown>> {
  const started = performance.now();
  const child = spawn(binary, [inputPath, resolve(output, `document-${iteration}.json`)], {
    cwd: project, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
      DOCLING_RS_MODELS_DIR: modelDirectory, DOCLING_RS_EP: "cpu", DOCLING_RS_FP32: "1",
      DOCLING_RS_PDF_WORKERS: "2", DOCLING_RS_PDF_INTRA: "2", ORT_DISABLE_TELEMETRY: "1",
    },
  });
  activeStop = () => child.kill("SIGTERM");
  let log = "", sampledRssBytes = 0n;
  const collect = (bytes: Buffer) => { log += bytes.toString(); };
  child.stdout.on("data", collect); child.stderr.on("data", collect);
  const sampler = setInterval(() => {
    const buffer = Buffer.alloc(160);
    if (child.pid && queryUsage(child.pid, 2, buffer) === 0) {
      const rss = buffer.readBigUInt64LE(64); if (rss > sampledRssBytes) sampledRssBytes = rss;
    }
  }, 200);
  const timeout = setTimeout(() => child.kill("SIGKILL"), 10 * 60_000);
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((finish, reject) => {
    child.once("error", reject); child.once("close", (code, signal) => finish({ code, signal }));
  }).finally(() => { clearInterval(sampler); clearTimeout(timeout); activeStop = undefined; });
  const wallMs = performance.now() - started;
  await writeFile(resolve(output, `run-${iteration}.log`), log);
  assert.equal(exit.code, 0, "PERFORMANCE_PDF_EXECUTION_FAILED " + log.slice(-3000));
  const match = /baseline_seconds=([0-9.]+)/.exec(log);
  assert.ok(match, "PERFORMANCE_PDF_TIMING_MISSING");
  const conversionMs = Number(match[1]) * 1000;
  const bytes = await readFile(resolve(output, `document-${iteration}.json`));
  const result = decodeLegacyDocument(JSON.parse(bytes.toString()) as unknown);
  assert.equal(result.pages.size, pageCount, "PERFORMANCE_PDF_PAGE_COUNT_MISMATCH");
  assert.equal(result.tables.length, pageCount);
  assert.equal(result.texts.length, pageCount / 5 * 115);
  return { iteration, wallMs, conversionMs, initializationAndExportMs: wallMs - conversionMs,
    sampledRssBytes: Number(sampledRssBytes), outputSha256: digest(bytes),
    textCount: result.texts.length, tableCount: result.tables.length };
}
try {
  for (let iteration = 1; iteration <= repetitions && !interrupted; iteration++) {
    const result = await run(iteration); samples.push(result); console.log(JSON.stringify(result));
  }
} finally {
  usageLibrary.unload();
  process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);
  const summaries = Object.fromEntries(["wallMs", "conversionMs", "sampledRssBytes"].map(field => {
    const values = samples.map(row => Number(row[field])).sort((a, b) => a - b);
    return [field, { count: values.length, min: values[0], p50: values[Math.ceil(values.length / 2) - 1],
      p95: values[Math.ceil(values.length * 0.95) - 1], max: values.at(-1) }];
  }));
  await writeFile(resolve(output, "result.json"), JSON.stringify({ schemaVersion: 1, requested: repetitions,
    sourceWorkbenchCommit: "c54f79601cc6bd5fb778b939535a4ef95dd32d70", binarySha256: digest(await readFile(binary)),
    fixtureSha256: digest(input), sourceFixtureSha256: digest(source), modelIdentity: identity,
    precision: "fp32", executionProvider: "cpu", pageWorkers: 2, intraThreads: 2,
    fileCacheCondition: "OS caches retained; each sample creates a new process and warms models before conversion",
    conversionScope: "original warm pipeline, read input, conversion, JSON construction, file write; excludes model loading",
    node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
    logicalCpus: cpus().length, totalMemoryBytes: totalmem(), summaries, samples,
  }, null, 2) + "\n");
}
