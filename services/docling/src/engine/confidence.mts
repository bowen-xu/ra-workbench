/** docling-core/confidence.rs, MIT © 2026 Artem Kustikov; fixed vendor c54f796. */
import type{JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
export type QualityGrade='poor'|'fair'|'good'|'excellent'|'unspecified';
export const QualityGrade={fromScore(score:number|null):QualityGrade{return score===null?'unspecified':score<0.5?'poor':score<0.8?'fair':score<0.9?'good':'excellent';},asStr(grade:QualityGrade):string{return grade;}};
export function nanmean(values:readonly(number|null)[]):number|null{const known=values.filter((v):v is number=>v!==null);return known.length?known.reduce((sum,value)=>sum+value,0)/known.length:null;}
const floatBits=new DataView(new ArrayBuffer(8));
function totalCompare(left:number,right:number):number{floatBits.setFloat64(0,left,false);const l=floatBits.getBigInt64(0,false);floatBits.setFloat64(0,right,false);const r=floatBits.getBigInt64(0,false);const a=l^((l>>63n)&0x7fff_ffff_ffff_ffffn),b=r^((r>>63n)&0x7fff_ffff_ffff_ffffn);return a<b?-1:a>b?1:0;}
const finite=(value:number|null):number|null=>value!==null&&!Number.isFinite(value)?null:value;
export function nanquantile(values:readonly(number|null)[],q:number):number|null{const known=values.filter((v):v is number=>v!==null).sort(totalCompare);if(!known.length)return null;const pos=q*(known.length-1);const usize=(value:number):number=>Number.isNaN(value)||value<0?0:Math.min(Number.MAX_SAFE_INTEGER,value);const lo=usize(Math.floor(pos)),hi=usize(Math.ceil(pos)),low=known[lo],high=known[hi];if(low===undefined||high===undefined)throw new RangeError('quantile index');return lo===hi?low:low*(1-(pos-lo))+high*(pos-lo);}
export class PageConfidence{
 constructor(public parseScore:number|null=null,public layoutScore:number|null=null,public tableScore:number|null=null,public ocrScore:number|null=null){}
 private scores():(number|null)[]{return[this.ocrScore,this.tableScore,this.layoutScore,this.parseScore];}meanScore():number|null{return nanmean(this.scores());}lowScore():number|null{return nanquantile(this.scores(),0.05);}
 toJson():Record<string,JsonValue>{return{parse_score:finite(this.parseScore),layout_score:finite(this.layoutScore),table_score:finite(this.tableScore),ocr_score:finite(this.ocrScore),mean_grade:QualityGrade.fromScore(this.meanScore()),low_grade:QualityGrade.fromScore(this.lowScore()),mean_score:finite(this.meanScore()),low_score:finite(this.lowScore())};}
}
export class ConfidenceReport{
 constructor(public pages=new Map<number,PageConfidence>()){}static fromPages(pages:Map<number,PageConfidence>):ConfidenceReport{return new ConfidenceReport(pages);}
 private field(get:(page:PageConfidence)=>number|null):(number|null)[]{return[...this.pages].sort(([a],[b])=>a-b).map(([,p])=>get(p));}
 layoutScore():number|null{return nanmean(this.field(p=>p.layoutScore));}parseScore():number|null{return nanquantile(this.field(p=>p.parseScore),0.1);}tableScore():number|null{return nanmean(this.field(p=>p.tableScore));}ocrScore():number|null{return nanmean(this.field(p=>p.ocrScore));}meanScore():number|null{return nanmean(this.field(p=>p.meanScore()));}lowScore():number|null{return nanmean(this.field(p=>p.lowScore()));}meanGrade():QualityGrade{return QualityGrade.fromScore(this.meanScore());}lowGrade():QualityGrade{return QualityGrade.fromScore(this.lowScore());}
 summaryJson():Record<string,JsonValue>{return{parse_score:finite(this.parseScore()),layout_score:finite(this.layoutScore()),table_score:finite(this.tableScore()),ocr_score:finite(this.ocrScore()),mean_grade:this.meanGrade(),low_grade:this.lowGrade(),mean_score:finite(this.meanScore()),low_score:finite(this.lowScore())};}
 toJson():JsonValue{return{...this.summaryJson(),pages:Object.fromEntries([...this.pages].sort(([a],[b])=>a-b).map(([n,p])=>[String(n),p.toJson()]))};}
}
