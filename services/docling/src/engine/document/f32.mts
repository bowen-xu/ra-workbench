/** Minimal Rust f32 primitives used by original document.rs geometry and DPI.
 * f32::min/max select the non-NaN operand; an `as u32` cast saturates.
 * https://doc.rust-lang.org/std/primitive.f32.html#method.max
 * https://doc.rust-lang.org/reference/expressions/operator-expr.html#numeric-cast */
export const f32=(value:number):number=>Math.fround(value);
export function f32Min(left:number,right:number):number{const a=f32(left),b=f32(right);return Number.isNaN(a)?b:Number.isNaN(b)?a:Math.min(a,b);}
export function f32Max(left:number,right:number):number{const a=f32(left),b=f32(right);return Number.isNaN(a)?b:Number.isNaN(b)?a:Math.max(a,b);}
export function f32Round(value:number):number{const n=f32(value);return f32(Math.sign(n)*Math.round(Math.abs(n)));}
export function f32ToU32(value:number):number{const n=f32(value);return Number.isNaN(n)||n<0?0:n>=0xffff_ffff?0xffff_ffff:Math.trunc(n);}
