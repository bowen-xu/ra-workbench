import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const original = resolve(project, ".tmp/stages-1-2/original");
const workbench = resolve(original, "ra-workbench");
const output = resolve(project, ".tmp/stages-1-2/performance-baseline/editor");
const profile = resolve(output, "synthetic-profile");
const repetitions = Number(process.argv[2] ?? "20");
assert.ok(Number.isSafeInteger(repetitions) && repetitions >= 1 && repetitions <= 20);
await mkdir(profile, { recursive: true });
const windowGate = process.argv[3] === "--wait-for-window" ? resolve(output, "measurement-window-open.json") : undefined;
if (windowGate) await rm(windowGate, { force: true });
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const rustRoot = resolve(workbench, "apps/desktop/src-tauri/src");
const isolationPaths = ["app/runtime_plugins.rs", "core/storage.rs", "core/docling/manager.rs",
  "core/ai/credential.rs", "core/ai/codex_app_server.rs", "core/ai/codex_model_catalog/mod.rs"];
const diagnosticPath = "app/api_test_host.rs";
const sources = await Promise.all([...isolationPaths, diagnosticPath].map(async path => ({
  path, absolute: resolve(rustRoot, path), bytes: await readFile(resolve(rustRoot, path)),
})));
const environment = { ...process.env,
  CARGO_HOME: resolve(project, ".cache/reference-toolchain/cargo-home"), CARGO_BUILD_JOBS: "4",
  ORT_DISABLE_TELEMETRY: "1",
  RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY: profile,
  RESEARCH_ASSISTANT_CREDENTIALS_PATH: resolve(profile, "synthetic-credentials.json"),
  RESEARCH_ASSISTANT_BASELINE_PROFILE: profile,
  RESEARCH_ASSISTANT_BASELINE_CONFIG_DIRECTORY: resolve(profile, "configuration"),
};
const mutations: { path: string; originalSha256: string; instrumentedSha256: string }[] = [];
const samples: Record<string, unknown>[] = [];
const warmups: Record<string, unknown>[] = [];
let bundle: Record<string, unknown> | undefined;
let activeStop: (() => void) | undefined;
let interrupted = false;
const interrupt = () => { interrupted = true; activeStop?.(); };
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

// Instrument only the disposable original test transport. Production commands,
// navigation, document loading, editor, saving, and persistence stay unchanged.
function instrumentTransport(source: string): string {
  const listener = `    app.listen("research-assistant:performance-editor", move |event| {
        let value = serde_json::from_str::<Value>(event.payload()).unwrap_or(Value::Null);
        let _ = write_frame(json!({"jsonrpc":"2.0","method":"baseline.editor","params":value}));
    });
`;
  const diagnostic = `    if request.method == "baseline.evaluate" {
        let Some(script) = request.params.get("script").and_then(Value::as_str) else {
            return write_frame(response_error(request.id, json!("baseline_script_required")));
        };
        return match webview.eval(script) {
            Ok(()) => write_frame(json!({"jsonrpc":"2.0","id":request.id,"result":true})),
            Err(error) => write_frame(response_error(request.id, json!(error.to_string()))),
        };
    }
`;
  const changed = source.replace("use tauri::{AppHandle, Manager, Webview};", "use tauri::{AppHandle, Listener, Manager, Webview};")
    .replace("    let app = app.clone();\n", `    let app = app.clone();\n${listener}`)
    .replace("    let url = match webview.url() {", `${diagnostic}    let url = match webview.url() {`);
  assert.ok(changed.includes(listener) && changed.includes(diagnostic) && changed.includes("AppHandle, Listener"),
    "PERFORMANCE_EDITOR_INSTRUMENTATION_INPUT_CHANGED");
  return changed;
}

