// Original core/runtime_plugins/writing_projects/compile/feedback.rs, Workbench c54f796.
import type {Connection} from '../../../storage/connection.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import type {CompileRun} from '@research-assistant/workbench-backend-sdk/writing-compile';
import type {Binding} from '../context.mts';
import {Domain} from './domain.mts';
import type {Sql} from './resources.mts';
import * as repository from './repository.mts';
import * as synctex from './synctex.mts';
export class Feedback {
  private constructor(private readonly domain:Domain,private readonly sql:Sql){}
  static async new(binding:Binding):Promise<Feedback>{const domain=new Domain(binding);return new Feedback(domain,await domain.resources());}
  latest(db:Connection,id:string){return repository.latestRun(this.sql,db,id);}
  latestPdf(db:Connection,id:string){return repository.latestPdfRun(this.sql,db,id);}
  enter(){return this.domain.operation();}
  project(run:CompileRun){return this.domain.run(run);}
  forward(store:AppStore,runId:string,path:string,line:number,column:number){return synctex.forward(store,this.domain,this.sql,runId,path,line,column);}
}
