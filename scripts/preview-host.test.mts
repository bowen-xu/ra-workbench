import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {afterEach, test} from "node:test";
import {fileURLToPath} from "node:url";
import {createPluginPreviewConfig, emitPreviewModules} from "../preview-host/plugin-preview.mts";
import {hostPackageDependencies, linkPreviewHostDependencies, resolveHostPackageDependencies} from "./preview-host-dependencies.mts";

const project = fileURLToPath(new URL("../", import.meta.url));
const temporary: string[] = [];
afterEach(async () => {
  for (const directory of temporary.splice(0)) await fs.rm(directory, {recursive: true, force: true});
});
async function fixture(text: string): Promise<Parameters<typeof emitPreviewModules>[0]> {
  const root = await fs.mkdtemp(path.join(tmpdir(), "workbench-preview-"));
  temporary.push(root);
  for (const directory of ["src", "node_modules", "work", "logs"]) await fs.mkdir(path.join(root, directory));
  await fs.symlink(path.join(project, "node_modules/typescript"), path.join(root, "node_modules/typescript"));
  await fs.writeFile(path.join(root, "package.json"), '{"type":"module"}');
  await fs.writeFile(path.join(root, "src/index.ts"), text);
  const config = path.join(root, "tsconfig.json");
  await fs.writeFile(config, JSON.stringify({compilerOptions: {module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: []}, files: ["src/index.ts"]}));
  return {root, config, sourceRoots: ["src"], output: path.join(root, "modules"),
    workDirectory: path.join(root, "work"), logDirectory: path.join(root, "logs")};
}

test("refuses publication when a moved stylesheet is absent", async () => {
  const options = await fixture('import "./view.css"; export const value = 1;');
  await assert.rejects(emitPreviewModules(options), /preview_resource_missing: src\/index.js -> .\/view.css/u);
});

test("retains styles and generated Wasm loaders in the compiled public closure", async () => {
  const options = await fixture('import "./view.css"; export const loader = new URL("./.generated/kernel.js", import.meta.url);');
  await fs.writeFile(path.join(options.root, "src/view.css"), ".view {display: grid;}\n");
  await fs.mkdir(path.join(options.root, "src/.generated"));
  await fs.writeFile(path.join(options.root, "src/.generated/kernel.js"), "export const value = 42;\n");
  // The browser note query engine is loaded through a generated `.mjs` wrapper;
  // a dev server that finds it absent builds the address `…/undefined`.
  await fs.writeFile(path.join(options.root, "src/.generated/engine.mjs"), 'export * from "./kernel.js";\n');
  await fs.writeFile(path.join(options.root, "src/.generated/kernel_bg.wasm"), new Uint8Array([0, 97, 115, 109]));
  await emitPreviewModules(options);
  assert.match(await fs.readFile(path.join(options.output, "src/index.js"), "utf8"), /new URL/u);
  assert.equal(await fs.readFile(path.join(options.output, "src/view.css"), "utf8"), ".view {display: grid;}\n");
  assert.equal(await fs.readFile(path.join(options.output, "src/.generated/kernel.js"), "utf8"), "export const value = 42;\n");
  assert.equal(await fs.readFile(path.join(options.output, "src/.generated/engine.mjs"), "utf8"), 'export * from "./kernel.js";\n');
  assert.deepEqual(await fs.readFile(path.join(options.output, "src/.generated/kernel_bg.wasm")), Buffer.from([0, 97, 115, 109]));
  await assert.rejects(fs.access(path.join(options.output, "src/index.ts")));
  await fs.access(path.join(options.output, "src/index.d.ts"));
});

test("rewrites TypeScript source extensions in published declaration imports", async () => {
  const options = await fixture('export type {Value} from "./types.ts";');
  await fs.writeFile(path.join(options.root, "src/types.ts"), "export interface Value {readonly id: string;}\n");
  await emitPreviewModules(options);
  const declaration = await fs.readFile(path.join(options.output, "src/index.d.ts"), "utf8");
  assert.match(declaration, /\.\/types\.js/u);
  assert.doesNotMatch(declaration, /\.\/types\.ts/u);
});

