// Original compile_feedback.rs; the real host keeps authorization and both SQL guard lifetimes.
import type {Connection} from '../storage/connection.mts';
import type {CompileRun,FormalSynctexRequest,SynctexRunContext} from './writing-compile-contracts.mts';
import type {SynctexPdfLocation} from './compile-synctex.mts';
export interface WritingCompileFeedbackSource{latest(db:Connection,manuscript:string):Promise<CompileRun|null>;latestPdf(db:Connection,manuscript:string):Promise<CompileRun|null>;validateForward(run:string,path:string,line:number,column:number):FormalSynctexRequest;forwardContext(db:Connection,run:string):Promise<SynctexRunContext>;forward(runtimeHome:string,manuscriptRoot:string,request:FormalSynctexRequest,context:SynctexRunContext):Promise<SynctexPdfLocation[]>}
