import fs from "node:fs/promises";
import path from "node:path";

/** The preview host is published without its third-party packages; plugin
 * previews resolve them through this link. It sits beside the content-addressed
 * packages, so their file inventory and cache stay unchanged, and every package
 * version under it resolves from the same place. */
export async function linkPreviewHostDependencies(root: string): Promise<string> {
  const target = path.join(root, "node_modules/.pnpm/node_modules");
  if (!(await fs.stat(target).catch(() => undefined))?.isDirectory())
    throw new Error("preview_host_dependencies_missing: install Workbench dependencies first (" + target + ")");
  const parent = path.join(root, "artifacts/preview-host"), link = path.join(parent, "node_modules");
  await fs.mkdir(parent, {recursive: true});
  const relative = path.relative(parent, target);
  const current = await fs.lstat(link).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (current && !current.isSymbolicLink()) throw new Error("preview_host_dependencies_occupied: " + link);
  if (current && await fs.readlink(link) === relative) return link;
  // Replace an outdated link atomically.
  const staging = link + "." + process.pid + "-" + Date.now();
  await fs.symlink(relative, staging, "dir");
  await fs.rename(staging, link);
  return link;
}
