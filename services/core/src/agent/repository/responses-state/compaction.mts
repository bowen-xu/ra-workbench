// Original responses_state/compaction.rs, c54f796: bind installed account/model state within replay transaction.
import { ModelError } from '@research-assistant/agent-core/model';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import type { ResponsesContinuation } from '../../model/responses-continuation.mts';
import { retainedV2Inputs } from '../../model/responses-transport.mts';
import type { NativeCompactionPolicy } from '../../execution-profile.mts';
import type { ResponsesStateScope } from '../responses-state.mts';
import { readActive } from '../context-windows.mts';
import { FrozenContextPolicySerde, validate } from '../context-policy.mts';

export async function bindInstalled(state: ResponsesContinuation, db: Connection, scope: ResponsesStateScope, account: string, policy: NativeCompactionPolicy | null): Promise<void> {
  let checkpoint;
  try {
    checkpoint = await readActive(db, scope.conversation_id);
  } catch {
    throw new ModelError('InvalidStream');
  }
  if (checkpoint === null)
    return;
  if (checkpoint.output.kind !== 'text_summary' && !ownedValueEqual(checkpoint.binding.model, scope.model)) {
    if (policy === null || !policy.acceptsRemoteBinding(policy.binding(structuredClone(scope.model)), checkpoint.binding)) {
      throw new ModelError('UnsupportedCapability');
    }
    let row;
    try {
      row = await db.get('select policy_json from agent_context_policies where turn_id=?1', [checkpoint.turn_id]);
    } catch {
      throw new ModelError('Unavailable');
    }
    if (row === undefined)
      throw new ModelError('UnsupportedCapability');
    let producer;
    try {
      producer = FrozenContextPolicySerde.decode(Buffer.from(String(row.policy_json)));
    } catch {
      throw new ModelError('InvalidStream');
    }
    validate(producer);
    if (producer.authentication !== 'codex_backend' || !ownedValueEqual(producer.binding, checkpoint.binding)) {
      throw new ModelError('UnsupportedCapability');
    }
  }
  switch (checkpoint.output.kind) {
    case 'reset_window':
    case 'text_summary': return;
    case 'remote_opaque':
      if (checkpoint.credential_scope_id !== account) {
        throw new ModelError('Authentication');
      }
      return state.bindCompactionSync(account, scope.model, checkpoint.output.value, retainedV2Inputs(checkpoint));
    case 'remote_window':
      if (checkpoint.credential_scope_id !== account) {
        throw new ModelError('Authentication');
      }
      return state.bindWindowWithCanonicalSync(account, scope.model, checkpoint.output.value, checkpoint.schema_version === 4 ? BigInt(checkpoint.canonical_context?.messages.length ?? 0) : 0n);
  }
}
