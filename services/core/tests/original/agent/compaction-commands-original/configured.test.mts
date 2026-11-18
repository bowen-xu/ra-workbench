// Original configured_hook.rs six stage/consent matrix cases.
import test from 'node:test';import {stoppedCommand} from './configured-fixture.mts';
test('configured_precompact_command_stops_manual_entry_before_model_and_checkpoint',t=>stoppedCommand(t,'preCompact',false));
test('configured_postcompact_command_stops_manual_entry_after_checkpoint_installation',t=>stoppedCommand(t,'postCompact',false));
test('configured_session_start_runs_in_followup_and_preserves_stopped_context',t=>stoppedCommand(t,'sessionStartCompact',false));
test('consented_precompact_preserves_manual_stop_before_installation',t=>stoppedCommand(t,'preCompact',true));
test('consented_postcompact_preserves_manual_stop_after_installation',t=>stoppedCommand(t,'postCompact',true));
test('consented_session_start_preserves_followup_and_stopped_context',t=>stoppedCommand(t,'sessionStartCompact',true));
