/** Exact original resume.rs execution helper, omitted in the earlier helper receipt and completed here. */
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';import {NativeFixture} from './native-fixture.mts';import {legacyExecution} from './native-legacy-fixture.mts';
export function resumeExecution(fixture:NativeFixture,record:SubmissionRecord,url:string,legacy:boolean){if(legacy)return legacyExecution(fixture,record,url);return fixture.execution(record,fixture.transport(record,url));}
