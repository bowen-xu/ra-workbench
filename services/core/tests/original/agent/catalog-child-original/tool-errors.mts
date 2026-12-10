// Original note_child_tool.rs:222, cfg(test) in mod.rs.
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RunError,type ToolOutput} from '@research-assistant/agent-core/runner';
import type {Error as NoteError} from '../../../../src/agent/note-child-commands.mts';
export function errorOutput(error:NoteError):ToolOutput {
  try{return {content:Buffer.from(encodeJsonValue(error.toJSON())).toString('utf8'),is_error:true};}
  catch{throw new RunError('ToolUnavailable');}
}
