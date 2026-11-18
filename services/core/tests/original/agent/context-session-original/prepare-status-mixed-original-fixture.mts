/** Original structured.rs executor body, shared by the three original mixed suites. */
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {RejectingToolExecutor} from '../../../../src/agent/composed-tools.mts';
import {registration} from '../../../../src/agent/context-session/resource-tools.mts';
import type {AppStore} from '../../../../src/storage/app-store.mts';
export {tasks} from '../../runtime-plugins/literature-trace/service-nal-lifecycle-original-fixture.mts';
export async function executor(store: AppStore, record: SubmissionRecord) {return (await registration(store, record, new OwnedToolRegistration([], new RejectingToolExecutor()))).intoParts()[1];}
