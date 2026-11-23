// Existing retained status worker observes an intent and never installs an execution task.
import type {WritingSubmissionService} from '../writing-submission.mts';
import type {Intent} from '../repository/writing-start-inspection.mts';
import {SqlImmediateDiagnostic} from '../../data-interface/sql-immediate/types.mts';
import type {WritingStartInspection} from '../../data-interface/sql-immediate/writing-start-status.mts';
export async function inspectWritingStart(self:WritingSubmissionService,intent:Intent):Promise<WritingStartInspection>{const operation=intent.requestId,database=self.store.sharedAgentConnection();try{return await self.workerRetention().spawn(()=>database.inspectWritingStart(intent));}catch{return{kind:'unconfirmed',detail:SqlImmediateDiagnostic.forOperation(operation,undefined,'writing-start-status','writing_start_inspection_worker_unavailable')};}}
