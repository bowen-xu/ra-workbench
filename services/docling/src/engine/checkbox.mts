// Port of docling-pdf/src/checkbox.rs (MIT; see THIRD_PARTY_NOTICES.md).
export interface CheckBox { l: number; t: number; r: number; b: number; checked: boolean }
export type Ink = { kind: 'seg'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'rect' | 'blot'; l: number; b: number; r: number; t: number };
export const MIN_SIDE = 5, MAX_SIDE = 24;
const TOL = 0.75;
export function inkBbox(ink: Ink): [number, number, number, number] {
  return ink.kind === 'seg' ? [Math.min(ink.x0, ink.x1), Math.min(ink.y0, ink.y1), Math.max(ink.x0, ink.x1), Math.max(ink.y0, ink.y1)] : [ink.l, ink.b, ink.r, ink.t];
}
export function worthKeeping(ink: Ink): boolean { const [l,b,r,t] = inkBbox(ink); return r-l <= MAX_SIDE+TOL && t-b <= MAX_SIDE+TOL; }
type Square = { box: [number, number, number, number]; edges: number[] };
function squareSides(w: number, h: number): boolean { const lo=Math.min(w,h),hi=Math.max(w,h); return lo>=MIN_SIDE&&hi<=MAX_SIDE&&hi-lo<=.15*hi; }
export function find(inks: readonly Ink[], pageH: number): CheckBox[] {
  const squares: Square[] = [];
  inks.forEach((ink,i)=>{ if(ink.kind==='rect'&&squareSides(ink.r-ink.l,ink.t-ink.b)) squares.push({box:[ink.l,ink.b,ink.r,ink.t],edges:[i]}); });
  const near=(a:number,b:number):boolean=>Math.abs(a-b)<=TOL;
  const hs: [number,number,number,number][]=[],vs: [number,number,number,number][]=[];
  inks.forEach((ink,i)=>{ if(ink.kind!=='seg')return;
    if(near(ink.y0,ink.y1)&&Math.abs(ink.x1-ink.x0)>=MIN_SIDE-TOL) hs.push([i,(ink.y0+ink.y1)/2,Math.min(ink.x0,ink.x1),Math.max(ink.x0,ink.x1)]);
    else if(near(ink.x0,ink.x1)&&Math.abs(ink.y1-ink.y0)>=MIN_SIDE-TOL) vs.push([i,(ink.x0+ink.x1)/2,Math.min(ink.y0,ink.y1),Math.max(ink.y0,ink.y1)]);
  });
  if(hs.length<=4000&&vs.length<=4000) for(let x=0;x<hs.length;x++) {
    const [hi,ya,xl,xr]=hs[x]!;
    for(const [hj,yb,xl2,xr2] of hs.slice(x+1)) {
      if(!(near(xl,xl2)&&near(xr,xr2)&&squareSides(xr-xl,Math.abs(ya-yb))))continue;
      const bot=Math.min(ya,yb),top=Math.max(ya,yb);
      const left=vs.find(([,vx,y0,y1])=>near(vx,xl)&&near(y0,bot)&&near(y1,top));
      const right=vs.find(([,vx,y0,y1])=>near(vx,xr)&&near(y0,bot)&&near(y1,top));
      if(left&&right)squares.push({box:[xl,bot,xr,top],edges:[hi,hj,left[0],right[0]]});
    }
  }
  const out:CheckBox[]=[];
  squares.forEach(({box:[l,b,r,t],edges:own},k)=>{
    const same=(o:Square):boolean=>near(o.box[0],l)&&near(o.box[1],b)&&near(o.box[2],r)&&near(o.box[3],t);
    if(squares.slice(0,k).some(same))return;
    const edges=new Set(squares.filter(same).flatMap(o=>o.edges).concat(own));
    const swatch=inks.some(ink=>{if(ink.kind!=='blot')return false;const[il,ib,ir,it]=inkBbox(ink);return Math.abs(il-l)<=1.5&&Math.abs(ir-r)<=1.5&&Math.abs(ib-b)<=1.5&&Math.abs(it-t)<=1.5;});
    if(swatch)return;
    const inset=.2*(r-l);
    const checked=inks.some((ink,i)=>{if(edges.has(i))return false;const[il,ib,ir,it]=inkBbox(ink),cx=(il+ir)/2,cy=(ib+it)/2;return il>=l-TOL&&ir<=r+TOL&&ib>=b-TOL&&it<=t+TOL&&cx>l+inset&&cx<r-inset&&cy>b+inset&&cy<t-inset;});
    out.push({l:Math.fround(l),t:Math.fround(pageH-Math.fround(t)),r:Math.fround(r),b:Math.fround(pageH-Math.fround(b)),checked});
  });
  return out;
}
