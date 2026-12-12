// Codex core/src/stream_events_utils.rs and session/turn.rs e363b08c, Apache-2.0.
// Copyright 2025 OpenAI. Original Workbench c54f796 runner/stop_message.rs.
import type { ModelResponse } from '../model/types.mts';
import { rustTrim } from '../primitives.mts';
import { stripCitations } from './codex-stream-parser/index.mts';

function visibleMessage(text: string): string | null {
  if (text === '')
    return null;
  const [visible] = stripCitations(text);
  return rustTrim(visible) === '' ? null : visible;
}

export function stopHookLastAssistantMessage(response: ModelResponse): string | null {
  if (response.output.some(item => item.type === 'message')) {
    for (const item of [...response.output].reverse()) {
      if (item.type === 'message') {
        const visible = visibleMessage(item.text);
        if (visible !== null)
          return visible;
      }
    }
    return null;
  }
  return visibleMessage(response.text);
}
