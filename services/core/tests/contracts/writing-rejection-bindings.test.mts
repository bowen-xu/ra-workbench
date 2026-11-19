import assert from 'node:assert/strict';
import {test} from 'node:test';
import {RejectionSerde as ProjectRejectionSerde, InputSerde, DecisionSerde, type Rejection as ProjectRejection, type Input, type Decision} from '@research-assistant/workbench-backend-sdk/writing-project';
import {RejectionSerde as CompileRejectionSerde, type Rejection as CompileRejection} from '@research-assistant/workbench-backend-sdk/writing-compile';
import {BibliographyErrorSerde, bibliographyErrorMessage, type BibliographyError} from '@research-assistant/workbench-backend-sdk/writing-bibliography';
import {RejectionSerde as MutationRejectionSerde, type Rejection as MutationRejection} from '@research-assistant/workbench-backend-sdk/writing-bibliography/mutation';
import {RejectionSerde as RekeyRejectionSerde, type Rejection as RekeyRejection} from '@research-assistant/workbench-backend-sdk/writing-bibliography/rekey';
import {WritingError, type WritingErrorKind} from '../../src/agent/writing-error.mts';
import {Reader} from '../../src/runtime-plugins/writing-projects/files/bibliography/decisions.mts';
import {bibliographyError} from '../../src/runtime-plugins/writing-projects/files/bibliography-entries.mts';
import {rejection} from '../../src/runtime-plugins/writing-projects/files/bibliography-rekey.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import type {DecidedProject} from '../../src/runtime-plugins/native/index.mts';

type Expected = readonly [WritingErrorKind, string, string];
const projectCases: readonly (readonly [ProjectRejection, ...Expected])[] = [
  ['projectNotFound', 'ProjectNotFound', 'not_found', '研究项目不存在'], ['manuscriptNotFound', 'ManuscriptNotFound', 'not_found', '稿件不存在'],
  ['fileNotFound', 'FileNotFound', 'not_found', '稿件文件不存在'], ['manuscriptMustBeArchived', 'ManuscriptMustBeArchived', 'invalid_input', '请先归档稿件，再永久删除'],
  ['invalidManuscript', 'InvalidManuscript', 'invalid_input', '稿件信息无效'], ['invalidManuscriptId', 'InvalidManuscriptId', 'invalid_input', '稿件标识无效'],
  ['invalidPath', 'InvalidPath', 'invalid_input', '稿件路径无效'], ['invalidCheckpoint', 'InvalidCheckpoint', 'invalid_input', '写作文件检查点格式无效'],
  ['checkpointConflict', 'CheckpointConflict', 'checkpoint_conflict', '写作文件检查点已变化，请重新核对当前版本'],
  ['fileTooLarge', 'FileTooLarge', 'file_too_large', '文本文件超过 8 MiB 限制'],
  ['compileAlreadyRunning', 'CompileAlreadyRunning', 'compile_already_running', '该稿件已有编译任务正在运行'],
  [{managedBibliography: '子目录/Ω.bib'}, 'ManagedBibliography', 'managed_bibliography', 'BibTeX 文件由参考文献管理器维护，不能直接编辑：子目录/Ω.bib'],
];
const bibliographyCases: readonly (readonly [BibliographyError, ...Expected])[] = [
  [{kind: 'invalidPath'}, 'InvalidPath', 'invalid_input', '稿件路径无效'],
  [{kind: 'invalidBibtexEntry'}, 'InvalidBibtexEntry', 'invalid_bibtex_entry', 'Citation.js 必须提供单个有效 BibTeX entry'],
  [{kind: 'bibliographyImport', cause: '原始 Ω 导入原因'}, 'BibliographyImport', 'bibliography_import', 'BibTeX 导入未完成：原始 Ω 导入原因'],
];
function check(error: WritingError, expected: Expected) {assert.deepEqual([error.kind, error.code(), error.message], expected);}
const key = 'synthetic-package', instanceId = 'instance', requestId = 'request';
const adoptionInput: Input = {kind: 'bibliographyAdoption', input: {kind: 'publication', always: false, proofCurrent: null}};
const publicationInput: Input = {kind: 'bibliographyPublication', input: {kind: 'verify', expected: 'hash', actualSha256: null}};
function frame(input: Input, decision: Decision): DecidedProject {return {output: {input: InputSerde.decode(InputSerde.encode(input)), decision: DecisionSerde.decode(DecisionSerde.encode(decision))}, instanceId, requestId};}
function flowError(reader: Reader, input: Input, expected: Expected) {
  assert.throws(() => reader.call(input), value => {
    if (!(value instanceof Flow) || value.kind !== 'fail' || !(value.failure.error instanceof WritingError)) return false;
    check(value.failure.error, expected); const cause = value.failure.cause; assert.equal(cause.kind, 'nativeRejection');
    if (cause.kind !== 'nativeRejection') return false;
    assert.deepEqual(cause.origin, {packageKey: key, instanceId, nativeRequestId: requestId}); return true;
  });
}

