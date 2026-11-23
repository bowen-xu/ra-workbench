import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import koffi from "koffi";

interface BrowserPage {
  on(event: "pageerror", listener: (error: unknown) => void): void;
  goto(url: string): Promise<unknown>;
  waitForFunction(expression: string): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
}
interface BrowserContext { newPage(): Promise<BrowserPage>; browser(): Browser | null; close(): Promise<void>; }
interface Browser { newBrowserCDPSession(): Promise<{ send(command: string): Promise<unknown>; detach(): Promise<void> }>; close(): Promise<void>; }
interface Playwright {
  chromium: { launchPersistentContext(directory: string, options: { headless: boolean }): Promise<BrowserContext>; };
}

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const original = resolve(project, ".tmp/stages-1-2/original/ra-workbench");
const output = resolve(project, ".tmp/stages-1-2/performance-baseline/index");
const harness = resolve(original, ".tmp/performance-index");
const repetitions = Number(process.argv[2] ?? "20");
assert.ok(Number.isSafeInteger(repetitions) && repetitions >= 1 && repetitions <= 20);
await mkdir(output, { recursive: true });
await mkdir(harness, { recursive: true });
execFileSync(process.execPath, [resolve(original, "scripts/prepare-note-query.mjs")], { cwd: original });
const sourceRoot = `${original}/apps/web/src/core`;
const moduleUrl = (path: string) => `/@fs/${sourceRoot}/${path}`;
await writeFile(resolve(harness, "index.html"), '<!doctype html><title>Owned index benchmark</title><p id="state">Loading benchmark</p><script type="module" src="./entry.ts"></script>');
await writeFile(resolve(harness, "entry.ts"), `
import {openIndexedDatabase,configureBrowserNotesDatabase} from ${JSON.stringify(moduleUrl("features/notes/gateways/browserNotesDatabase.ts"))};
import {browserNotesGateway as gateway} from ${JSON.stringify(moduleUrl("features/notes/gateways/browserNotesGateway.ts"))};
import {selectAppStorage} from ${JSON.stringify(moduleUrl("runtime/appStorage.ts"))};
import {createNoteDocumentFromText,noteBlockId,notePageId} from "@research-assistant/core/notes";
let databaseName="";
let opened=[];
let transactions=0,documentReads=0;
const transaction=IDBDatabase.prototype.transaction;
IDBDatabase.prototype.transaction=function(...args){transactions++;return transaction.apply(this,args)};
const get=IDBObjectStore.prototype.get;
IDBObjectStore.prototype.get=function(...args){if(this.name==="documents")documentReads++;return get.apply(this,args)};
configureBrowserNotesDatabase(async name=>{const db=await openIndexedDatabase(name);opened.push(db);return db;});
function storage(token){const values=new Map([["research-assistant.notes.v1.indexeddb",token]]);return{
  get length(){return values.size},key:i=>[...values.keys()][i]??null,getItem:k=>values.get(k)??null,
  setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k),clear:()=>values.clear()};}
globalThis.initializeFixture=async round=>{
  const token=crypto.randomUUID();databaseName="research-assistant.notes."+token;selectAppStorage(storage(token));
  const db=await openIndexedDatabase(databaseName);
  const changes=[];
  for(let index=0;index<1001;index++){
    const id=notePageId("page-"+String(index).padStart(5,"0"));
    const page={id,title:"Synthetic note "+index,position:index,status:"active",isFavorite:false,revision:0,
      schemaVersion:1,projectIds:[],tagIds:[],createdAt:"2026-11-17T00:00:00Z",updatedAt:"2026-11-17T00:00:00Z"};
    let block=0;
    const body="Owned research evidence 中文记录 "+index+${JSON.stringify(".\nneedle content retained for indexing.\nA second paragraph gives an independent source.")};
    const document=createNoteDocumentFromText(id,body,()=>noteBlockId(id+"-block-"+block++));
    changes.push({store:"pages",key:id,value:page},{store:"documents",key:id,value:document});
  }
  changes.push({store:"navigation",key:"import",value:{ready:true,fingerprint:null}});
  await db.commit(0,changes);db.close();
  transactions=0;documentReads=0;
  document.getElementById("state").textContent="Prepared synthetic round "+round;
};
globalThis.measureFixture=async()=>{
  const started=performance.now();
  const metadataStarted=performance.now();
  const metadata=await gateway.pageCatalog.queryNotePageCatalog({category:"all",view:"recent",sort:{field:"title",direction:"ascending"},limit:50});
  const metadataMs=performance.now()-metadataStarted;
  const bodyStarted=performance.now();
  const cold=await gateway.searchNotes({search:"needle",objectKinds:["note_page"],status:"active",limit:500});
  const coldSearchMs=performance.now()-bodyStarted;
  const coldTransactions=transactions,coldDocumentReads=documentReads;
  transactions=0;documentReads=0;
  const hotStarted=performance.now();
  const hot=await gateway.searchNotes({search:"needle",objectKinds:["note_page"],status:"active",limit:500});
  const hotSearchMs=performance.now()-hotStarted;
  if(metadata.items.length!==50||cold.items.length!==500||hot.items.length!==500||cold.indexState!=="ready"||hot.indexState!=="ready")throw Error("PERFORMANCE_INDEX_RESULT_INVALID");
  const signature=JSON.stringify(cold.items.map(item=>[item.objectId,item.objectKind]));
  if(signature!==JSON.stringify(hot.items.map(item=>[item.objectId,item.objectKind])))throw Error("PERFORMANCE_INDEX_HOT_RESULT_DIFFERS");
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(signature))),v=>v.toString(16).padStart(2,"0")).join("");
  return{metadataMs,coldSearchMs,hotSearchMs,totalMeasuredMs:performance.now()-started,coldTransactions,coldDocumentReads,
    hotTransactions:transactions,hotDocumentReads:documentReads,resultCount:cold.items.length,resultSha256:hash,
    storageEstimate:await navigator.storage.estimate()};
};
globalThis.cleanupFixture=async()=>{for(const db of opened)db.close?.();opened=[];await new Promise((resolve,reject)=>{
  const request=indexedDB.deleteDatabase(databaseName);request.onsuccess=resolve;request.onerror=()=>reject(request.error);
  request.onblocked=()=>reject(Error("PERFORMANCE_INDEX_CLEANUP_BLOCKED"));});};
globalThis.benchmarkLoaded=true;
`);

