import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const original = resolve(project, ".tmp/stages-1-2/original");
const workbench = resolve(original, "ra-workbench");
const output = resolve(project, ".tmp/stages-1-2/performance-baseline");
const profile = resolve(output, "synthetic-profile");
const mode = process.argv[2] ?? "attempt";
const repetitions = Number(process.argv[3] ?? "1");
if (!["attempt", "core-attempt", "restart", "frontend", "backend", "plugin-frontend", "plugin-native"].includes(mode) ||
    !Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 20) {
  throw new Error("Usage: node performance-original-dev.mts <attempt|core-attempt|restart|frontend|backend|plugin-frontend|plugin-native> [1..20]");
}
await mkdir(profile, { recursive: true });
const runner = resolve(output, "cargo-api-runner.mjs");
await writeFile(runner, `#!/usr/bin/env node
import {spawn} from "node:child_process";
const args=process.argv.slice(2);
if(args[0]==="run") args.push("--","--workbench-api-test-host");
const child=spawn("/opt/homebrew/bin/cargo",args,{stdio:"inherit",env:process.env});
child.on("exit",(code)=>{process.exitCode=code??1});
`);
await chmod(runner, 0o755);

// The archived test-data override leaves these path resolvers global. Redirect
// only their roots in the disposable checkout, then restore their exact bytes.
const isolationFiles = [
  "app/runtime_plugins.rs", "core/storage.rs", "core/docling/manager.rs",
  "core/ai/credential.rs", "core/ai/codex_app_server.rs", "core/ai/codex_model_catalog/mod.rs",
].map((path) => resolve(workbench, "apps/desktop/src-tauri/src", path));
const sourceCopies = await Promise.all(isolationFiles.map(async (path) => ({ path, bytes: await readFile(path) })));
const mutationPath = mode === "frontend" ? resolve(workbench, "apps/web/src/core/styles.css")
  : mode === "backend" ? resolve(workbench, "apps/desktop/src-tauri/src/app/api_test_host.rs")
    : mode === "plugin-frontend" ? resolve(original, "plugins/ra-note-manager/src/features/notes/workspace/NoteLibraryList.tsx")
      : mode === "plugin-native" ? resolve(original, "plugins/ra-literature-library/native/src/main.rs") : undefined;
const mutationCopy = mutationPath ? { path: mutationPath, bytes: await readFile(mutationPath) } : undefined;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const isolatedInputs: { path: string; originalSha256: string; isolatedSha256: string; replacements: number }[] = [];
const environment = { ...process.env,
  CARGO_HOME: resolve(project, ".cache/reference-toolchain/cargo-home"),
  CARGO_BUILD_JOBS: "4",
  ORT_DISABLE_TELEMETRY: "1",
  RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY: profile,
  RESEARCH_ASSISTANT_CREDENTIALS_PATH: resolve(profile, "synthetic-credentials.json"),
  RESEARCH_ASSISTANT_BASELINE_PROFILE: profile,
  RESEARCH_ASSISTANT_BASELINE_CONFIG_DIRECTORY: resolve(profile, "configuration"),
};
if (mode === "core-attempt") Object.assign(environment, { RESEARCH_ASSISTANT_BUILTIN_PLUGINS: "none" });

