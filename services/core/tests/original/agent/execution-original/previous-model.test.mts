/** All ten original accounting/previous_model.rs cases; scenario bodies retain original branches. */
import {test} from 'node:test'; import {transition, producerToolView, doubleCompaction} from './previous-model-fixture.mts';
test('old_model_summary_is_validated_for_the_current_model_and_records_its_producer', async () => transition(false, false));
test('old_model_failure_stops_current_sampling_without_installing_a_candidate', async () => transition(true, false));
test('nested_fork_sends_inherited_history_to_the_old_producer_before_current_sampling', async () => transition(false, true));
test('previous_model_compaction_uses_its_frozen_tool_view', async () => producerToolView(false));
test('previous_turn_of_same_model_uses_its_frozen_tool_view', async () => producerToolView(true));
test('previous_model_compaction_is_followed_by_current_budget_check', async () => doubleCompaction(700n, false, false));
test('previous_model_compaction_below_current_threshold_does_not_repeat', async () => doubleCompaction(500n, false, false));
test('failed_second_compaction_preserves_first_checkpoint_and_stops_sampling', async () => doubleCompaction(700n, true, false));
test('old_candidate_over_current_hard_limit_is_compacted_before_sampling', async () => doubleCompaction(1000n, false, true));
test('over_limit_intermediate_survives_failed_second_compaction', async () => doubleCompaction(1000n, true, true));