test('all original project rejections retain their exact category, code, message and managed path', () => {
  for (const [reason, ...expected] of projectCases) check(WritingError.fromProject(ProjectRejectionSerde.decode(ProjectRejectionSerde.encode(reason))), expected);
});

test('bibliography errors keep each finite kind and original import cause through both Core producers', () => {
  for (const [reason, ...expected] of bibliographyCases) {
    const decoded = BibliographyErrorSerde.decode(BibliographyErrorSerde.encode(reason));
    check(WritingError.fromBibliographyError(decoded), expected); check(bibliographyError(decoded), expected);
  }
});

test('mutation rejection cause fields preserve nested errors, paths and domain failures', () => {
  const cases: (readonly [MutationRejection, ...Expected])[] = [
    [{kind: 'invalidManuscript'}, 'InvalidManuscript', 'invalid_input', '稿件信息无效'],
    [{kind: 'managedBibliography', cause: '参考文献.bib'}, 'ManagedBibliography', 'managed_bibliography', 'BibTeX 文件由参考文献管理器维护，不能直接编辑：参考文献.bib'],
    [{kind: 'fileConflict'}, 'FileConflict', 'file_conflict', '文件已在其他位置被修改，请重新载入后再保存'],
    [{kind: 'citationSourceNotFound'}, 'CitationSourceNotFound', 'citation_source_not_found', '引用来源不存在或已移入回收站'],
    [{kind: 'literatureUnavailable'}, 'LiteratureUnavailable', 'literature_citations_unavailable', 'literature_citations_unavailable：当前未装配文献管理插件；原引用与稿内书目已保留'],
    ...bibliographyCases.map(([cause, ...expected]): readonly [MutationRejection, ...Expected] => [{kind: 'bibliography', cause}, ...expected]),
  ];
  for (const [reason, ...expected] of cases) check(WritingError.fromBibliography(MutationRejectionSerde.decode(MutationRejectionSerde.encode(reason))), expected);
});

test('rekey forwards every nested project and bibliography rejection to the original error owner', () => {
  const cases: (readonly [RekeyRejection, ...Expected])[] = [
    ...projectCases.map(([cause, ...expected]): readonly [RekeyRejection, ...Expected] => [{kind: 'project', cause}, ...expected]),
    ...bibliographyCases.map(([cause, ...expected]): readonly [RekeyRejection, ...Expected] => [{kind: 'bibliography', cause}, ...expected]),
    [{kind: 'citationSourceNotFound'}, 'CitationSourceNotFound', 'citation_source_not_found', '引用来源不存在或已移入回收站'],
  ];
  for (const [reason, ...expected] of cases) {const decoded = RekeyRejectionSerde.decode(RekeyRejectionSerde.encode(reason)); check(WritingError.fromRekey(decoded), expected); check(rejection(decoded), expected);}
});

test('all four compile rejection conversions keep the original finite mapping', () => {
  const cases: readonly (readonly [CompileRejection, ...Expected])[] = [
    ['invalidPath', 'InvalidPath', 'invalid_input', '稿件路径无效'], ['synctexNoResult', 'SynctexNoResult', 'synctex_no_result', 'SyncTeX 没有找到对应位置'],
    ['invalidEngine', 'InvalidEngine', 'invalid_engine', 'LaTeX engine 只允许 pdflatex、xelatex 或 lualatex'],
    ['toolchainUnavailable', 'ToolchainUnavailable', 'toolchain_unavailable', '本机没有可用的 latexmk 与 LaTeX engine'],
  ];
  for (const [reason, ...expected] of cases) check(WritingError.fromCompile(CompileRejectionSerde.decode(CompileRejectionSerde.encode(reason))), expected);
});

