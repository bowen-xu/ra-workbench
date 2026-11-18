// Product-selected model resource owner for the original docling-pdf workers.
// Resource verification and identity remain the existing docling-runtime owner.
import {readFile} from 'node:fs/promises';
import {resolve, isAbsolute} from 'node:path';
import type {InferenceSession} from 'onnxruntime-node';
import {runtime} from '../inference-runtime.mts';
import {readManifest, verifyModelResources, type ModelManifest} from '../model-resources.mts';
import {nonempty} from './env.mts';
export class ModelContext {
  constructor(readonly directory: string, readonly manifest: ModelManifest) {}
  static async open(directory: string, supplied?: ModelManifest): Promise<ModelContext> {
    const root = resolve(directory), manifest = supplied ?? await readManifest(resolve(root, 'manifest.json'));
    await verifyModelResources(root, manifest);
    return new ModelContext(root, manifest);
  }
  /** Original explicit model override wins; launcher already pins these to the
   * verified model directory. Otherwise use that same selected resource root. */
  path(filename: string, environmentKey?: string): string {
    const override = environmentKey === undefined ? null : nonempty(environmentKey);
    return override === null ? resolve(this.directory, filename) : isAbsolute(override) ? override : resolve(override);
  }
  async session(filename: string, environmentKey: string | undefined, intra: number): Promise<InferenceSession> {
    return runtime.InferenceSession.create(this.path(filename, environmentKey), {
      executionProviders: ['cpu'], intraOpNumThreads: intra, interOpNumThreads: 1, logSeverityLevel: 3,
    });
  }
  async text(filename: string, environmentKey?: string): Promise<string> {
    return readFile(this.path(filename, environmentKey), 'utf8');
  }
}
