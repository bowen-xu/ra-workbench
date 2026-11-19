// Original core/runtime_plugins/writing_projects/context/current_file.rs, Workbench c54f796.
import type {Connection} from '../../../storage/connection.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import type {ContextReadMode} from '../../../data-interface/index.mts';
import {WorkerRetention} from '../../../agent/repository/index.mts';
import type {WritingContextReader} from '../../../agent/writing-context.mts';
import type {Binding} from '../context.mts';
export async function readContext<T>(binding:Binding,store:AppStore,operation:string,mode:ContextReadMode,read:(sql:Connection,reader:WritingContextReader)=>Promise<T>):Promise<T>{await using retention=new WorkerRetention();return await binding.run(store.sharedAgentConnection(),operation,retention,false,(db,reader)=>db.readWritingContext(operation,mode,reader,(sql,reader)=>read(sql,reader)));}
