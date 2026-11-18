// Port of docling-pdf/src/textparse.rs::parse_tounicode/codes (MIT).
export function parseToUnicode(data:Uint8Array):Map<number,string> {
  const text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(data),map=new Map<number,string>();
  const hex=(s:string):number[]|null=>{s=s.trim();if(!s.startsWith('<')||!s.endsWith('>'))return null;const h=s.slice(1,-1),bytes:number[]=[];for(let i=0;i<h.length;i+=2){const p=h.slice(i,i+2);if(p.length===2&&/^[a-f0-9]{2}$/i.test(p))bytes.push(parseInt(p,16));}const units:number[]=[];for(let i=0;i<bytes.length;i+=2)units.push(i+1<bytes.length?(bytes[i]!<<8)|bytes[i+1]!:bytes[i]!);return units;};
  const str=(u:readonly number[]):string=>new TextDecoder('utf-16be',{ignoreBOM:true}).decode(Uint8Array.from(u.flatMap(x=>[x>>8,x&255])));
  const code=(u:readonly number[]):number=>u.reduce((a,x)=>((a<<16)|x)>>>0,0);
  const tokens:string[]=[];
  for(let i=0;i<text.length;){const c=text[i]!;if(/[\t\n\v\f\r ]/.test(c)){++i;continue;}if(c==='<'){const start=i;while(i<text.length&&text[i]!=='>')++i;++i;tokens.push(text.slice(start,Math.min(i,text.length)));}else if(c==='['||c===']'){tokens.push(c);++i;}else{const start=i;while(i<text.length&&!/[\t\n\v\f\r <\[\]]/.test(text[i]!))++i;tokens.push(text.slice(start,i));}}
  let i=0;while(i<tokens.length){
    if(tokens[i]==='beginbfchar'){++i;while(i+1<tokens.length&&tokens[i]!=='endbfchar'){const src=hex(tokens[i]!),dst=hex(tokens[i+1]!);if(src&&dst)map.set(code(src),str(dst));i+=2;}}
    else if(tokens[i]==='beginbfrange'){++i;while(i+2<tokens.length&&tokens[i]!=='endbfrange'){const loU=hex(tokens[i]!),hiU=hex(tokens[i+1]!);if(!loU||!hiU){++i;continue;}const lo=code(loU),hi=code(hiU);
      if(tokens[i+2]==='['){let j=i+3,c=lo;while(j<tokens.length&&tokens[j]!==']'){const dst=hex(tokens[j]!);if(dst)map.set(c,str(dst));c=(c+1)>>>0;++j;}i=j+1;}
      else{const dst=hex(tokens[i+2]!);if(dst){const base=code(dst);for(let c=lo;c<=hi;c++){const cp=(base+c-lo)>>>0;if(cp<=0x10ffff&&!(cp>=0xd800&&cp<=0xdfff))map.set(c,String.fromCodePoint(cp));}i+=3;}else ++i;}
    }}else ++i;
  }return map;
}
export function codes(twoByte:boolean,bytes:Uint8Array):number[]{if(!twoByte)return Array.from(bytes);const out:number[]=[];for(let i=0;i<bytes.length;i+=2)out.push(i+1<bytes.length?(bytes[i]!<<8)|bytes[i+1]!:bytes[i]!);return out;}
export function decomposeLigatures(s:string):string{const replacement=['ff','fi','fl','ffi','ffl','ft','st'];return Array.from(s,c=>replacement[c.codePointAt(0)!-0xfb00]??c).join('');}
