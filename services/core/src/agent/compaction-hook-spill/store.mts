// Original compaction_hook_spill.rs, c54f796; adapted from OpenAI Codex e363b08c output_spill.rs, Apache-2.0, Copyright 2025 OpenAI.
// Original trait at lines 91-110. Shared constructor; no eager adapter imports.
import type{compaction_hooks as hooks}from'@research-assistant/agent-core/context';
export abstract class HookSpillStore{abstract save(request:hooks.CompactionHookRequest,text:string):Promise<string>;async recordPreview(_request:hooks.CompactionHookRequest,_locator:string,_preview:string):Promise<void>{}}
