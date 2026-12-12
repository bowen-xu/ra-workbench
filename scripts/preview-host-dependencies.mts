import fs from "node:fs/promises";
import path from "node:path";

/** Where pnpm keeps the packages that other packages resolve without a link
 * of their own. It is also the root of every version in the store, so a dev
 * server that may serve these files is given its parent. */
const storeRoot = (root: string): string => path.join(root, "node_modules/.pnpm/node_modules");

type Manifest = {readonly dependencies?: Record<string, unknown>; readonly devDependencies?: Record<string, unknown>};

/** The packages the host names. Its modules are the web application's, so they
 * import what the application imports; the three development packages are what
 * building them needs. */
export function hostPackageDependencies(frontend: Manifest): Record<string, unknown> {
  return {...frontend.dependencies, "@vitejs/plugin-react": frontend.devDependencies?.["@vitejs/plugin-react"],
    "@types/react": frontend.devDependencies?.["@types/react"], "@types/react-dom": frontend.devDependencies?.["@types/react-dom"]};
}

/** Replaces pnpm `workspace:` / `link:` specifiers with the installed package's
 * concrete version so `pnpm pack` can pack the standalone preview host outside
 * the workspace. */
export async function resolveHostPackageDependencies(root: string, frontend: Manifest): Promise<Record<string, unknown>> {
  const dependencies = hostPackageDependencies(frontend);
  const web = path.join(root, "apps", "web");
  for (const [name, specifier] of Object.entries(dependencies)) {
    if (typeof specifier !== "string" || (!specifier.startsWith("workspace:") && !specifier.startsWith("link:"))) continue;
    const manifestPath = path.join(web, "node_modules", name, "package.json");
    const installed = await fs.readFile(manifestPath, "utf8").then(JSON.parse, () => undefined) as {readonly version?: unknown} | undefined;
    if (typeof installed?.version !== "string" || installed.version.length === 0)
      throw new Error(`preview_host_dependencies_missing: cannot resolve ${name} (${specifier}) from ${manifestPath}`);
    dependencies[name] = installed.version;
  }
  return dependencies;
}

/** The preview host is published without its third-party packages; plugin
 * previews resolve them through this link. It sits beside the content-addressed
 * packages, so their file inventory and cache stay unchanged, and every package
 * version under it resolves from the same place. */
export async function linkPreviewHostDependencies(root: string): Promise<string> {
  const target = storeRoot(root);
  if (!(await fs.stat(target).catch(() => undefined))?.isDirectory())
    throw new Error("preview_host_dependencies_missing: install Workbench dependencies first (" + target + ")");
  const parent = path.join(root, "artifacts", "preview-host"), link = path.join(parent, "node_modules");
  await fs.mkdir(parent, {recursive: true});
  const relative = path.relative(parent, target);
  const current = await fs.lstat(link).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (current && !current.isSymbolicLink()) throw new Error("preview_host_dependencies_occupied: " + link);
  if (!current || await fs.readlink(link) !== relative) {
    // Replace an outdated link atomically.
    const staging = link + "." + process.pid + "-" + Date.now();
    await fs.symlink(relative, staging, "dir");
    await fs.rename(staging, link);
  }
  await linkHostPackages(root, target);
  return link;
}

/** pnpm links the packages a project names into that project's own
 * `node_modules`, and keeps at the root of its store only what other packages
 * need there. The host has the web application's imports and no project of its
 * own, so each package it names is linked here for it as well. What pnpm linked
 * stays while it is the same package; another package under the same name is
 * refused instead of being loaded beside the application's. */
async function linkHostPackages(root: string, store: string): Promise<void> {
  const web = path.join(root, "apps", "web");
  const frontend = await fs.readFile(path.join(web, "package.json"), "utf8").then(JSON.parse, () => {
    throw new Error("preview_host_dependencies_missing: the web application is not at " + web);
  }) as Manifest;
  for (const name of Object.keys(hostPackageDependencies(frontend))) {
    const installed = await fs.realpath(path.join(web, "node_modules", name)).catch(() => undefined);
    if (installed === undefined)
      throw new Error(`preview_host_dependencies_missing: the web application does not have ${name}; install Workbench dependencies first`);
    const link = path.join(store, name);
    const linked = await fs.realpath(link).catch(() => undefined);
    if (linked === installed) continue;
    if (linked !== undefined) throw new Error(`preview_host_dependencies_conflict: ${link} is another ${name} than the web application's`);
    const staging = link + "." + process.pid + "-" + Date.now();
    await fs.mkdir(path.dirname(link), {recursive: true});
    await fs.symlink(path.relative(path.dirname(link), installed), staging, "dir");
    await fs.rename(staging, link);
  }
}
