import {createHash, randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NoteDocumentSerde} from '@research-assistant/workbench-backend-sdk/note-document';
import {configuredSpaceIn} from '../../ai/embedding-settings.mts';
import {coreReferenceKeepers} from '../../agent/repository/record-references.mts';
import {projectionRuntimeFor} from '../../notes/catalog/text-projection.mts';
import {analyzeWithExternalAssets} from '../../notes/document-analysis.mts';
import {loadDocumentFrom, loadDocumentValue, plainText as noteBlockPlainText, writeBlocks} from '../../notes/document-repository.mts';
import {NotesCommandError, NotesError} from '../../notes/error.mts';
import {NoteDocumentSnapshotSerde, NotePageSerde, type NoteDocumentBlock} from '../../notes/model.mts';
import {createPageWithLinkIn} from '../../notes/page-creation.mts';
import {pageFrom, setPageStatusIn, updatePageIn} from '../../notes/page-repository.mts';
import {readText, requiredRow, type SqlRow} from '../../notes/sql-values.mts';
import {
  ParticipantError,
  optionalPayloadString,
  requirePayloadObject,
  requirePayloadString,
  type PluginParticipantRegistry,
} from './index.mts';

/** First Core record participants: shared tags, opaque project memberships,
 * and Core-owned note pages/blocks executed in the caller's active transaction. */
