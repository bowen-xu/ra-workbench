/** Original TableFormer model inventory selection and one-time missing warning. */
import {existsSync} from 'node:fs';
import {flag, nonempty} from '../env.mts';
import type {ModelContext} from '../model-context.mts';
export function resolvedPaths(context: ModelContext): [string, string, string] {
  const preferFp32 = flag('DOCLING_RS_FP32');
  const encoderOverride = nonempty('DOCLING_TABLEFORMER_ENCODER');
  const encoderCandidates = preferFp32 ? ['tableformer/encoder.onnx'] : ['tableformer/encoder_fp16.onnx', 'tableformer/encoder.onnx'];
  const encoder = encoderOverride === null ? encoderCandidates.map(path => context.path(path)).find(existsSync) ?? context.path('tableformer/encoder.onnx') : context.path('tableformer/encoder.onnx', 'DOCLING_TABLEFORMER_ENCODER');
  const decoderOverride = nonempty('DOCLING_TABLEFORMER_DECODER');
  const decoderCandidates = preferFp32 ? ['tableformer/decoder_kv.onnx', 'tableformer/decoder.onnx']
    : ['tableformer/decoder_kv_int8.onnx', 'tableformer/decoder_kv.onnx', 'tableformer/decoder_int8.onnx', 'tableformer/decoder.onnx'];
  const decoder = decoderOverride === null ? decoderCandidates.map(path => context.path(path)).find(existsSync) ?? context.path('tableformer/decoder.onnx') : context.path('tableformer/decoder.onnx', 'DOCLING_TABLEFORMER_DECODER');
  return [encoder, decoder, context.path('tableformer/bbox.onnx', 'DOCLING_TABLEFORMER_BBOX')];
}
let warned = false;
export function warnMissingOnce(encoder: string, decoder: string, bbox: string): void {
  if (warned) return;
  warned = true;
  console.error(`docling.rs: TableFormer models not found (checked ${encoder}, ${decoder}, ${bbox}); tables will use geometric reconstruction instead of ML table-structure recognition. Set DOCLING_TABLEFORMER_ENCODER / DOCLING_TABLEFORMER_DECODER / DOCLING_TABLEFORMER_BBOX to enable it (see README.md).`);
}