interface Sample {
  iteration: number;
  startedAt: string;
  elapsedMs: number;
  backendReadyMs: number | null;
  status: "backend-ready" | "failed" | "timeout";
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stages: { elapsedMs: number; text: string }[];
  log: string;
}
const samples: Sample[] = [];
const warmups: Sample[] = [];
let interrupted = false;
let activeStop: (() => void) | undefined;
const interrupt = () => { interrupted = true; activeStop?.(); };
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
async function run(iteration: number): Promise<Sample> {
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const stages: Sample["stages"] = [];
  let status: Sample["status"] = "failed";
  let backendReadyMs: number | null = null;
  let captured = "";
  let lines = "";
  let closing = false;
  let killTimer: NodeJS.Timeout | undefined;
  const args = mode === "core-attempt" ? ["scripts/dev-desktop.mjs", "--runner", runner, "--no-watch"]
    : ["scripts/projects.mjs", "legacy", "dev:desktop", "--runner", runner, "--no-watch"];
  const child = spawn(process.execPath, args, { cwd: mode === "core-attempt" ? workbench : original,
    env: environment, stdio: ["pipe", "pipe", "pipe"], detached: true });
  function stop(): void {
    if (closing || !child.pid) return;
    closing = true;
    try { process.kill(-child.pid, "SIGINT"); } catch { /* already exited */ }
    killTimer = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already exited */ }
    }, 10_000);
    killTimer.unref();
  }
  activeStop = stop;
  child.stdout.on("data", consume);
  child.stderr.on("data", consume);
  function consume(bytes: Buffer): void {
    const text = bytes.toString("utf8");
    captured += text;
    lines += text;
    let boundary = lines.indexOf("\n");
    while (boundary >= 0) {
      const line = lines.slice(0, boundary).replace(/\x1b\[[0-9;]*m/g, "");
      lines = lines.slice(boundary + 1);
      if (/(?:^\s*(?:Finished|Running|error(?::|\[)|Error:)|\[desktop\]|\[plugins\]|workbench.ready|failed(?:\s|:|\())/i.test(line)) {
        stages.push({ elapsedMs: performance.now() - started, text: line });
        console.log(JSON.stringify({ iteration, elapsedMs: performance.now() - started, stage: line.slice(0, 500) }));
      }
      if (line.includes('"method":"workbench.ready"')) {
        if (mode === "backend" && iteration > 0 && !line.includes(`"baselineIteration":${iteration}`)) {
          status = "failed";
          stages.push({ elapsedMs: performance.now() - started, text: "PERFORMANCE_STALE_BACKEND_BINARY" });
          stop();
          return;
        }
        status = "backend-ready";
        backendReadyMs = performance.now() - started;
        stop();
      }
      boundary = lines.indexOf("\n");
    }
  }
  const timeout = setTimeout(() => { status = "timeout"; stop(); }, 45 * 60_000);
  const heartbeat = setInterval(() => console.log(JSON.stringify({ iteration,
    runningMs: performance.now() - started, latestStage: stages.at(-1)?.text ?? "preparing" })), 60_000);
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((finish, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => finish({ code, signal }));
  }).finally(() => { clearTimeout(timeout); clearInterval(heartbeat); if (killTimer) clearTimeout(killTimer); activeStop = undefined; });
  const log = resolve(output, `${mode}-${iteration}.log`);
  await writeFile(log, captured);
  return { iteration, startedAt, elapsedMs: performance.now() - started, backendReadyMs, status,
    exitCode: result.code, signal: result.signal, stages, log };
}

let restored = false;
try {
  for (const source of sourceCopies) {
    let text = source.bytes.toString("utf8");
    let replacements = 0;
    for (const [method, variable] of [["app_data_dir", "RESEARCH_ASSISTANT_BASELINE_PROFILE"],
      ["app_config_dir", "RESEARCH_ASSISTANT_BASELINE_CONFIG_DIRECTORY"], ["home_dir", "RESEARCH_ASSISTANT_BASELINE_PROFILE"]] as const) {
      const token = `.${method}()`;
      replacements += text.split(token).length - 1;
      text = text.replaceAll(token, `.resolve(std::env::var("${variable}").expect("synthetic baseline root"), tauri::path::BaseDirectory::AppData)`);
    }
    if (replacements === 0) throw new Error("PERFORMANCE_ISOLATION_INPUT_CHANGED " + source.path);
    const bytes = Buffer.from(text);
    isolatedInputs.push({ path: source.path, originalSha256: digest(source.bytes), isolatedSha256: digest(bytes), replacements });
    await writeFile(source.path, bytes);
  }
  if (!["attempt", "core-attempt"].includes(mode)) {
    const warmup = await run(0);
    warmups.push(warmup);
    if (warmup.status !== "backend-ready") throw new Error("PERFORMANCE_BASELINE_WARMUP_FAILED");
  }
  for (let iteration = 1; iteration <= repetitions; iteration++) {
    if (mutationCopy) {
      const source = mutationCopy.bytes.toString("utf8");
      const changed = mode === "frontend" ? source.replace("--ui-font-body: 14px;", `--ui-font-body: ${(14 + iteration / 100).toFixed(2)}px;`)
        : mode === "backend" ? source.replace('"protocolVersion":1,"version":', `"protocolVersion":1,"baselineIteration":${iteration},"version":`)
          : mode === "plugin-frontend" ? source.replace('all: "全部笔记"', `all: "全部笔记 ${iteration}"`)
            : source.replace("fn main() -> ExitCode {", `fn main() -> ExitCode {\n    eprintln!("baseline native plugin iteration ${iteration}");`);
      if (changed === source) throw new Error("PERFORMANCE_MUTATION_INPUT_CHANGED " + mutationCopy.path);
      await writeFile(mutationCopy.path, changed);
    }
    const sample = await run(iteration);
    samples.push(sample);
    console.log(JSON.stringify({ iteration, status: sample.status, elapsedMs: sample.elapsedMs, exitCode: sample.exitCode }));
    if (sample.status !== "backend-ready" || interrupted) break;
  }
} finally {
  for (const source of sourceCopies) await writeFile(source.path, source.bytes);
  if (mutationCopy) await writeFile(mutationCopy.path, mutationCopy.bytes);
  restored = (await Promise.all(sourceCopies.map(async (source) => digest(await readFile(source.path)) === digest(source.bytes)))).every(Boolean);
  if (mutationCopy) restored &&= digest(await readFile(mutationCopy.path)) === digest(mutationCopy.bytes);
  await writeFile(resolve(output, `${mode}-result.json`), JSON.stringify({ schemaVersion: 1, mode, requestedRepetitions: repetitions,
    observedRepetitions: samples.length, node: process.version, platform: process.platform, arch: process.arch,
    cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem(), cargoBuildJobs: 4,
    scope: "archived public development entry through workbench.ready backend handshake",
    noteEditableVerified: false, rootsRedirectedToSyntheticProfile: true, restored, isolatedInputs, warmups, samples,
    mutation: mutationCopy ? { path: mutationCopy.path, originalSha256: digest(mutationCopy.bytes) } : null,
  }, null, 2) + "\n");
  if (!restored) throw new Error("PERFORMANCE_SOURCE_RESTORE_FAILED");
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);
}