export function registerCoreRecordsParticipants(registry: PluginParticipantRegistry): void {
  registry.register('core.tags', {
    ensure: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '标签请求无效。');
        const names = record.names;
        if (!Array.isArray(names) || names.some(item => typeof item !== 'string')) {
          throw new ParticipantError('invalid_input', '标签名称列表无效。');
        }
        const unique: string[] = [];
        const seen = new Set<string>();
        for (const raw of names as string[]) {
          const trimmed = raw.trim();
          if (trimmed.length === 0 || [...trimmed].length > 120 || seen.has(trimmed)) continue;
          seen.add(trimmed);
          unique.push(trimmed);
        }
        const tags: {readonly id: string; readonly name: string}[] = [];
        for (const name of unique) {
          let row = await context.db.get<{id: string; name: string}>('select id, name from tags where name = ?1', name);
          if (row === undefined) {
            const id = randomUUID();
            await context.db.run('insert or ignore into tags (id, name) values (?1, ?2)', [id, name]);
            row = await context.db.get<{id: string; name: string}>('select id, name from tags where name = ?1', name);
          }
          if (row === undefined) throw new ParticipantError('storage_error', '创建标签失败。');
          tags.push({id: String(row.id), name: String(row.name)});
        }
        return {tags};
      },
    },
  });

  const DEFAULT_PROJECT_MEMBER_KIND = 'source';
  const PROJECT_MEMBER_KIND_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
  const parseProjectMemberKind = (record: Record<string, JsonValue>): string => {
    const raw = optionalPayloadString(record, 'itemKind', '项目成员类型无效。');
    if (raw === null) return DEFAULT_PROJECT_MEMBER_KIND;
    const trimmed = raw.trim();
    if (!PROJECT_MEMBER_KIND_PATTERN.test(trimmed)) {
      throw new ParticipantError('invalid_input', '项目成员类型无效。');
    }
    return trimmed;
  };

  registry.register('core.project-members', {
    attach: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目成员添加请求无效。');
        const projectId = requirePayloadString(record, 'projectId', '研究项目标识无效。').trim();
        const itemId = requirePayloadString(record, 'itemId', '成员标识无效。').trim();
        const itemKind = parseProjectMemberKind(record);
        if (projectId.length === 0 || itemId.length === 0) throw new ParticipantError('invalid_input', '项目或成员标识不能为空。');
        const exists = await context.db.get<{id: string}>('select id from research_projects where id = ?1', projectId);
        if (exists === undefined) throw new ParticipantError('not_found', '研究项目不存在');
        const res = await context.db.run(
          "insert or ignore into project_items (project_id, item_kind, item_id, added_at) values (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [projectId, itemKind, itemId],
        );
        return {attached: Number(res.changes) > 0, itemKind};
      },
    },
    detach: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目成员移除请求无效。');
        const projectId = requirePayloadString(record, 'projectId', '研究项目标识无效。').trim();
        const itemId = requirePayloadString(record, 'itemId', '成员标识无效。').trim();
        const itemKind = parseProjectMemberKind(record);
        const res = await context.db.run(
          'delete from project_items where project_id = ?1 and item_kind = ?2 and item_id = ?3',
          [projectId, itemKind, itemId],
        );
        return {detached: Number(res.changes) > 0, itemKind};
      },
    },
    detachItem: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目成员清理请求无效。');
        const itemId = requirePayloadString(record, 'itemId', '成员标识无效。').trim();
        const itemKind = parseProjectMemberKind(record);
        const res = await context.db.run(
          'delete from project_items where item_kind = ?1 and item_id = ?2',
          [itemKind, itemId],
        );
        return {deleted: Number(res.changes), itemKind};
      },
    },
    list: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目成员列表请求无效。');
        const projectId = requirePayloadString(record, 'projectId', '研究项目标识无效。').trim();
        if (projectId.length === 0) throw new ParticipantError('invalid_input', '研究项目标识不能为空。');
        const rawKind = optionalPayloadString(record, 'itemKind', '项目成员类型无效。');
        let rows: readonly Record<string, unknown>[];
        if (rawKind !== null) {
          const itemKind = rawKind.trim();
          if (!PROJECT_MEMBER_KIND_PATTERN.test(itemKind)) {
            throw new ParticipantError('invalid_input', '项目成员类型无效。');
          }
          rows = await context.db.all<Record<string, unknown>>(
            'select project_id, item_kind, item_id, added_at from project_items where project_id = ?1 and item_kind = ?2 order by added_at, item_id',
            [projectId, itemKind],
          );
        } else {
          rows = await context.db.all<Record<string, unknown>>(
            'select project_id, item_kind, item_id, added_at from project_items where project_id = ?1 order by added_at, item_kind, item_id',
            [projectId],
          );
        }
        return {
          members: rows.map(row => ({
            projectId: String(row.project_id),
            itemKind: String(row.item_kind),
            itemId: String(row.item_id),
            addedAt: String(row.added_at),
          })),
        };
      },
    },
  });

  registry.register('core.notes', {
    getPage: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '笔记读取请求无效。');
        const id = requirePayloadString(record, 'id', '笔记标识无效。').trim();
        const page = await context.db.get<Record<string, unknown>>(
          'select id, title, parent_page_id, status, revision, created_at, updated_at, trashed_at from note_pages where id = ?1',
          id,
        );
        if (page === undefined) return null;
        const blocks = await context.db.all<Record<string, unknown>>(
          "select id, block_type, props_json, content_json, plain_text, position from note_blocks where page_id = ?1 and status = 'active' order by position, id",
          id,
        );
        return {
          id: String(page.id),
          title: String(page.title),
          parentPageId: page.parent_page_id === null ? null : String(page.parent_page_id),
          status: String(page.status),
          revision: Number(page.revision),
          createdAt: String(page.created_at),
          updatedAt: String(page.updated_at),
          trashedAt: page.trashed_at === null ? null : String(page.trashed_at),
          blocks: blocks.map(block => ({
            id: String(block.id),
            blockType: String(block.block_type),
            propsJson: String(block.props_json),
            contentJson: String(block.content_json),
            plainText: String(block.plain_text),
            position: Number(block.position),
          })),
        };
      },
    },
    createPage: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '新建笔记请求无效。');
        const requestedId = optionalPayloadString(record, 'id', '笔记标识无效。');
        const title = requirePayloadString(record, 'title', '笔记标题无效。').trim();
        if (title.length === 0 || [...title].length > 240) throw new ParticipantError('invalid_input', '笔记标题无效。');
        const parentPageId = optionalPayloadString(record, 'parentPageId', '上级笔记标识无效。');
        if (parentPageId !== null) {
          const parent = await context.db.get<{id: string}>('select id from note_pages where id = ?1', parentPageId);
          if (parent === undefined) throw new ParticipantError('not_found', '上级笔记不存在。');
        }
        const id = requestedId !== null && requestedId.trim().length > 0 ? requestedId.trim() : randomUUID();
        const rawBlocks = record.blocks ?? [];
        if (!Array.isArray(rawBlocks) || rawBlocks.length > 500) {
          throw new ParticipantError('invalid_input', '笔记初始内容块无效。');
        }
        await context.db.run(
          "insert into note_pages (id, title, parent_page_id, position, status, is_favorite, revision, schema_version, created_at, updated_at) values (?1, ?2, ?3, 0, 'active', 0, 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [id, title, parentPageId],
        );
        for (let index = 0; index < rawBlocks.length; index++) {
          const entry = requirePayloadObject(rawBlocks[index] as JsonValue, '笔记块格式无效。');
          const blockId = optionalPayloadString(entry, 'id', '笔记块标识无效。') ?? randomUUID();
          const blockType = requirePayloadString(entry, 'blockType', '笔记块类型无效。');
          const propsJson = JSON.stringify(entry.props ?? {});
          const contentJson = JSON.stringify(entry.content ?? []);
          const plainText = optionalPayloadString(entry, 'plainText', '笔记块文本无效。') ?? '';
          await context.db.run(
            "insert into note_blocks (id, scope_kind, page_id, parent_block_id, position, block_type, props_json, content_json, plain_text, schema_version, revision, status, is_favorite, created_at, updated_at) values (?1, 'page', ?2, null, ?3, ?4, ?5, ?6, ?7, 1, 1, 'active', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            [blockId, id, index, blockType, propsJson, contentJson, plainText],
          );
        }
        const created = await context.db.get<{created_at: string; updated_at: string}>(
          'select created_at, updated_at from note_pages where id = ?1',
          id,
        );
        return {
          id,
          title,
          revision: 1,
          createdAt: String(created?.created_at ?? ''),
          updatedAt: String(created?.updated_at ?? ''),
        };
      },
    },
    trashPage: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '移除笔记请求无效。');
        const id = requirePayloadString(record, 'id', '笔记标识无效。').trim();
        const res = await context.db.run(
          "update note_pages set status = 'trashed', trashed_at = coalesce(trashed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1 and status <> 'trashed'",
          [id],
        );
        return {trashed: Number(res.changes) > 0};
      },
    },
    analyzeDocument: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '笔记文档分析请求无效。');
        let decoded;
        try {
          decoded = NoteDocumentSerde.decode(new TextEncoder().encode(JSON.stringify(record.document ?? null)));
        } catch (cause) {
          return {kind: 'invalid', cause: cause instanceof Error ? cause.message : String(cause)};
        }
        const analyzed = analyzeWithExternalAssets(decoded, projectionRuntimeFor(context.db).text);
        return analyzed.result.kind === 'ready'
          ? {kind: 'ready', text: analyzed.result.text, foldedText: analyzed.result.foldedText}
          : {kind: 'invalid', cause: analyzed.result.cause};
      },
    },
    catalogOrderVersions: {
      access: 'read',
      async handle(context) {
        const row = await context.db.get<{collation_version: string; time_version: string}>(
          'select collation_version, time_version from note_catalog_order_state where id = 1',
        );
        if (row === undefined) throw new ParticipantError('storage_error', '笔记目录排序版本状态缺失。');
        return {collationVersion: String(row.collation_version), timeVersion: String(row.time_version)};
      },
    },
    createDerivedPage: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '新建关联笔记请求无效。');
        const targetKind = requirePayloadString(record, 'targetKind', '关联目标类型无效。').trim();
        const targetId = requirePayloadString(record, 'targetId', '关联目标标识无效。').trim();
        const labelSnapshot = requirePayloadString(record, 'labelSnapshot', '关联目标标题无效。');
        const title = optionalPayloadString(record, 'title', '笔记标题无效。')?.trim() || '关联笔记';
        const id = await createPageWithLinkIn(
          context.db,
          {title, parentPageId: null, parentBlockPosition: null},
          {kind: targetKind, id: targetId, labelSnapshot},
          null,
        );
        const snapshot = await loadDocumentFrom(context.db, id);
        return JSON.parse(new TextDecoder().decode(NoteDocumentSnapshotSerde.encode(snapshot))) as JsonValue;
      },
    },
    listDerivedPages: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '查询关联笔记请求无效。');
        const targetKind = requirePayloadString(record, 'targetKind', '关联目标类型无效。').trim();
        const targetId = requirePayloadString(record, 'targetId', '关联目标标识无效。').trim();
        const rawExcluded = record.excludePageIds ?? [];
        if (!Array.isArray(rawExcluded) || rawExcluded.some(item => typeof item !== 'string')) {
          throw new ParticipantError('invalid_input', '排除笔记列表无效。');
        }
        const excluded = new Set(rawExcluded as string[]);
        const rows = await context.db.all<SqlRow>(
          `select p.id from note_pages p where p.status = 'active'
           and exists(select 1 from note_links l where l.source_page_id = p.id and l.source_block_id is null
             and l.target_kind = ?1 and l.target_id = ?2 and l.relation_type = 'derived_from')
           order by p.created_at desc, p.position desc, p.id desc`,
          [targetKind, targetId],
        );
        const items: JsonValue[] = [];
        const decoder = new TextDecoder();
        for (const row of rows) {
          const id = readText(row, 'id');
          if (excluded.has(id)) continue;
          const previewRow = await requiredRow(
            context.db,
            `select substr(coalesce(group_concat(plain_text, char(10)), ''), 1, 300) as preview from
             (select plain_text from note_blocks where page_id = ?1 and status = 'active' order by position, id limit 20)`,
            [id],
          );
          const page = await pageFrom(context.db, id);
          items.push({
            page: JSON.parse(decoder.decode(NotePageSerde.encode(page))) as JsonValue,
            preview: readText(previewRow, 'preview'),
          });
        }
        return items;
      },
    },
    getPageWithBody: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '笔记读取请求无效。');
        const id = requirePayloadString(record, 'id', '笔记标识无效。').trim();
        if (id.length === 0) throw new ParticipantError('invalid_input', '笔记标识无效。');
        try {
          const page = await pageFrom(context.db, id);
          const document = await loadDocumentValue(context.db, id);
          const lines: string[] = [];
          const collect = (blocks: readonly NoteDocumentBlock[]): void => {
            for (const block of blocks) {
              lines.push(noteBlockPlainText(block.content));
              collect(block.children);
            }
          };
          collect(document.blocks);
          return {
            id: page.id,
            title: page.title,
            status: page.status,
            isFavorite: page.isFavorite,
            revision: Number(page.revision),
            projectIds: [...page.projectIds],
            tagIds: [...page.tagIds],
            createdAt: page.createdAt,
            updatedAt: page.updatedAt,
            trashedAt: page.trashedAt,
            body: lines.join('\n'),
          };
        } catch (cause) {
          if (cause instanceof NotesError && cause.kind === 'NotFound') return null;
          if (cause instanceof NotesError) {
            const mapped = NotesCommandError.from(cause);
            throw new ParticipantError(mapped.code, mapped.message);
          }
          throw cause;
        }
      },
    },
    createPageWithBody: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '新建笔记请求无效。');
        const rawTitle = optionalPayloadString(record, 'title', '笔记标题无效。') ?? '';
        const title = [...rawTitle].slice(0, 240).join('');
        const body = optionalPayloadString(record, 'body', '笔记正文无效。') ?? '';
        const pageId = randomUUID();
        const blocks: NoteDocumentBlock[] = body.split('\n').map(text => ({
          id: randomUUID(),
          type: 'paragraph',
          props: {},
          content: {kind: 'inline', items: [{type: 'text', text, styles: []}]},
          children: [],
        }));
        try {
          await context.db.run(
            "insert into note_pages(id,title,position,status,is_favorite,revision,schema_version,created_at,updated_at) values (?1,?2,(select coalesce(max(position),-1)+1 from note_pages),'active',0,0,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            [pageId, title === '' ? '笔记' : title],
          );
          await writeBlocks(context.db, pageId, blocks, null, new Set());
          await context.db.run("update note_index_state set state = 'dirty' where id = 1", []);
          return {id: pageId};
        } catch (cause) {
          if (cause instanceof NotesError) {
            const mapped = NotesCommandError.from(cause);
            throw new ParticipantError(mapped.code, mapped.message);
          }
          throw cause;
        }
      },
    },
    updatePage: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '更新笔记请求无效。');
        const pageId = requirePayloadString(record, 'pageId', '笔记标识无效。').trim();
        const rawRev = record.expectedRevision;
        if (typeof rawRev !== 'number' || !Number.isSafeInteger(rawRev) || rawRev < 0) {
          throw new ParticipantError('invalid_input', '期望版本号无效。');
        }
        const title = optionalPayloadString(record, 'title', '笔记标题无效。');
        const isFavorite = record.isFavorite === undefined || record.isFavorite === null
          ? null
          : typeof record.isFavorite === 'boolean' ? record.isFavorite : (() => {throw new ParticipantError('invalid_input', '收藏标记无效。');})();
        const parseIds = (field: string): string[] | null => {
          const val = record[field];
          if (val === undefined || val === null) return null;
          if (!Array.isArray(val) || val.some(item => typeof item !== 'string')) {
            throw new ParticipantError('invalid_input', `${field} 列表无效。`);
          }
          return val as string[];
        };
        try {
          const updated = await updatePageIn(context.db, {
            pageId,
            title,
            isFavorite,
            projectIds: parseIds('projectIds'),
            tagIds: parseIds('tagIds'),
            expectedRevision: BigInt(rawRev),
          });
          return {id: updated.id, revision: Number(updated.revision)};
        } catch (cause) {
          if (cause instanceof NotesError) {
            const mapped = NotesCommandError.from(cause);
            throw new ParticipantError(mapped.code, mapped.message, mapped.currentRevision === undefined ? undefined : {currentRevision: Number(mapped.currentRevision)});
          }
          throw cause;
        }
      },
    },
    setPageStatus: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '更新笔记状态请求无效。');
        const id = requirePayloadString(record, 'id', '笔记标识无效。').trim();
        const status = requirePayloadString(record, 'status', '笔记状态无效。').trim();
        const rawRev = record.expectedRevision;
        if (typeof rawRev !== 'number' || !Number.isSafeInteger(rawRev) || rawRev < 0) {
          throw new ParticipantError('invalid_input', '期望版本号无效。');
        }
        try {
          const updated = await setPageStatusIn(context.db, {id, status, expectedRevision: BigInt(rawRev)});
          return {id: updated.id, status: updated.status, revision: Number(updated.revision)};
        } catch (cause) {
          if (cause instanceof NotesError) {
            const mapped = NotesCommandError.from(cause);
            throw new ParticipantError(mapped.code, mapped.message, mapped.currentRevision === undefined ? undefined : {currentRevision: Number(mapped.currentRevision)});
          }
          throw cause;
        }
      },
    },
    filterPages: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '筛选笔记请求无效。');
        const rawIds = record.pageIds;
        if (!Array.isArray(rawIds) || rawIds.some(item => typeof item !== 'string')) {
          throw new ParticipantError('invalid_input', '笔记标识列表无效。');
        }
        const status = requirePayloadString(record, 'status', '笔记状态无效。').trim();
        const projectId = optionalPayloadString(record, 'projectId', '研究项目标识无效。');
        const tagId = optionalPayloadString(record, 'tagId', '标签标识无效。');
        const search = (optionalPayloadString(record, 'search', '检索词无效。') ?? '').trim();
        const matches: {pageId: string; bodyMatches: boolean}[] = [];
        for (const pageId of rawIds as string[]) {
          const row = await context.db.get<Record<string, unknown>>(
            `select p.id,
                    case when ?5 = '' then 0 else exists(select 1 from note_blocks t where t.page_id = p.id and t.plain_text like '%' || ?5 || '%') end as body_matches
             from note_pages p
             where p.id = ?1 and p.status = ?2
               and (?3 is null or exists(select 1 from project_note_pages x where x.page_id = p.id and x.project_id = ?3))
               and (?4 is null or exists(select 1 from note_page_tags x where x.page_id = p.id and x.tag_id = ?4))`,
            [pageId, status, projectId, tagId, search],
          );
          if (row !== undefined) {
            matches.push({pageId: String(row.id), bodyMatches: Number(row.body_matches) !== 0});
          }
        }
        return {matches};
      },
    },
  });

  registry.register('core.projects', {
    exists: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目检查请求无效。');
        const id = requirePayloadString(record, 'id', '项目标识无效。').trim();
        if (id.length === 0) throw new ParticipantError('invalid_input', '项目标识不能为空。');
        const row = await context.db.get<{present: number | bigint}>('select 1 as present from research_projects where id = ?1', id);
        return {exists: row !== undefined};
      },
    },
    ensure: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目登记请求无效。');
        const id = requirePayloadString(record, 'id', '项目标识无效。').trim();
        const title = requirePayloadString(record, 'title', '项目标题无效。').trim();
        const summary = optionalPayloadString(record, 'summary', '项目摘要无效。') ?? '';
        if (id.length === 0 || id.length > 128 || title.length === 0 || title.length > 240) {
          throw new ParticipantError('invalid_input', '项目标识或标题无效。');
        }
        await context.db.run(
          "insert into research_projects (id, title, summary, created_at) values (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) on conflict(id) do nothing",
          [id, title, summary],
        );
        return {id, exists: true};
      },
    },
    releaseRecord: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '引用核对与清理请求无效。');
        const id = requirePayloadString(record, 'id', '记录标识无效。').trim();
        if (id.length === 0) throw new ParticipantError('invalid_input', '记录标识不能为空。');
        for (const keeper of coreReferenceKeepers) {
          if (await keeper.refersTo(context.db, id)) {
            throw new ParticipantError('record_in_use', `记录仍有 ${keeper.reason}，不能删除；未清除任何文件。`);
          }
        }
        for (const keeper of coreReferenceKeepers) {
          await keeper.removeFor(context.db, id);
        }
        return {released: true};
      },
    },
  });

  registry.register('core.ai', {
    embeddingSpace: {
      access: 'read',
      async handle(context) {
        const space = await configuredSpaceIn(context.db);
        return space === null ? null : {region: space.region, modelId: space.modelId};
      },
    },
    indexRepresentation: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '语义表示索引请求无效。');
        const subjectKind = requirePayloadString(record, 'subjectKind', '主体类型无效。').trim();
        const subjectId = requirePayloadString(record, 'subjectId', '主体标识无效。').trim();
        const representationKind = requirePayloadString(record, 'representationKind', '表示类型无效。').trim();
        const namespace = requirePayloadString(record, 'namespace', '命名空间无效。').trim();
        const language = requirePayloadString(record, 'language', '语言字段无效。');
        const renderVersion = requirePayloadString(record, 'renderVersion', '渲染版本无效。').trim();
        const renderedText = requirePayloadString(record, 'renderedText', '渲染文本无效。');
        const inputSha256 = requirePayloadString(record, 'inputSha256', '内容摘要无效。').trim();
        const instructionSetVersion = optionalPayloadString(record, 'instructionSetVersion', '指令集版本无效。') ?? 'v1';
        const revRaw = record.subjectRevision;
        if (typeof revRaw !== 'number' || !Number.isSafeInteger(revRaw) || revRaw < 1) {
          throw new ParticipantError('invalid_input', '主体版本无效。');
        }
        const dimRaw = record.dimension ?? 1024;
        if (typeof dimRaw !== 'number' || !Number.isSafeInteger(dimRaw) || dimRaw < 1 || dimRaw > 8192) {
          throw new ParticipantError('invalid_input', '向量维度无效。');
        }
        if (subjectKind.length === 0 || subjectId.length === 0 || representationKind.length === 0 || namespace.length === 0) {
          throw new ParticipantError('invalid_input', '语义表示标识字段不能为空。');
        }
        const existingRep = await context.db.get<{id: string}>(
          'select id from semantic_representations where subject_kind = ?1 and subject_id = ?2 and subject_revision = ?3 and representation_kind = ?4 and language = ?5 and render_version = ?6',
          subjectKind, subjectId, revRaw, representationKind, language, renderVersion,
        );
        let representationId: string;
        if (existingRep !== undefined) {
          representationId = String(existingRep.id);
        } else {
          await context.db.run(
            "update embedding_outbox_jobs set status = 'canceled', error_code = 'superseded_representation', lease_owner = null, lease_expires_at = null, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where status in ('queued', 'running') and embedding_record_id in (select r.id from embedding_records r join semantic_representations sr on sr.id = r.representation_id where sr.subject_kind = ?1 and sr.subject_id = ?2 and sr.subject_revision < ?3)",
            [subjectKind, subjectId, revRaw],
          );
          await context.db.run(
            "update embedding_records set status = 'tombstoned', error_code = 'superseded_representation', stale_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where status != 'tombstoned' and representation_id in (select id from semantic_representations where subject_kind = ?1 and subject_id = ?2 and subject_revision < ?3)",
            [subjectKind, subjectId, revRaw],
          );
          representationId = randomUUID();
          await context.db.run(
            "insert into semantic_representations (id, subject_kind, subject_id, subject_revision, representation_kind, namespace, language, render_version, rendered_text, input_sha256, created_at) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            [representationId, subjectKind, subjectId, revRaw, representationKind, namespace, language, renderVersion, renderedText, inputSha256],
          );
        }
        const configured = await configuredSpaceIn(context.db);
        if (configured === null) return {representationId, queued: false};
        const region = configured.region.trim(), modelId = configured.modelId.trim();
        const sha = (value: string) => createHash('sha256').update(value).digest('hex');
        const spaceId = `space-${sha(`qwen-embedding|${region}|${modelId}|${dimRaw}|float32|cosine|l2|document|query|${instructionSetVersion}`).slice(0, 32)}`;
        await context.db.run(
          "insert into embedding_spaces (id, provider_id, region, model_id, model_revision, dimension, scalar_type, distance_metric, normalization, document_input_role, query_input_role, instruction_set_version, created_at) values (?1, 'qwen-embedding', ?2, ?3, ?3, ?4, 'float32', 'cosine', 'l2', 'document', 'query', ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) on conflict(id) do nothing",
          [spaceId, region, modelId, dimRaw, instructionSetVersion],
        );
        const activeGen = await context.db.get<{id: string; generation: number | bigint}>(
          "select id, generation from embedding_index_generations where embedding_space_id = ?1 and namespace = ?2 and status = 'active'",
          spaceId, namespace,
        );
        let generationId: string;
        let generation: number;
        if (activeGen !== undefined) {
          generationId = String(activeGen.id);
          generation = Number(activeGen.generation);
        } else {
          const nextRow = await context.db.get<{next_gen: number | bigint}>(
            'select coalesce(max(generation), 0) + 1 as next_gen from embedding_index_generations where embedding_space_id = ?1 and namespace = ?2',
            spaceId, namespace,
          );
          generation = Number(nextRow?.next_gen ?? 1);
          generationId = randomUUID();
          const relPath = `${spaceId}/generation-${String(generation).padStart(6, '0')}`;
          await context.db.run(
            "insert into embedding_index_generations (id, namespace, embedding_space_id, backend_kind, generation, status, relative_database_path, lance_table, index_kind, config_json, created_at, activated_at) values (?1, ?2, ?3, 'lancedb', ?4, 'active', ?5, ?2, 'exact', '{}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            [generationId, namespace, spaceId, generation, relPath],
          );
        }
        const existingJob = await context.db.get<{id: string}>(
          'select j.id from embedding_records r join embedding_outbox_jobs j on j.embedding_record_id = r.id where r.representation_id = ?1 and r.embedding_space_id = ?2 and r.index_generation_id = ?3 order by j.attempt desc limit 1',
          representationId, spaceId, generationId,
        );
        if (existingJob !== undefined) return {representationId, queued: true, jobId: String(existingJob.id)};
        const recordId = randomUUID(), jobId = randomUUID();
        const rowId = `row-${sha(`${representationId}|${spaceId}|${generation}`).slice(0, 32)}`;
        await context.db.run(
          "insert into embedding_records (id, representation_id, embedding_space_id, index_generation_id, lance_table, lance_row_id, vector_encoding, status, created_at, updated_at) values (?1, ?2, ?3, ?4, ?5, ?6, 'float32', 'queued', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [recordId, representationId, spaceId, generationId, namespace, rowId],
        );
        await context.db.run(
          "insert into embedding_outbox_jobs (id, embedding_record_id, attempt, status, idempotency_key, created_at) values (?1, ?2, 1, 'queued', ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [jobId, recordId, `embedding:${recordId}:1`],
        );
        return {representationId, queued: true, jobId};
      },
    },
    /** A subject that stops being indexed on its own: its queued or running
     * jobs are canceled and its live records tombstoned, both with the
     * caller's reason. Runs in the caller's transaction, like indexing. */
    retireSubject: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '语义表示注销请求无效。');
        const subjectKind = requirePayloadString(record, 'subjectKind', '主体类型无效。').trim();
        const subjectId = requirePayloadString(record, 'subjectId', '主体标识无效。').trim();
        const errorCode = requirePayloadString(record, 'errorCode', '注销原因无效。').trim();
        if (subjectKind.length === 0 || subjectId.length === 0) {
          throw new ParticipantError('invalid_input', '语义表示标识字段不能为空。');
        }
        if (!/^[a-z][a-z0-9_]{0,119}$/u.test(errorCode)) {
          throw new ParticipantError('invalid_input', '注销原因无效。');
        }
        const subjects = "from embedding_records r join semantic_representations sr on sr.id = r.representation_id where sr.subject_kind = ?1 and sr.subject_id = ?3";
        const canceled = await context.db.run(
          `update embedding_outbox_jobs set status = 'canceled', error_code = ?2, lease_owner = null, lease_expires_at = null, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where status in ('queued', 'running') and embedding_record_id in (select r.id ${subjects})`,
          [subjectKind, errorCode, subjectId],
        );
        const tombstoned = await context.db.run(
          `update embedding_records set status = 'tombstoned', error_code = ?2, stale_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where status != 'tombstoned' and representation_id in (select sr.id ${subjects})`,
          [subjectKind, errorCode, subjectId],
        );
        return {canceled: Number(canceled.changes), tombstoned: Number(tombstoned.changes)};
      },
    },
  });
}