test("rewrites inherited tsconfig path aliases to relative imports in emitted JS and declarations", async () => {
  const options = await fixture('export {cn, type ClassName} from "@/ui/utils"; export {Button} from "@/ui";');
  await fs.mkdir(path.join(options.root, "src/ui"), {recursive: true});
  await fs.writeFile(path.join(options.root, "src/ui/utils.ts"), "export type ClassName = string; export const cn = (value: ClassName): ClassName => value;\n");
  await fs.writeFile(path.join(options.root, "src/ui/index.ts"), 'export const Button = "button";\n');
  await fs.writeFile(path.join(options.root, "tsconfig.base.json"), JSON.stringify({
    compilerOptions: {module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [], paths: {"@/*": ["./src/*"]}},
  }));
  await fs.writeFile(options.config, JSON.stringify({extends: "./tsconfig.base.json", files: ["src/index.ts"]}));
  await emitPreviewModules(options);
  const js = await fs.readFile(path.join(options.output, "src/index.js"), "utf8");
  const dts = await fs.readFile(path.join(options.output, "src/index.d.ts"), "utf8");
  assert.match(js, /from "\.\/ui\/utils\.js"/u);
  assert.match(js, /from "\.\/ui\/index\.js"/u);
  assert.doesNotMatch(js, /@\//u);
  assert.match(dts, /from "\.\/ui\/utils\.js"/u);
  assert.match(dts, /from "\.\/ui\/index\.js"/u);
  assert.doesNotMatch(dts, /@\//u);
});

/** A package as pnpm installs it for the web application: one directory in the
 * store, linked under the application. */
async function installed(root: string, name: string): Promise<string> {
  const directory = path.join(root, "node_modules/.pnpm", name.replace(/^@/u, "").replaceAll("/", "-"), "node_modules", ...name.split("/"));
  await fs.mkdir(directory, {recursive: true});
  await fs.writeFile(path.join(directory, "package.json"), JSON.stringify({name, version: "1.0.0"}));
  const link = path.join(root, "apps/web/node_modules", ...name.split("/"));
  await fs.mkdir(path.dirname(link), {recursive: true});
  await fs.symlink(path.relative(path.dirname(link), directory), link, "dir");
  return directory;
}

test("links the host's packages beside the content-addressed packages", async () => {
  const {hostDependencies} = await import("../preview-host/plugin-preview.mts");
  const root = await fs.mkdtemp(path.join(tmpdir(), "workbench-preview-host-"));
  temporary.push(root);
  await assert.rejects(linkPreviewHostDependencies(root), /preview_host_dependencies_missing/u);
  const store = path.join(root, "node_modules/.pnpm/node_modules");
  // What pnpm linked itself: the application's react, reached from above, and
  // a package that is not the host's.
  const react = await installed(root, "react");
  await fs.mkdir(path.join(store, "rolldown"), {recursive: true});
  await fs.symlink(path.relative(store, react), path.join(store, "react"), "dir");
  // The host names the application's runtime dependencies and three of its
  // development packages; the rest of those are not its.
  const web = path.join(root, "apps/web");
  const dependencies = {react: "1.0.0", sonner: "1.0.0", "@ariakit/react": "1.0.0"};
  const devDependencies = {"@vitejs/plugin-react": "1.0.0", "@types/react": "1.0.0", "@types/react-dom": "1.0.0", vite: "1.0.0"};
  const manifest = (extra: Record<string, string>): Promise<void> =>
    fs.writeFile(path.join(web, "package.json"), JSON.stringify({dependencies: {...dependencies, ...extra}, devDependencies}));
  await manifest({});
  const packages = new Map(await Promise.all(["sonner", "@ariakit/react", "@vitejs/plugin-react", "@types/react", "@types/react-dom", "vite"]
    .map(async name => [name, await installed(root, name)] as const)));
  const host = path.join(root, "artifacts/preview-host", "a".repeat(64), "package");
  await fs.mkdir(host, {recursive: true});
  const link = await linkPreviewHostDependencies(root);
  assert.equal(link, path.join(root, "artifacts/preview-host/node_modules"));
  assert.equal(await fs.readlink(link), "../../node_modules/.pnpm/node_modules");
  assert.equal(await linkPreviewHostDependencies(root), link, "an existing link is kept");
  await fs.access(path.join(host, "../../node_modules/react"));
  // What the application has is what the host finds; what pnpm linked stays.
  for (const [name, directory] of packages) {
    if (name === "vite") await assert.rejects(fs.lstat(path.join(store, name)), /ENOENT/u);
    else assert.equal(path.resolve(store, await fs.readlink(path.join(store, name))), await fs.realpath(directory), name);
  }
  assert.equal(await fs.readlink(path.join(store, "react")), path.relative(store, react));
  assert.deepEqual((await fs.readdir(store)).sort(), ["@ariakit", "@types", "@vitejs", "react", "rolldown", "sonner"]);
  assert.deepEqual(hostDependencies(host), [await fs.realpath(path.join(root, "node_modules/.pnpm"))]);
  assert.deepEqual((await fs.readdir(host)), [], "the package itself stays free of links");
  // A package the host names that the application does not have is not found elsewhere.
  await manifest({"lucide-react": "1.0.0"});
  await assert.rejects(linkPreviewHostDependencies(root), /preview_host_dependencies_missing: the web application does not have lucide-react/u);
  // Another package under a name the host uses would be loaded beside the application's.
  await fs.mkdir(path.join(root, "another-sonner"), {recursive: true});
  await fs.rm(path.join(store, "sonner"));
  await fs.symlink("../../../another-sonner", path.join(store, "sonner"), "dir");
  await assert.rejects(linkPreviewHostDependencies(root), /preview_host_dependencies_conflict: .*\/sonner is another sonner than the web application's/u);
  await fs.rm(link);
  await fs.mkdir(link);
  await assert.rejects(linkPreviewHostDependencies(root), /preview_host_dependencies_occupied/u);
});

test("names the packages of the web application that the host is published with", () => {
  const frontend = {dependencies: {react: "19.0.0", sonner: "2.0.0"}, devDependencies: {vite: "8.0.0", "@vitejs/plugin-react": "6.0.0",
    "@types/react": "19.0.0", "@types/react-dom": "19.0.0", "@types/node": "25.0.0"}};
  assert.deepEqual(hostPackageDependencies(frontend), {react: "19.0.0", sonner: "2.0.0", "@vitejs/plugin-react": "6.0.0",
    "@types/react": "19.0.0", "@types/react-dom": "19.0.0"});
});

test("resolves workspace and link specifiers to concrete versions for packing", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "preview-host-resolve-"));
  temporary.push(root);
  const pkgDir = path.join(root, "apps/web/node_modules/@research-assistant/workbench-capabilities");
  await fs.mkdir(pkgDir, {recursive: true});
  await fs.writeFile(path.join(pkgDir, "package.json"), JSON.stringify({name: "@research-assistant/workbench-capabilities", version: "0.8.0"}));
  const frontend = {
    dependencies: {react: "19.0.0", "@research-assistant/workbench-capabilities": "workspace:*"},
    devDependencies: {"@vitejs/plugin-react": "6.0.0", "@types/react": "19.0.0", "@types/react-dom": "19.0.0"},
  };
  assert.deepEqual(await resolveHostPackageDependencies(root, frontend), {
    react: "19.0.0",
    "@research-assistant/workbench-capabilities": "0.8.0",
    "@vitejs/plugin-react": "6.0.0",
    "@types/react": "19.0.0",
    "@types/react-dom": "19.0.0",
  });
});

