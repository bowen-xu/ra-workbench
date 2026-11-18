/** Rust f64 helpers required by the fixed tf_match.rs algorithm. */
export const min=(left:number,right:number):number=>Number.isNaN(left)?right:Number.isNaN(right)?left:Math.min(left,right);
export const max=(left:number,right:number):number=>Number.isNaN(left)?right:Number.isNaN(right)?left:Math.max(left,right);
const bits=new DataView(new ArrayBuffer(8));
function totalCompare(left:number,right:number):number{bits.setFloat64(0,left,false);const l=bits.getBigInt64(0,false);bits.setFloat64(0,right,false);const r=bits.getBigInt64(0,false);const a=l^((l>>63n)&0x7fff_ffff_ffff_ffffn),b=r^((r>>63n)&0x7fff_ffff_ffff_ffffn);return a<b?-1:a>b?1:0;}
export function median(values:number[]):number{values.sort(totalCompare);const length=values.length;if(length===0)return 0;const middle=values[Math.floor(length/2)];if(middle===undefined)throw new RangeError('median index');if(length%2)return middle;const prior=values[length/2-1];if(prior===undefined)throw new RangeError('median prior');return(prior+middle)/2;}
/** round_ties_even followed by Rust's saturating `as i64` cast. */
export function pyRound(value:number):bigint{if(Number.isNaN(value))return 0n;if(value>=2**63)return 0x7fff_ffff_ffff_ffffn;if(value<=-(2**63))return-0x8000_0000_0000_0000n;const lower=Math.floor(value),fraction=value-lower;const rounded=fraction<0.5?lower:fraction>0.5?lower+1:lower%2===0?lower:lower+1;return BigInt(rounded);}
