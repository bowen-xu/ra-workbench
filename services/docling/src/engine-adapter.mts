import type { ConversionPipeline } from './service.mts';
import type { ApplicationPatches } from './patches/index.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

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
