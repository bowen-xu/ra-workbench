/** Original application/editor.rs case; helpers have the unique workspace-original-fixture owner. */
import test from 'node:test'; import {appliedEditor, macos, shutdown} from './workspace-original-fixture.mts';
test('actual_package_application_keeps_live_editor_dispatch_and_shared_file_save', {skip: macos || 'requires actual independent writing package; C04/C05 mixed editor and disk application'}, async t => {const [f, binding] = await appliedEditor(t); await shutdown(f, binding);});
