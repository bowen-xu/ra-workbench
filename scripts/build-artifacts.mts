import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

export interface CachedBuildContext {
  readonly workDirectory: string;
  readonly output: string;
  readonly logDirectory: string;
  readonly [key: string]: unknown;
}
export interface CachedBuildOptions {
  readonly root: string;
  readonly kind: string;
  readonly args?: readonly string[];
  readonly exclude?: readonly string[];
  readonly inputs: readonly string[];
}
export interface CachedBuildReceipt<T> {
  readonly status: string;
  readonly cacheHit: boolean;
  readonly output: string;
  readonly buildKey: string;
  readonly artifactKey: string;
  readonly receipt: unknown;
  readonly result: T;
  readonly [key: string]: unknown;
}
type Implementation = <T>(options: CachedBuildOptions, run: (context: CachedBuildContext) => Promise<T>) => Promise<CachedBuildReceipt<T>>;

const implementation = await import(pathToFileURL(path.resolve(fileURLToPath(new URL("../.dependencies/sdk/tooling/build-artifacts.mjs", import.meta.url)))).href) as {withCachedBuild?: Implementation};
if (implementation.withCachedBuild === undefined) throw new Error("BUILD_ARTIFACTS_IMPLEMENTATION_MISSING");
export const withCachedBuild: Implementation = implementation.withCachedBuild;
