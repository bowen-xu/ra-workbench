/** Original apply_editor.rs two exact source test entries. */
import {test} from 'node:test'; import {exerciseEditorDispatch} from './publication-editor-original-fixture.mts';
test('editor_dispatch_validates_bytes_and_receipt_without_saving_disk', {skip: process.platform === 'win32'}, async t => {await exerciseEditorDispatch(t, 'Attached');});
test('editor_dispatch_and_undo_keep_receipt_protection_after_chat_detaches', {skip: process.platform === 'win32'}, async t => {await exerciseEditorDispatch(t, 'Detached');});
