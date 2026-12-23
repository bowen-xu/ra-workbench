import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {afterEach, test} from "node:test";
import {fileURLToPath} from "node:url";
import {
  combinedPreviewIndex,
  combinedPreviewMain,
  parsePreviewArguments,
  readPreviewPlugin,
  readPreviewSurface,
  type PreviewPlugin,
} from "./plugin-combined-preview.mts";

const project = fileURLToPath(new URL("../", import.meta.url));
const temporary: string[] = [];
afterEach(async () => {
  for (const directory of temporary.splice(0)) await fs.rm(directory, {recursive: true, force: true});
});

test("reads the plugin directories as given, with a port and a view when they are asked for", () => {
  const parsed = parsePreviewArguments(["one", "--port", "5180", "--view", "notes", "two"]);
  assert.deepEqual(parsed.plugins, [path.resolve("one"), path.resolve("two")]);
  assert.deepEqual([parsed.port, parsed.view], [5180, "notes"]);
  assert.deepEqual(parsePreviewArguments(["one", "two"]), {plugins: [path.resolve("one"), path.resolve("two")]});
  // One plugin has a preview of its own; a repeat and an unknown option are mistakes.
  for (const argv of [["one"], ["one", "one"], ["one", "--strictPort"], ["one", "two", "--port"], ["one", "two", "--port", "80"], ["one", "two", "--port", "x"]])
    assert.throws(() => parsePreviewArguments(argv), /plugin_preview_/u, argv.join(" "));
});

test("says what a plugin directory lacks before any page is written", async () => {
  const empty = await fs.mkdtemp(path.join(tmpdir(), "workbench-combined-empty-"));
  temporary.push(empty);
  await assert.rejects(readPreviewPlugin(empty), /plugin_preview_entry_missing: .*: package\.json, src\/index\.ts, src\/public\/manifest\.ts/u);
  await fs.writeFile(path.join(empty, "package.json"), '{"name": "x"}');
  await assert.rejects(readPreviewPlugin(empty), /plugin_preview_entry_missing: .*: src\/index\.ts, src\/public\/manifest\.ts/u);
  await fs.mkdir(path.join(empty, "src", "public"), {recursive: true});
  await fs.writeFile(path.join(empty, "src", "index.ts"), "export function activate() {}\n");
  // The files are there; the package then has to say who it is.
  await fs.writeFile(path.join(empty, "src", "public", "manifest.ts"), "export const xManifest = {id: 'x'};\n");
  await assert.rejects(readPreviewPlugin(empty), /plugin_preview_package_invalid/u);
  await fs.writeFile(path.join(empty, "package.json"), '{"name": "@research-assistant/x-plugin", "version": "0.2.0"}');
  assert.deepEqual(await readPreviewPlugin(empty), {directory: await fs.realpath(empty), name: "@research-assistant/x-plugin", version: "0.2.0"});
});

test("writes a page whose module reaches every plugin and the Workbench from their source trees", async () => {
  // Two plugins by directory alone: the page is written from that and their names.
  const plugins: PreviewPlugin[] = [path.join(tmpdir(), "one"), path.join(tmpdir(), "two")]
    .map(directory => ({directory, name: `@research-assistant/${path.basename(directory)}-plugin`, version: "0.1.0"}));
  const directory = path.join(tmpdir(), "page");
  const main = combinedPreviewMain({directory, plugins});
  for (const plugin of plugins) {
    const relative = path.relative(directory, plugin.directory);
    assert.ok(main.includes(`from "${relative}/src/public/manifest.ts"`), relative);
    assert.ok(main.includes(`from "${relative}/src/index.ts"`), relative);
  }
  // The Workbench comes through the names a plugin's own preview imports from
  // the preview host; the page itself names no file of the Workbench.
  for (const [name, exported] of [["app-runtime", "selectAppRuntime"], ["preview-workbench", "PreviewWorkbench"], ["core-capabilities", "coreCapabilities"]])
    assert.ok(main.includes(`import {${exported}} from "@research-assistant/workbench-preview/${name}";`), name);
  assert.ok(main.includes('import "@research-assistant/workbench-preview/styles/tailwind";'));
  assert.ok(main.includes('import "@research-assistant/workbench-preview/styles/global";'));
  assert.ok(
    main.indexOf('import "@research-assistant/workbench-preview/styles/tailwind";')
      < main.indexOf('import "@research-assistant/workbench-preview/styles/global";'),
    "tailwind stylesheet must load before global styles",
  );
  assert.ok(!main.includes("/apps/web/"), "no source path of the Workbench is written into the page");
  assert.ok(main.includes('version: "0.1.0"'));
  assert.ok(!main.includes("initialLocation"), "the application chooses the first view unless one is asked for");
  assert.ok(combinedPreviewMain({directory, plugins, view: "notes"}).includes('initialLocation={{view: "notes"}}'));
  const page = combinedPreviewIndex({directory, plugins});
  assert.match(page, /<title>Workbench preview · @research-assistant\/one-plugin \+ @research-assistant\/two-plugin<\/title>/u);
  // The page is not the Workbench's root, so its module is addressed by its file.
  assert.ok(page.includes(`<script type="module" src="/@fs${directory}/main.tsx">`));
});

test("finds the source of every preview host entry the page imports", async () => {
  // Read from this Workbench: the page cannot start on a name that was dropped.
  const surface = await readPreviewSurface();
  for (const name of ["app-runtime", "app-runtime-provider", "production-workbench-root", "developer-mode", "application-scrollbars", "preview-workbench", "core-capabilities"])
    assert.ok((await fs.stat(surface.modules[name]!)).isFile(), name);
  assert.ok((await fs.stat(surface.styles["global"]!)).isFile());
  assert.equal(surface.modules["preview-workbench"], path.join(project, "apps/web/src/app/previews/PreviewWorkbench.tsx"));
});

test("selects the browser preview manifest when a plugin also exports a *PackageManifest variant", () => {
  const plugins: PreviewPlugin[] = [path.join(tmpdir(), "notes"), path.join(tmpdir(), "literature")]
    .map(directory => ({directory, name: `@research-assistant/${path.basename(directory)}-plugin`, version: "0.1.0"}));
  const main = combinedPreviewMain({directory: path.join(tmpdir(), "page"), plugins});
  const match = main.match(/const declarationOf = item => \{[\s\S]*?\n\};/u);
  assert.ok(match, "generated module defines declarationOf");
  const declarationOf = new Function(`${match[0]}\nreturn declarationOf;`)() as (item: {name: string; declaration: Record<string, unknown>}) => unknown;

  const browserManifest = {id: "literature_library", consumes: {required: []}};
  const packageManifest = {id: "literature_library", consumes: {required: [{id: "core.plugin-background-work", version: 1, provider: "core"}]}};
  assert.equal(declarationOf({
    name: "@research-assistant/literature-library-plugin",
    declaration: {literatureLibraryManifest: browserManifest, literatureLibraryPackageManifest: packageManifest},
  }), browserManifest);

  assert.throws(() => declarationOf({
    name: "@research-assistant/ambiguous-plugin",
    declaration: {firstManifest: {id: "a"}, secondManifest: {id: "b"}},
  }), /plugin_preview_declaration_invalid/u);
});