function editorProbe(pageId: string, marker: string): string {
  return `(() => {
    const key=${JSON.stringify(marker)};
    if(globalThis.__performanceEditorProbe?.key===key)return;
    globalThis.__performanceEditorProbe={key};
    let requested=false,completed=false;
    const started=performance.now();
    const emit=payload=>globalThis.__TAURI_INTERNALS__.invoke("plugin:event|emit",{event:"research-assistant:performance-editor",payload});
    const timer=setInterval(()=>{
      if(completed){clearInterval(timer);return;}
      if(performance.now()-started>90000){completed=true;void emit({marker:key,error:"PERFORMANCE_EDITOR_DOM_TIMEOUT",title:document.title});return;}
      if(!requested){
        const event=new CustomEvent("research-assistant:open-note-document-tab",{cancelable:true,detail:{
          target:{kind:"page",pageId:${JSON.stringify(pageId)}},onOpened:()=>{},reject:reason=>{completed=true;void emit({marker:key,error:String(reason)})}}});
        requested=!window.dispatchEvent(event);
      }
      if(!requested)return;
      const editor=[...document.querySelectorAll('.notes-workspace .bn-editor[contenteditable="true"]')]
        .find(element=>element.getClientRects().length&&!element.closest('[hidden],[inert]'));
      if(!editor)return;
      const surface=editor.closest('.notes-workspace');
      if(!surface?.textContent.includes("Performance baseline synthetic note "+key))return;
      const paragraph=editor.querySelector('[data-content-type="paragraph"] .bn-inline-content')??editor;
      editor.focus({preventScroll:true});
      const selection=getSelection(),range=document.createRange();range.selectNodeContents(paragraph);range.collapse(false);
      selection.removeAllRanges();selection.addRange(range);
      const inserted=document.execCommand("insertText",false,key);
      completed=true;
      void emit({marker:key,pageId:${JSON.stringify(pageId)},editable:editor.isContentEditable,
        visible:editor.getClientRects().length>0,focused:editor.contains(document.activeElement)||document.activeElement===editor,
        inserted,containsMarker:paragraph.textContent.includes(key),frontendProbeMs:performance.now()-started});
    },25);
  })()`;
}

async function buildBundle(): Promise<Record<string, unknown>> {
  const started = performance.now();
  const child = spawn(process.execPath, ["scripts/projects.mjs", "legacy", "bundle:dev"], {
    cwd: original, env: environment, stdio: ["ignore", "pipe", "pipe"], detached: true,
  });
  activeStop = () => { if (child.pid) try { process.kill(-child.pid, "SIGINT"); } catch { /* exited */ } };
  let log = "";
  const consume = (bytes: Buffer) => { log += bytes.toString(); };
  child.stdout.on("data", consume); child.stderr.on("data", consume);
  const heartbeat = setInterval(() => console.log(JSON.stringify({ bundleRunningMs: performance.now() - started,
    latest: log.trim().split("\n").slice(-2).join("\n").slice(-800) })), 60_000);
  const exit = await new Promise<number | null>((finish, reject) => { child.once("error", reject); child.once("close", finish); })
    .finally(() => { clearInterval(heartbeat); activeStop = undefined; });
  await writeFile(resolve(output, "bundle.log"), log);
  assert.equal(exit, 0, "PERFORMANCE_EDITOR_BUNDLE_FAILED " + log.slice(-3000));
  const app = await realpath(resolve(workbench, ".tmp/Research Assistant Dev.app"));
  const permitted = await realpath(resolve(workbench, ".tmp"));
  assert.ok(relative(permitted, app) && !relative(permitted, app).startsWith(".."), "PERFORMANCE_EDITOR_BUNDLE_PATH_INVALID");
  const identifier = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", resolve(app, "Contents/Info.plist")], { encoding: "utf8" }).trim();
  assert.equal(identifier, "com.bowenxu.research-assistant.dev");
  const executableName = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleExecutable", resolve(app, "Contents/Info.plist")], { encoding: "utf8" }).trim();
  const executable = resolve(app, "Contents/MacOS", executableName);
  return { elapsedMs: performance.now() - started, path: app, identifier, executable,
    executableSha256: digest(await readFile(executable)), publicCommand: "node scripts/projects.mjs legacy bundle:dev" };
}

