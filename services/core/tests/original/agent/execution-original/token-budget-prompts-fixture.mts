import {borrowMutable} from '../model-contracts-original/fixture.mts';
/** Original prompts.rs next_batch/fragments complete pure helpers. */
import {response, type ModelRequest} from './fixture.mts';
export function nextBatch() {const events = response(true); for (const event of events) if (event.kind === 'toolCallStarted' || event.kind === 'toolArgumentsDelta' || event.kind === 'toolCallCompleted') borrowMutable(event).callId = 'read-2'; return events;}
export function fragments(request: ModelRequest): string[] {return request.messages.flatMap(m => m.kind === 'developer' && !m.text.startsWith('<context_window>\n') ? [m.text] : []);}
