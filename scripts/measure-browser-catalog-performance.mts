import {createServer} from "vite";
import {createRequire} from "node:module";
import {execFileSync} from "node:child_process";
import {mkdir, rm, writeFile} from "node:fs/promises";
import {spawn} from "node:child_process";
import path from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const port = Number.parseInt(process.env.RA_BROWSER_PERFORMANCE_PORT ?? "5291", 10);
const rows = Number.parseInt(process.env.RA_BROWSER_PERFORMANCE_ROWS ?? "1001", 10);
const rounds = Number.parseInt(process.env.RA_PERFORMANCE_SAMPLES ?? "3", 10);
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error("BROWSER_PERFORMANCE_PORT_INVALID");
if (!Number.isSafeInteger(rows) || rows < 100 || rows > 10_000) throw new Error("BROWSER_PERFORMANCE_ROWS_INVALID");
if (!Number.isSafeInteger(rounds) || rounds < 2 || rounds > 10) throw new Error("BROWSER_PERFORMANCE_SAMPLES_INVALID");

const outputDirectory = path.join(root, ".tmp/stages-3/browser-catalog-performance");
const harnessDirectory = path.join(root, ".tmp/browser-catalog-performance");
execFileSync(process.execPath, ["--experimental-transform-types", "scripts/prepare-note-query.mts"], {cwd: root, stdio: "inherit"});
await mkdir(harnessDirectory, {recursive: true});
await mkdir(outputDirectory, {recursive: true});
await writeFile(path.join(harnessDirectory, "index.html"), '<!doctype html><title>Browser catalog benchmark</title><p id="state">Loading benchmark</p><script type="module" src="./entry.ts"></script>');
await writeFile(path.join(harnessDirectory, "entry.ts"), `import "/@fs/${path.join(root, "tests/compatibility/browser-catalog-performance-entry.ts").replaceAll("\\", "/")}";`);

const server = await createServer({root: path.join(root, "apps/web"), configFile: path.join(root, "apps/web/vite.config.ts"), mode: "browser-catalog-performance", envDir: false,
  clearScreen: false, server: {host: "127.0.0.1", port, strictPort: true}, fs: {allow: [root]}} as any);
const require = createRequire(path.join(root, "package.json"));
const electronPackage = path.dirname(require.resolve("electron/package.json"));
const electron = process.platform === "darwin" ? path.join(electronPackage, "dist/Electron.app/Contents/MacOS/Electron")
  : process.platform === "win32" ? path.join(electronPackage, "dist/electron.exe") : path.join(electronPackage, "dist/electron/electron");
const main = path.join(harnessDirectory, "main.mjs");
await writeFile(main, `import {app, BrowserWindow} from "electron";
const url = ${JSON.stringify(`http://127.0.0.1:${port}/@fs/${path.join(harnessDirectory, "index.html")}`)};
const rows = ${rows}; const rounds = ${rounds};
app.commandLine.appendSwitch("disable-gpu");
app.whenReady().then(async () => {
  const window = new BrowserWindow({show: false, webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false}});
  await window.loadURL(url);
  await window.webContents.executeJavaScript("new Promise((resolve, reject) => { const deadline = performance.now() + 30000; const check = () => { if (globalThis.benchmarkLoaded) resolve(true); else if (performance.now() >= deadline) reject(new Error('BROWSER_CATALOG_BENCHMARK_LOAD_TIMEOUT')); else setTimeout(check, 20); }; check(); })", true);
  const samples = [];
  for (let round = 1; round <= rounds; round++) {
    await window.webContents.executeJavaScript(\`globalThis.initializeFixture(\${round}, \${rows})\`, true);
    const result = await window.webContents.executeJavaScript("globalThis.measureFixture()", true);
    samples.push({round, ...result});
    console.log("BROWSER_CATALOG_SAMPLE " + JSON.stringify(samples.at(-1)));
    await window.webContents.executeJavaScript("globalThis.cleanupFixture()", true);
  }
  console.log("BROWSER_CATALOG_DONE " + JSON.stringify({rows, rounds, samples}));
  window.destroy(); app.quit();
}).catch(error => { console.error("BROWSER_CATALOG_ERROR " + (error instanceof Error ? error.stack ?? error.message : String(error))); app.exit(1); });`);

await server.listen();
const samples: Record<string, unknown>[] = [];
let output = "";
try {
  const child = spawn(electron, [main], {cwd: root, env: {...process.env, ELECTRON_RUN_AS_NODE: undefined}, stdio: ["ignore", "pipe", "pipe"]});
  const failure = new Promise<never>((_, reject) => child.once("error", reject));
  const completion = new Promise<void>((resolve, reject) => {
    child.stdout.on("data", chunk => {
      const text = String(chunk); output += text;
      for (const line of text.split(/\r?\n/u)) {
        if (line.startsWith("BROWSER_CATALOG_SAMPLE ")) samples.push(JSON.parse(line.slice("BROWSER_CATALOG_SAMPLE ".length)));
        if (line.startsWith("BROWSER_CATALOG_ERROR ")) reject(new Error(line));
      }
    });
    child.stderr.on("data", chunk => { output += String(chunk); });
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`BROWSER_CATALOG_ELECTRON_EXITED_${code}\n${output.slice(-4000)}`)));
  });
  await Promise.race([completion, failure]);
} finally { await server.close(); }

const percentile = (values: readonly number[], fraction: number): number => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!;
};
const summary = (field: string) => {
  const values = samples.map(sample => Number(sample[field])).filter(Number.isFinite);
  return {count: values.length, minMs: Math.min(...values), p50Ms: percentile(values, .5), p95Ms: percentile(values, .95), maxMs: Math.max(...values)};
};
const result = {schemaVersion: 1, status: "passed", date: new Date().toISOString(), rows, rounds, platform: process.platform, arch: process.arch,
  node: process.version, source: "current TypeScript browser note catalog in Electron Chromium", summaries: {
    metadataMs: summary("metadataMs"), coldSearchMs: summary("coldSearchMs"), hotSearchMs: summary("hotSearchMs"), totalMeasuredMs: summary("totalMeasuredMs")}, samples};
await writeFile(path.join(outputDirectory, "result.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result));
await rm(harnessDirectory, {recursive: true, force: true});