test('Reader retains origin when the outer project protocol rejects a managed bibliography path', () => {
  const reader = new Reader(); reader.resolve(frame(adoptionInput, {kind: 'rejected', reason: {managedBibliography: '子目录/Ω.bib'}}), key); reader.begin();
  flowError(reader, adoptionInput, ['ManagedBibliography', 'managed_bibliography', 'BibTeX 文件由参考文献管理器维护，不能直接编辑：子目录/Ω.bib']);
});

test('Reader handles each nested bibliography rejection using actual SDK input and decision codecs', () => {
  for (const [reason, ...expected] of bibliographyCases) {
    const cases: readonly (readonly [Input, Decision])[] = [
      [{kind: 'bibliographyMutation', input: {phase: 'validateDraft', draft: {}}}, {kind: 'bibliographyMutation', decision: {kind: 'rejected', reason: {kind: 'bibliography', cause: reason}}}],
      [{kind: 'bibliographyRekey', input: {phase: 'source', source: '', mapping: {}}}, {kind: 'bibliographyRekey', decision: {kind: 'rejected', reason: {kind: 'bibliography', cause: reason}}}],
      [{kind: 'bibliographyEntries', input: {kind: 'prepareImported', manuscriptId: 'manuscript', rows: [], support: ''}}, {kind: 'bibliographyEntries', decision: {kind: 'rejected', reason}}],
      [adoptionInput, {kind: 'bibliographyAdoption', decision: {kind: 'rejected', reason}}],
      [publicationInput, {kind: 'bibliographyPublication', decision: {kind: 'rejected', reason}}],
    ];
    for (const [input, decision] of cases) {const reader = new Reader(); reader.resolve(frame(input, decision), key); reader.begin(); flowError(reader, input, expected);}
  }
});

test('static adoption and publication replies preserve original SDK Display text and Native identities', () => {
  for (const [reason, , code, message] of bibliographyCases) {
    assert.equal(bibliographyErrorMessage(reason), message);
    for (const kind of ['bibliographyAdoption', 'bibliographyPublication'] as const) {
      const decided = frame(kind === 'bibliographyAdoption' ? adoptionInput : publicationInput, {kind, decision: {kind: 'rejected', reason}});
      const invoke = () => kind === 'bibliographyAdoption' ? Reader.adoptionReply(decided, key) : Reader.publicationReply(decided, key);
      assert.throws(invoke, cause => cause instanceof NativeHostError && cause.code === code && cause.message === message
        && cause.packageKey === key && cause.instanceId === instanceId && cause.requestId === requestId);
    }
  }
});

test('Reader reuses the exact request prefix and truncates it when a request changes', () => {
  const reader = new Reader(), decision: Decision = {kind: 'bibliographyAdoption', decision: {kind: 'publicationChosen', result: 'verify'}};
  reader.begin(); assert.throws(() => reader.call(adoptionInput), cause => cause instanceof Flow && cause.kind === 'need');
  reader.resolve(frame(adoptionInput, decision), key); reader.begin(); assert.deepEqual(reader.call(adoptionInput), decision);
  reader.begin(); assert.deepEqual(reader.call(adoptionInput), decision); assert.equal(reader.cache.length, 1);
  reader.begin(); const changed: Input = {kind: 'bibliographyAdoption', input: {kind: 'publication', always: true, proofCurrent: null}};
  assert.throws(() => reader.call(changed), cause => cause instanceof Flow && cause.kind === 'need'); assert.equal(reader.cache.length, 0);
});

test('Reader attaches only the original matching package origin and reports reply mismatches', () => {
  const reader = new Reader(); reader.resolve(frame(adoptionInput, {kind: 'bibliographyAdoption', decision: {kind: 'publicationChosen', result: 'verify'}}), key); reader.begin(); reader.call(adoptionInput);
  const matching = NativeHostError.new('code', 'safe').package(key), other = NativeHostError.new('code', 'safe').package('other');
  matching.operationId = 'operation'; reader.attach(matching); reader.attach(other);
  assert.equal(matching.instanceId, instanceId); assert.equal(matching.requestId, requestId); assert.equal(matching.operationId, 'operation'); assert.equal(other.requestId, null);
  const mismatch = frame(adoptionInput, {kind: 'rejected', reason: 'invalidPath'});
  assert.throws(() => Reader.adoptionReply(mismatch, key), cause => cause instanceof NativeHostError && cause.code === 'plugin_host_response_mismatch'
    && cause.packageKey === key && cause.instanceId === instanceId && cause.requestId === requestId);
});
