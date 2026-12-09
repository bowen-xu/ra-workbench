/** Original shared_projection_tests.rs + run_repository.rs task identity cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sharedOutcomeLabel, usesSharedAgentCompatibility} from '../../../../src/ai/run-repository.mts';
import {statusForOutcome} from '../../../../src/agent/repository/legacy-ai-runs.mts';
test('migrated_history_projects_shared_terminal_outcomes', () => {
  assert.equal(sharedOutcomeLabel('completed'), 'completed'); assert.equal(sharedOutcomeLabel('interrupted'), 'interrupted');
  assert.equal(statusForOutcome('completed', true, false), 'needs_review'); assert.equal(statusForOutcome('completed', false, false), null); assert.equal(statusForOutcome('interrupted', false, false), 'partial');
});
test('shared_identity_delegates_to_core_task_registry_only', () => {
  for (const kind of ['provider_diagnostic', 'unknown']) assert.equal(usesSharedAgentCompatibility(kind), false, kind);
});
