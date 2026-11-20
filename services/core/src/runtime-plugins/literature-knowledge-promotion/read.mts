import type {BindValue} from '@appthreat/sqlite3';
// Original KnowledgeRead row conversion and read order; the driver boundary preserves positional INTEGER values.
import {allArrays, firstArray} from '../../storage/positional-sql.mts';
import type {Connection} from '../../storage/connection.mts';
import {KnowledgeError} from '../../ai/knowledge-contracts.mts';
import type {Concept,Term} from '@research-assistant/workbench-backend-sdk/concepts';
import type {DefinitionClaim,TermUsage} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/models';
import {KnowledgeSql} from './resources.mts';
import {promoted} from './index.mts';
export async function rows(db:Connection,sql:KnowledgeSql,key:string,args:readonly BindValue[]=[]):Promise<unknown[][]>{let statement;try{statement=await db.prepare(sql.statement(key),{integerMode:'bigint'});return await allArrays(statement,args);}catch(cause){throw KnowledgeError.fromDatabase(cause);}finally{if(statement!==undefined)await statement.finalize();}}
export async function row(db:Connection,sql:KnowledgeSql,key:string,args:readonly BindValue[]=[]):Promise<unknown[]|undefined>{let statement;try{statement=await db.prepare(sql.statement(key),{integerMode:'bigint'});return await firstArray(statement,args);}catch(cause){throw KnowledgeError.fromDatabase(cause);}finally{if(statement!==undefined)await statement.finalize();}}
export async function execute(db:Connection,sql:KnowledgeSql,key:string,args:readonly BindValue[]=[]):Promise<bigint>{try{return BigInt((await db.run(sql.statement(key),[...args])).changes);}catch(cause){throw KnowledgeError.fromDatabase(cause);}}
export function required(value:unknown[]|undefined):unknown[]{if(value===undefined)throw new KnowledgeError('NotFound');return value;}
export function first(value:unknown[]|undefined):unknown[]{if(value===undefined)throw new KnowledgeError('Database',Object.assign(new Error('Query returned no rows'),{code:'SQLITE_QUERY_RETURNED_NO_ROWS'}));return value;}
export function text(r:readonly unknown[],index:number):string{const value=r[index];if(typeof value!=='string')throw new KnowledgeError('Database',Object.assign(new Error('Invalid column type: expected TEXT'),{code:'SQLITE_MISMATCH',column:index}));return value;}
export function integer(r:readonly unknown[],index:number):bigint{const value=r[index];if(typeof value!=='bigint')throw new KnowledgeError('Database',Object.assign(new Error('Invalid column type: expected INTEGER'),{code:'SQLITE_MISMATCH',column:index}));return value;}
export function floating(r:readonly unknown[],index:number):number{const value=r[index];if(typeof value==='bigint')return Number(value);if(typeof value!=='number')throw new KnowledgeError('Database',Object.assign(new Error('Invalid column type: expected REAL'),{code:'SQLITE_MISMATCH',column:index}));return value;}
export function optionalText(r:readonly unknown[],index:number){return r[index]===null?null:text(r,index);}
export function optionalInteger(r:readonly unknown[],index:number){return r[index]===null?null:integer(r,index);}
export function boolean(r:readonly unknown[],index:number){return integer(r,index)!==0n;}
export class KnowledgeRead{
  constructor(readonly db:Connection,readonly sql:KnowledgeSql){}
  resolveActiveConceptId(id:string):Promise<string>{return promoted(async()=>{const result=await row(this.db,this.sql,'knowledge-promotion-canonical-concept.v1.sql',[id]);return result===undefined?id:text(result,0);});}
  termFrom(id:string):Promise<Term>{return promoted(async()=>{const r=required(await row(this.db,this.sql,'nal-bootstrap-term-read.v1.sql',[id]));return{id:text(r,0),text:text(r,1),normalizedText:text(r,2),language:text(r,3),provenanceKind:text(r,4),revision:integer(r,5),createdAt:text(r,6),updatedAt:text(r,7)};});}
  conceptFrom(id:string):Promise<Concept>{return promoted(async()=>{
    const r=required(await row(this.db,this.sql,'nal-bootstrap-concept-main.v1.sql',[id]));
    // This read decodes the original twelve main columns before collecting mappings, unlike the separate Concepts owner.
    const values=[text(r,0),text(r,1),text(r,2),text(r,3),text(r,4),text(r,5),text(r,6),integer(r,7),integer(r,8),integer(r,9),text(r,10),text(r,11)] as const;
    const mappings=(await rows(this.db,this.sql,'nal-bootstrap-concept-terms.v1.sql',[id])).map(r=>[text(r,0),text(r,1)] as const),preferred=mappings.find(([,kind])=>kind==='preferred')?.[0];if(preferred===undefined)throw new KnowledgeError('InvalidInput','概念缺少首选语词');
    const terms:Term[]=[];for(const[term]of mappings)terms.push(await this.termFrom(term));const preferredTerm=await this.termFrom(preferred);
    return{id,preferredTerm,terms,label:values[0],explanation:values[1],disambiguation:values[2],domain:values[3],tradition:values[4],period:values[5],provenanceKind:values[6],revision:values[7],definitionCount:values[8],sourceCount:values[9],createdAt:values[10],updatedAt:values[11]};
  });}
  termUsageFrom(id:string):Promise<TermUsage>{return promoted(async()=>{const r=required(await row(this.db,this.sql,'knowledge-promotion-term-usage-read.v1.sql',[id]));const values=[text(r,0),text(r,1),optionalText(r,2),text(r,3),text(r,4),text(r,5),text(r,6),text(r,7),integer(r,8),optionalText(r,9),text(r,10),text(r,11),text(r,12),integer(r,13),text(r,14),text(r,15)] as const;return{id:values[0],term:await this.termFrom(values[1]),conceptId:values[2],anchorId:values[3],paperId:values[4],paperTitle:values[5],attachmentId:values[6],contentSha256:values[7],pageIndex:values[8],pageLabel:values[9],quoteExact:values[10],usageText:values[11],provenanceKind:values[12],revision:values[13],createdAt:values[14],updatedAt:values[15]};});}
  definitionClaimFrom(id:string):Promise<DefinitionClaim>{return promoted(async()=>{const r=required(await row(this.db,this.sql,'knowledge-promotion-definition-read.v1.sql',[id]));return{id:text(r,0),conceptId:text(r,1),statement:text(r,2),scopeNote:text(r,3),provenanceKind:text(r,4),epistemicRole:text(r,5),revision:integer(r,6),evidenceCount:integer(r,7),createdAt:text(r,8),updatedAt:text(r,9)};});}
}
