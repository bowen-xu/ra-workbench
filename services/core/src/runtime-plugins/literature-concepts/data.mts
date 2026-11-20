// Original concept codec/read order. Main columns remain undecoded until term mappings, all terms and a second preferred read complete.
import type {Concept,Term} from '@research-assistant/workbench-backend-sdk/concepts';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import type {ColumnCodec} from '../../data-interface/plugin-resources.mts';
import {ConceptFailure as F} from './failure.mts';
import type {ConceptResources} from './resources.mts';
export function text(value:string):DataValue{return{kind:'text',value};}
export function optional(value:string|null):DataValue{return value===null?{kind:'null',value:null}:text(value);}
export class Row{
 index=0;constructor(readonly values:readonly DataValue[]){}
 static new(values:readonly DataValue[]){return new Row(values);}
 text(){const value=this.values[this.index++];if(value?.kind!=='text')throw new F('codec',{kind:'codec'});return value.value;}
 integer(){const value=this.values[this.index++];if(value?.kind!=='integer')throw new F('codec',{kind:'codec'});return value.value;}
}
export async function first(db:Connection,r:ConceptResources,key:string,args:DataValue[],codecs:readonly ColumnCodec[]){let rows;try{rows=await r.read(db,key,args,'firstOptional',codecs);}catch(cause){throw F.data(key,cause);}if(rows.rows.length===0)throw new F(key,{kind:'missing'});return new Row(rows.rows[0]!);}
export async function term(db:Connection,r:ConceptResources,id:string):Promise<Term>{const row=await first(db,r,'term-read',[text(id)],['String','String','String','String','String','I64','String','String']);return{id:row.text(),text:row.text(),normalizedText:row.text(),language:row.text(),provenanceKind:row.text(),revision:row.integer(),createdAt:row.text(),updatedAt:row.text()};}
export async function concept(db:Connection,r:ConceptResources,id:string):Promise<Concept>{const main=await first(db,r,'concept-main',[text(id)],['String','String','String','String','String','String','String','I64','I64','I64','String','String']);let rows;try{rows=await r.read(db,'concept-terms',[text(id)],'all',['String','String']);}catch(cause){throw F.data('concept-terms',cause);}const mappings=rows.rows.map(value=>{const row=new Row(value);return[row.text(),row.text()] as const;});let json;try{json=Buffer.from(encodeJsonValue(mappings)).toString();}catch{throw new F('preferred-term',{kind:'codec'});}try{rows=await r.read(db,'preferred-term-id',[text(json)],'firstOptional',['String']);}catch(cause){throw F.data('preferred-term',cause);}const preferred=rows.rows.length===0?null:new Row(rows.rows[0]!).text();if(preferred===null)throw new F('preferred-term',{kind:'domain',diagnostic:'missingPreferredTerm'});const terms:Term[]=[];for(const[id]of mappings)terms.push(await term(db,r,id));const preferredTerm=await term(db,r,preferred);return{id,preferredTerm,terms,label:main.text(),explanation:main.text(),disambiguation:main.text(),domain:main.text(),tradition:main.text(),period:main.text(),provenanceKind:main.text(),revision:main.integer(),definitionCount:main.integer(),sourceCount:main.integer(),createdAt:main.text(),updatedAt:main.text()};}
