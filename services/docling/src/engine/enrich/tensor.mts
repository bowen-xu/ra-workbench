import type {InferenceSession, Tensor} from 'onnxruntime-node';
export function floatOutput(outputs: InferenceSession.ReturnType, name: string, stage: string): Float32Array {
  const value = outputs[name];
  if (value === undefined || value.type !== 'float32' || !(value.data instanceof Float32Array)) throw new Error(`${stage}: expected f32 output ${name}`);
  return value.data;
}
export function requiredOutput(outputs: InferenceSession.ReturnType, name: string): Tensor {
  const value = outputs[name]; if (value === undefined) throw new Error(`code-formula: ${name} missing`); return value;
}
// Rust f32::total_cmp, including signed zero and NaN payload ordering.
const bits = new DataView(new ArrayBuffer(4));
function ordered(value: number): number {
  bits.setFloat32(0, value, true); const signed = bits.getInt32(0, true);
  return signed ^ ((signed >> 31) >>> 1);
}
export function floatCompare(left: number, right: number): number {return Math.sign(ordered(left) - ordered(right));}
