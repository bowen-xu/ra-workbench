// Original responses_turn_state.rs, c54f796; Codex e363b08c transport-local turn routing state (Apache-2.0).
import type { ResponsesTransport } from './responses-transport.mts';

export const HEADER = 'x-codex-turn-state';
import { setSensitiveHeader } from '../../runtime/sensitive-headers.mts';

export function captureTurnState(transport: ResponsesTransport, response: Response, account: string): void {
  const value = response.headers.get(HEADER);
  if (value !== null && /^[\t\x20-\x7e]*$/u.test(value) && transport.turn_state === null) {
    transport.turn_state = [account, value];
  }
}

export function applyTurnState(transport: ResponsesTransport, request: Request, account: string): void {
  const saved = transport.turn_state;
  if (saved !== null && saved[0] === account) {
    setSensitiveHeader(request.headers, HEADER, saved[1]);
  }
}
