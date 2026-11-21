// Rust DefaultHasher/SipHasher13 with zero keys, Hash for &[u8] on the
// original 64-bit desktop targets: write_usize(length), then write(bytes).
// Identity is a u64; it must never cross a JavaScript number conversion.
const MASK=(1n<<64n)-1n;
const rot=(x:bigint,n:bigint):bigint=>((x<<n)|(x>>(64n-n)))&MASK;
export function hashByteSlice(bytes:Uint8Array):bigint {
  let v0=0x736f6d6570736575n,v1=0x646f72616e646f6dn,v2=0x6c7967656e657261n,v3=0x7465646279746573n;
  const round=():void=>{v0=(v0+v1)&MASK;v1=rot(v1,13n);v1^=v0;v0=rot(v0,32n);v2=(v2+v3)&MASK;v3=rot(v3,16n);v3^=v2;v0=(v0+v3)&MASK;v3=rot(v3,21n);v3^=v0;v2=(v2+v1)&MASK;v1=rot(v1,17n);v1^=v2;v2=rot(v2,32n);};
  const word=(m:bigint):void=>{v3^=m;round();v0^=m;};
  word(BigInt(bytes.length));
  let i=0;for(;i+8<=bytes.length;i+=8){let m=0n;for(let k=0;k<8;k++)m|=BigInt(bytes[i+k]!)<<BigInt(8*k);word(m);}
  let last=(BigInt(bytes.length+8)&255n)<<56n;for(let k=0;i+k<bytes.length;k++)last|=BigInt(bytes[i+k]!)<<BigInt(k*8);
  word(last);v2^=255n;round();round();round();return(v0^v1^v2^v3)&MASK;
}
export const hashBytes = hashByteSlice;