async function run(executable: string, iteration: number): Promise<Record<string, unknown>> {
  const started = performance.now(), startedAt = new Date().toISOString();
  const marker = `baseline-edit-${iteration}-${Date.now()}`;
  const child = spawn(executable, ["--workbench-api-test-host"], { cwd: workbench, env: environment,
    stdio: ["pipe", "pipe", "pipe"], detached: true });
  let log = "", lines = "", sequence = 0, backendReadyMs: number | null = null;
  let editorReadyMs: number | null = null, persistedEditMs: number | null = null;
  let editorEvidence: unknown, pageId: string | undefined, failure: string | undefined, closing = false;
  const pending = new Map<number, { accept(value: unknown): void; reject(reason: Error): void; timer: NodeJS.Timeout }>();
  let killTimer: NodeJS.Timeout | undefined;
  const stop = () => {
    if (closing) return; closing = true;
    child.stdin.end();
    killTimer = setTimeout(() => { if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* exited */ } }, 10_000);
    killTimer.unref();
  };
  activeStop = stop;
  const fail = (cause: unknown) => { failure ??= cause instanceof Error ? cause.message : String(cause); stop(); };
  function invoke(method: string, params: unknown): Promise<unknown> {
    const id = ++sequence;
    return new Promise((accept, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("PERFORMANCE_EDITOR_REQUEST_TIMEOUT " + method)); }, 30_000);
      pending.set(id, { accept, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", error => { if (error) fail(error); });
    });
  }
  async function openEditor(): Promise<void> {
    const created = await invoke("create_note_page", { draft: { title: "Performance baseline synthetic note " + marker } });
    assert.ok(created && typeof created === "object" && "page" in created);
    const page = created.page;
    assert.ok(page && typeof page === "object" && "id" in page && typeof page.id === "string");
    pageId = page.id;
    const deadline = performance.now() + 100_000;
    while (editorReadyMs === null && !failure && !closing) {
      await invoke("baseline.evaluate", { script: editorProbe(pageId, marker) });
      if (performance.now() > deadline) throw new Error("PERFORMANCE_EDITOR_OPEN_TIMEOUT");
      await new Promise(finish => setTimeout(finish, 250));
    }
    if (failure || closing) return;
    while (persistedEditMs === null && !failure && !closing) {
      const loaded = await invoke("load_note_document", { pageId });
      assert.ok(loaded && typeof loaded === "object" && "document" in loaded, "PERFORMANCE_EDITOR_SNAPSHOT_INVALID");
      const saved = loaded.document;
      assert.ok(saved && typeof saved === "object" && "blocks" in saved);
      if (JSON.stringify(saved.blocks).includes(marker)) { persistedEditMs = performance.now() - started; break; }
      if (performance.now() > deadline) throw new Error("PERFORMANCE_EDITOR_PERSISTENCE_TIMEOUT");
      await new Promise(finish => setTimeout(finish, 100));
    }
    stop();
  }
  function consume(bytes: Buffer): void {
    const text = bytes.toString(); log += text; lines += text;
    let boundary = lines.indexOf("\n");
    while (boundary >= 0) {
      const line = lines.slice(0, boundary).replace(/\x1b\[[0-9;]*m/g, ""); lines = lines.slice(boundary + 1);
      if (line.startsWith("{") && line.includes('"jsonrpc":"2.0"')) {
        try {
          const frame: unknown = JSON.parse(line);
          assert.ok(frame && typeof frame === "object");
          if ("method" in frame && frame.method === "workbench.ready") {
            backendReadyMs = performance.now() - started;
            void openEditor().catch(fail);
          } else if ("method" in frame && frame.method === "baseline.editor" && "params" in frame) {
            editorEvidence = frame.params;
            const payload = frame.params;
            assert.ok(payload && typeof payload === "object" && "marker" in payload && payload.marker === marker);
            assert.ok("editable" in payload && payload.editable && "visible" in payload && payload.visible &&
              "inserted" in payload && payload.inserted && "containsMarker" in payload && payload.containsMarker,
            "PERFORMANCE_EDITOR_INPUT_FAILED " + JSON.stringify(payload));
            editorReadyMs = performance.now() - started;
          } else if ("id" in frame && typeof frame.id === "number") {
            const request = pending.get(frame.id);
            if (request) { clearTimeout(request.timer); pending.delete(frame.id);
              if ("error" in frame) request.reject(new Error(JSON.stringify(frame.error)));
              else if ("result" in frame) request.accept(frame.result);
              else request.reject(new Error("PERFORMANCE_EDITOR_RESPONSE_INVALID")); }
          }
        } catch (cause) { fail(cause); }
      }
      boundary = lines.indexOf("\n");
    }
  }
  child.stdout.on("data", consume); child.stderr.on("data", consume); child.stdin.on("error", fail);
  const timeout = setTimeout(() => fail(new Error("PERFORMANCE_EDITOR_PROCESS_TIMEOUT")), 180_000);
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((finish, reject) => {
    child.once("error", reject); child.once("close", (code, signal) => finish({ code, signal }));
  }).finally(() => { clearTimeout(timeout); if (killTimer) clearTimeout(killTimer); activeStop = undefined;
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error("PERFORMANCE_EDITOR_PROCESS_CLOSED")); } });
  const logPath = resolve(output, `cold-process-${iteration}.log`); await writeFile(logPath, log);
  return { iteration, startedAt, elapsedMs: performance.now() - started, backendReadyMs, editorReadyMs, persistedEditMs,
    status: !failure && persistedEditMs !== null && exit.code === 0 ? "persisted-editor-input" : "failed", failure, exit,
    editorEvidence, pageId, log: logPath };
}