test("leaves React's CommonJS entries to the dependency optimizer and binds the other exported subpaths", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "workbench-preview-config-"));
  temporary.push(root);
  const preview = path.join(root, "preview");
  const host = path.join(root, "host");
  const modules = path.join(preview, "node_modules");
  const web = path.join(project, "apps/web/node_modules");
  for (const directory of [path.join(modules, "@research-assistant"), path.join(modules, "@example"), path.join(host, "public"),
    path.join(host, "node_modules/@vitejs")]) await fs.mkdir(directory, {recursive: true});
  // The host is the published package the preview links. The React plugin and
  // the two readers its configuration names are the web application's.
  await fs.writeFile(path.join(host, "package.json"), JSON.stringify({name: "@research-assistant/workbench-preview",
    exports: {"./package.json": "./package.json"}}));
  await fs.writeFile(path.join(host, "preview-host.json"), JSON.stringify({version: "0.0.0", sdkFacades: []}));
  for (const name of ["@vitejs/plugin-react", "decode-named-character-reference", "hast-util-from-html-isomorphic"]) {
    await fs.symlink(path.join(web, ...name.split("/")), path.join(host, "node_modules", ...name.split("/")), "dir");
  }
  await fs.symlink(host, path.join(modules, "@research-assistant/workbench-preview"), "dir");
  // React as the preview installs it, and one more package with an exported subpath.
  await fs.symlink(path.join(web, "react"), path.join(modules, "react"), "dir");
  const pkg = path.join(root, "pkg");
  await fs.mkdir(pkg);
  await fs.writeFile(path.join(pkg, "package.json"), JSON.stringify({name: "@example/pkg",
    exports: {"./package.json": "./package.json", ".": "./index.js", "./feature": "./feature.js"}}));
  await fs.writeFile(path.join(pkg, "index.js"), "export const index = 1;\n");
  await fs.writeFile(path.join(pkg, "feature.js"), "export const feature = 1;\n");
  await fs.symlink(pkg, path.join(modules, "@example/pkg"), "dir");
  await fs.writeFile(path.join(preview, "package.json"), JSON.stringify({name: "@example/preview",
    dependencies: {"@research-assistant/workbench-preview": "link:node_modules/@research-assistant/workbench-preview", react: "19.0.0", "@example/pkg": "1.0.0"}}));
  await fs.writeFile(path.join(preview, "public-modules.json"), "[]");
  const config = await createPluginPreviewConfig({root, previewDirectory: preview});
  const binding = config.plugins.flat().find(plugin => plugin?.name === "dependency-preview-bindings");
  assert.ok(binding, "the preview binds its own packages");
  // Bound to their files, these give a named import nothing to bind to.
  for (const id of ["react/jsx-runtime", "react/jsx-dev-runtime", "react-dom/client"]) assert.equal(binding.resolveId(id), undefined, id);
  assert.equal(binding.resolveId("@example/pkg/feature"), path.join(await fs.realpath(pkg), "feature.js"));
  // Nothing of the Workbench imports it any more; listed, it only warns in every preview.
  assert.equal(config.optimizeDeps.include, undefined);
});

