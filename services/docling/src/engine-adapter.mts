import type { ConversionPipeline } from './service.mts';
import type { ApplicationPatches } from './patches/index.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ModelManifest} from './model-resources.mts';

/** Complete upstream Pipeline API used by the original daemon, not a parallel parser. */
export interface OriginalPipelinePort {
  setCancelFlag(flag: AbortSignal | null): void;
  setProgress(progress: ((done: number, total: number) => void) | null): void;
  convertOutcome(bytes: Uint8Array, password: string | null, name: string): Promise<{
    document: { exportToJsonValue(): JsonValue };
    completion: { timedOut(): boolean };
  }>;
  close(): Promise<void>;
}
export interface OriginalPipelineFactory {
  open(modelDirectory: string, options: {
    ocrEngine: 'ppocr'; ocrScale: 3; precision: 'fp32'; executionProvider: 'cpu'; applicationPatches: ApplicationPatches;
  }): Promise<OriginalPipelinePort>;
}

/** The daemon has already verified this exact manifest before opening models.
 * The complete original engine owns workers, assembly, hooks and JSON export. */
export function createOriginalPipelineFactory(verifiedManifest?: ModelManifest): OriginalPipelineFactory {
  return {
    async open(modelDirectory, options) {
      const [{Pipeline}, {ModelContext}] = await Promise.all([
        import('./engine/pipeline.mts'), import('./engine/model-context.mts'),
      ]);
      const context = verifiedManifest === undefined ? await ModelContext.open(modelDirectory) : new ModelContext(modelDirectory, verifiedManifest);
      const pipeline = await Pipeline.new(context, options.applicationPatches);
      try {
        pipeline.ocrEngine(options.ocrEngine).ocrScale(options.ocrScale);
        await pipeline.warmUp();
        return pipeline;
      } catch (cause) {
        // Rust drops any partially loaded worker/slot before returning its error.
        await pipeline.close().catch(() => undefined);
        throw cause;
      }
    },
  };
}

export async function loadOriginalPipeline(factory: OriginalPipelineFactory, modelDirectory: string,
  options: Parameters<OriginalPipelineFactory['open']>[1]): Promise<ConversionPipeline & { close(): Promise<void> }> {
  return conversionAdapter(await factory.open(modelDirectory, options));
}

/** Exact service.rs set hooks -> convert_outcome -> clear hooks -> export sequence. */
export function conversionAdapter(pipeline: OriginalPipelinePort): ConversionPipeline & { close(): Promise<void> } {
  return {
    async convert(bytes, signal, progress) {
      if (signal.aborted) throw new Error('cancelled');
      pipeline.setCancelFlag(signal); pipeline.setProgress(progress);
      let result: Awaited<ReturnType<OriginalPipelinePort['convertOutcome']>>;
      try { result = await pipeline.convertOutcome(bytes, null, 'document.pdf'); }
      finally { pipeline.setProgress(null); pipeline.setCancelFlag(null); }
      if (signal.aborted) throw new Error('cancelled');
      return { document: result.document.exportToJsonValue(), timedOut: result.completion.timedOut() };
    },
    close: () => pipeline.close(),
  };
}