let restored = false;
try {
  for (const source of sources) {
    let text = source.bytes.toString();
    if (source.path === diagnosticPath) text = instrumentTransport(text);
    else for (const [method, variable] of [["app_data_dir", "RESEARCH_ASSISTANT_BASELINE_PROFILE"],
      ["app_config_dir", "RESEARCH_ASSISTANT_BASELINE_CONFIG_DIRECTORY"], ["home_dir", "RESEARCH_ASSISTANT_BASELINE_PROFILE"]] as const) {
      text = text.replaceAll(`.${method}()`, `.resolve(std::env::var("${variable}").expect("synthetic baseline root"), tauri::path::BaseDirectory::AppData)`);
    }
    assert.notEqual(text, source.bytes.toString(), "PERFORMANCE_EDITOR_SOURCE_INPUT_CHANGED " + source.path);
    const bytes = Buffer.from(text); await writeFile(source.absolute, bytes);
    mutations.push({ path: source.path, originalSha256: digest(source.bytes), instrumentedSha256: digest(bytes) });
  }
  bundle = await buildBundle();
  assert.equal(typeof bundle.executable, "string");
  if (windowGate) {
    console.log(JSON.stringify({ bundlePrepared: true, waitingForMeasurementWindow: windowGate }));
    while (!interrupted && !await stat(windowGate).then(value => value.isFile(), () => false)) {
      await new Promise(finish => setTimeout(finish, 1000));
    }
    assert.ok(!interrupted, "PERFORMANCE_EDITOR_INTERRUPTED_BEFORE_MEASUREMENT");
  }
  const warmup = await run(bundle.executable as string, 0); warmups.push(warmup);
  assert.equal(warmup.status, "persisted-editor-input", "PERFORMANCE_EDITOR_WARMUP_FAILED " + JSON.stringify(warmup));
  for (let iteration = 1; iteration <= repetitions && !interrupted; iteration++) {
    const sample = await run(bundle.executable as string, iteration); samples.push(sample);
    console.log(JSON.stringify(sample));
    if (sample.status !== "persisted-editor-input") break;
  }
} finally {
  for (const source of sources) await writeFile(source.absolute, source.bytes);
  restored = (await Promise.all(sources.map(async source => digest(await readFile(source.absolute)) === digest(source.bytes)))).every(Boolean);
  await writeFile(resolve(output, "result.json"), JSON.stringify({ schemaVersion: 1, repetitions, restored,
    sourceWorkbenchCommit: "c54f79601cc6bd5fb778b939535a4ef95dd32d70", bundle, mutations,
    scope: "disposable original debug app: process spawn through production Core note editor input and original command persistence verification",
    noteCreationIncluded: true, bundleBuildExcluded: true, fileCacheCondition: "fresh application process; OS file caches retained; one excluded warmup",
    node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
    logicalCpus: cpus().length, totalMemoryBytes: totalmem(), cargoBuildJobs: 4, samples, warmups,
  }, null, 2) + "\n");
  process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);
  assert.ok(restored, "PERFORMANCE_EDITOR_SOURCE_RESTORE_FAILED");
}