const require = createRequire(resolve(original, "package.json"));
const playwright = require("@playwright/test") as Playwright;
const server = spawn(process.execPath, [resolve(original, "apps/web/node_modules/vite/bin/vite.js"),
  "--config", resolve(original, "apps/web/vite.config.ts"), "--host", "127.0.0.1", "--port", "5289", "--strictPort"],
{ cwd: resolve(original, "apps/web"), env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
let serverOutput = "";
server.stdout.on("data", (data: Buffer) => { serverOutput += data.toString(); });
server.stderr.on("data", (data: Buffer) => { serverOutput += data.toString(); });
let browser: Browser | undefined;
let context: BrowserContext | undefined;
const measurements: Record<string, unknown>[] = [];
const diagnostics: string[] = [];
const usageLibrary = koffi.load("/usr/lib/libproc.dylib");
const queryUsage = usageLibrary.func("int proc_pid_rusage(int pid, int flavor, void *buffer)");
function usage(root: number) {
  const relationships = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));
  const pids = new Set([root]);
  let size = 0;
  while (size !== pids.size) {
    size = pids.size;
    for (const [pid, parent] of relationships) if (pid && parent && pids.has(parent)) pids.add(pid);
  }
  let readBytes = 0n, writeBytes = 0n, rssBytes = 0n;
  const observedPids: number[] = [];
  for (const pid of pids) {
    const buffer = Buffer.alloc(160);
    if (queryUsage(pid, 2, buffer) !== 0) continue;
    observedPids.push(pid);
    readBytes += buffer.readBigUInt64LE(144);
    writeBytes += buffer.readBigUInt64LE(152);
    rssBytes += buffer.readBigUInt64LE(64);
  }
  return { readBytes, writeBytes, rssBytes, processCount: observedPids.length,
    processIds: observedPids.sort((left, right) => left - right) };
}
try {
  const url = `http://127.0.0.1:5289/@fs/${harness}/index.html`;
  const deadline = performance.now() + 30_000;
  while (true) {
    if (server.exitCode !== null) throw new Error("PERFORMANCE_INDEX_SERVER_FAILED " + serverOutput.slice(-3000));
    try { if ((await fetch(url)).ok) break; } catch { /* starting */ }
    if (performance.now() > deadline) throw new Error("PERFORMANCE_INDEX_SERVER_TIMEOUT " + serverOutput.slice(-3000));
    await new Promise((finish) => setTimeout(finish, 100));
  }
  context = await playwright.chromium.launchPersistentContext(resolve(output, `browser-profile-${Date.now()}`), { headless: true });
  browser = context.browser() ?? undefined;
  assert.ok(browser);
  const protocol = await browser.newBrowserCDPSession();
  const processes = await protocol.send("SystemInfo.getProcessInfo");
  assert.ok(processes !== null && typeof processes === "object" && "processInfo" in processes && Array.isArray(processes.processInfo));
  const browserProcess: unknown = processes.processInfo.find((value: unknown) => value !== null && typeof value === "object" &&
    "type" in value && value.type === "browser");
  assert.ok(browserProcess !== null && typeof browserProcess === "object" && "id" in browserProcess && typeof browserProcess.id === "number");
  const pid = browserProcess.id;
  await protocol.detach();
  const page = await context.newPage();
  page.on("pageerror", (error) => diagnostics.push(String(error)));
  await page.goto(url);
  await page.waitForFunction("globalThis.benchmarkLoaded === true");
  for (let round = 1; round <= repetitions; round++) {
    const before = usage(pid);
    await page.evaluate(`globalThis.initializeFixture(${round})`);
    let maxRssBytes = before.rssBytes;
    const sampler = setInterval(() => { const current = usage(pid); if (current.rssBytes > maxRssBytes) maxRssBytes = current.rssBytes; }, 200);
    let result: unknown;
    try { result = await page.evaluate("globalThis.measureFixture()"); } finally { clearInterval(sampler); }
    const after = usage(pid);
    if (after.rssBytes > maxRssBytes) maxRssBytes = after.rssBytes;
    assert.ok(result !== null && typeof result === "object" && !Array.isArray(result));
    const processCountersComparable = JSON.stringify(before.processIds) === JSON.stringify(after.processIds) &&
      after.readBytes >= before.readBytes && after.writeBytes >= before.writeBytes;
    const measurement = { round, ...(result as Record<string, unknown>), processCountersComparable,
      processReadBytes: processCountersComparable ? Number(after.readBytes - before.readBytes) : null,
      processWriteBytes: processCountersComparable ? Number(after.writeBytes - before.writeBytes) : null,
      sampledAggregateRssBytes: Number(maxRssBytes),
      browserProcessesBefore: before.processCount, browserProcessesAfter: after.processCount };
    measurements.push(measurement);
    console.log(JSON.stringify(measurement));
    await page.evaluate("globalThis.cleanupFixture()");
  }
} catch (cause) {
  await writeFile(resolve(output, "failure.json"), JSON.stringify({ diagnostics,
    error: cause instanceof Error ? cause.message : String(cause), measurements }, null, 2) + "\n");
  throw cause;
} finally {
  await context?.close();
  if (server.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { /* already exited */ } }
  usageLibrary.unload();
  await writeFile(resolve(output, "server.log"), serverOutput);
}
const fields = ["metadataMs", "coldSearchMs", "hotSearchMs", "processReadBytes", "processWriteBytes", "sampledAggregateRssBytes"];
const summaries = Object.fromEntries(fields.map((field) => {
  const values = measurements.filter(row => typeof row[field] === "number").map((row) => Number(row[field])).sort((left, right) => left - right);
  return [field, { count: values.length, min: values[0], p50: values[Math.ceil(values.length * 0.5) - 1],
    p95: values[Math.ceil(values.length * 0.95) - 1], max: values.at(-1) }];
}));
const sourcePaths = ["browserNotesGateway.ts", "browserNotesDatabase.ts", "browserNotesStorage.ts", "browserNoteCatalogOwner.ts",
  "browserNoteCatalogRuntime.ts", "browserNoteObjectSearch.ts"].map((name) => `apps/web/src/core/features/notes/gateways/${name}`);
const sources = await Promise.all(sourcePaths.map(async (path) => ({ path,
  sha256: createHash("sha256").update(await readFile(resolve(original, path))).digest("hex"),
})));
await writeFile(resolve(output, "result.json"), JSON.stringify({ schemaVersion: 1,
  scope: "archived browser IndexedDB production catalog and full-text query over 1001 synthetic notes",
  sourceWorkbenchCommit: "c54f79601cc6bd5fb778b939535a4ef95dd32d70", sources,
  node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
  logicalCpus: cpus().length, totalMemoryBytes: totalmem(),
  fileCacheCondition: "browser process and WASM stay warm across independent fresh IndexedDB databases; OS file caches retained",
  seedingExcludedFromLatency: true, diskIoWindowIncludesSeeding: true,
  physicalIoMethod: "sum proc_pid_rusage v2 disk counters over Chromium process tree",
  memoryMethod: "sample aggregate process-tree resident size every 200ms, including shared mappings", summaries, measurements,
}, null, 2) + "\n");