test("re-resolves a repointed preview-host symlink in the same process without stale require.resolve caching", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "workbench-preview-relink-"));
  temporary.push(root);
  const preview = path.join(root, "preview");
  const modules = path.join(preview, "node_modules/@research-assistant");
  const web = path.join(project, "apps/web/node_modules");
  await fs.mkdir(modules, {recursive: true});
  await fs.symlink(path.join(web, "react"), path.join(preview, "node_modules/react"), "dir");
  await fs.writeFile(path.join(preview, "package.json"), JSON.stringify({
    name: "@example/preview",
    dependencies: {"@research-assistant/workbench-preview": "link:node_modules/@research-assistant/workbench-preview", react: "19.0.0"},
  }));
  await fs.writeFile(path.join(preview, "public-modules.json"), "[]");
  const makeHost = async (name: string): Promise<string> => {
    const dir = path.join(root, name);
    await fs.mkdir(path.join(dir, "public"), {recursive: true});
    await fs.mkdir(path.join(dir, "node_modules/@vitejs"), {recursive: true});
    await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({
      name: "@research-assistant/workbench-preview",
      exports: {"./package.json": "./package.json", "./app-toaster": "./modules/AppToaster.js"},
    }));
    await fs.writeFile(path.join(dir, "preview-host.json"), JSON.stringify({version: "0.0.0", sdkFacades: []}));
    for (const dep of ["@vitejs/plugin-react", "decode-named-character-reference", "hast-util-from-html-isomorphic", "pdfjs-dist"]) {
      await fs.symlink(path.join(web, ...dep.split("/")), path.join(dir, "node_modules", ...dep.split("/")), "dir");
    }
    return dir;
  };
  const hostA = await makeHost("host-a");
  const hostB = await makeHost("host-b");
  const link = path.join(modules, "workbench-preview");
  await fs.symlink(hostA, link, "dir");
  const first = await createPluginPreviewConfig({root, previewDirectory: preview});
  assert.equal(first.publicDir, path.join(await fs.realpath(hostA), "public"));
  await fs.rm(link);
  await fs.symlink(hostB, link, "dir");
  const second = await createPluginPreviewConfig({root, previewDirectory: preview});
  assert.equal(second.publicDir, path.join(await fs.realpath(hostB), "public"));
});
