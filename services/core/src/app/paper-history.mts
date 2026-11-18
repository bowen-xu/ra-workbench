// Original reading-history IPC, retaining the unique public request DTO and unavailable route.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ReadingHistoryRequestV1} from '@research-assistant/workbench-backend-sdk/reading-history';
import type {AppStore} from '../storage/index.mts';
async function execute(store:AppStore,request:ReadingHistoryRequestV1):Promise<JsonValue>{const binding=store.nativeNoteTrace();if(binding!==null)return binding.service.readingHistory(store,binding.packageKey,request);throw{code:'capability_unavailable',message:'当前工作台组合未提供旧阅读历史。'};}
export function preparePaperReadingBootstrap(store:AppStore,paperId:string,attachmentIds:readonly string[]){return execute(store,{kind:'bootstrap',paperId,attachmentIds});}
export function listPaperAiReadingSessions(store:AppStore,paperId:string){return execute(store,{kind:'list',paperId});}
export function getPaperAiReadingSession(store:AppStore,sessionId:string){return execute(store,{kind:'session',sessionId});}
export function getPaperAiReadingTurnDebugData(store:AppStore,turnId:string){return execute(store,{kind:'debug',turnId});}
export function deletePaperAiReadingSession(store:AppStore,sessionId:string){return execute(store,{kind:'archive',sessionId});}
