// Original reading_child_tool.rs:282 and note_child_tool.rs:222, both cfg(test) in mod.rs.
// Only their serialize-only error-output helper is needed by these legacy wire cases.
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RunError,type ToolOutput} from '@research-assistant/agent-core/runner';
import type {Error as ReadingError} from '../../../../src/agent/reading-child-commands.mts';
import type {Error as NoteError} from '../../../../src/agent/note-child-commands.mts';
export function errorOutput(error:ReadingError|NoteError):ToolOutput {
  try{return {content:Buffer.from(encodeJsonValue(error.toJSON())).toString('utf8'),is_error:true};}
  catch{throw new RunError('ToolUnavailable');}
}
