// The two original algorithm consumers share their existing stage/storage owners.
import type {Connection} from '../../storage/connection.mts';
import type {ConceptEvolutionEvent,PaperFoundationSimilarity,SharedFoundationsDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/algorithms';
import type {KnowledgePolicy} from './index.mts';
import type {KnowledgeSql} from './resources.mts';
import type {PreparedRun} from './algorithm-runs.mts';
import * as evolution from './evolution.mts';
import * as foundations from './foundations.mts';
export class AlgorithmRequest{
  private constructor(readonly kind:'Evolution'|'Foundations',readonly value:string|SharedFoundationsDraft){}
  static evolution(id:string){return new AlgorithmRequest('Evolution',id);}
  static foundations(draft:SharedFoundationsDraft){return new AlgorithmRequest('Foundations',draft);}
  sourceMessage(){return this.kind==='Evolution'?'概念演化来源已变化，请重新分析。':'共同基础分析来源已变化，请重新分析。';}
  needsFoundationResources(){return this.kind==='Foundations';}
  prepareStart<P>(db:Connection,sql:KnowledgeSql,policy:KnowledgePolicy<P>){return this.kind==='Evolution'?evolution.prepareStart(db,sql,policy,this.value as string):foundations.prepareStart(db,sql,policy,this.value as SharedFoundationsDraft);}
  insertStart(db:Connection,sql:KnowledgeSql,prepared:PreparedRun){return this.kind==='Evolution'?evolution.insertStart(db,sql,prepared):foundations.insertStart(db,sql,prepared);}
  async prepareRows<P>(db:Connection,sql:KnowledgeSql,policy:KnowledgePolicy<P>){return this.kind==='Evolution'?new AlgorithmRows('Evolution',await evolution.prepareEvents(db,sql,policy,this.value as string)):new AlgorithmRows('Foundations',await foundations.prepareResults(db,sql,policy,this.value as SharedFoundationsDraft));}
}
export class AlgorithmRows{
  constructor(readonly kind:'Evolution'|'Foundations',readonly rows:readonly ConceptEvolutionEvent[]|readonly PaperFoundationSimilarity[]){}
  write(db:Connection,sql:KnowledgeSql,id:string){return this.kind==='Evolution'?evolution.writeEvents(db,sql,id,this.rows as readonly ConceptEvolutionEvent[]):foundations.writeResults(db,sql,id,this.rows as readonly PaperFoundationSimilarity[]);}
}
