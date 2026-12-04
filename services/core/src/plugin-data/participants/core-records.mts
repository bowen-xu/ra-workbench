import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NoteDocumentSerde} from '@research-assistant/workbench-backend-sdk/note-document';
import {configuredSpaceIn} from '../../ai/embedding-settings.mts';
import {coreReferenceKeepers} from '../../agent/repository/record-references.mts';
import {projectionRuntimeFor} from '../../notes/catalog/text-projection.mts';
import {analyzeWithExternalAssets} from '../../notes/document-analysis.mts';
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

  registry.register('core.project-members', {
    attach: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目成员添加请求无效。');
        const projectId = requirePayloadString(record, 'projectId', '研究项目标识无效。').trim();
        const itemId = requirePayloadString(record, 'itemId', '成员标识无效。').trim();
        if (projectId.length === 0 || itemId.length === 0) throw new ParticipantError('invalid_input', '项目或成员标识不能为空。');
        const exists = await context.db.get<{id: string}>('select id from research_projects where id = ?1', projectId);
        if (exists === undefined) throw new ParticipantError('not_found', '研究项目不存在');
        const res = await context.db.run(
          "insert or ignore into project_items (project_id, item_id, added_at) values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
          [projectId, itemId],
        );
        return {attached: Number(res.changes) > 0};
      },
    },
    detach: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目成员移除请求无效。');
        const projectId = requirePayloadString(record, 'projectId', '研究项目标识无效。').trim();
        const itemId = requirePayloadString(record, 'itemId', '成员标识无效。').trim();
        const res = await context.db.run('delete from project_items where project_id = ?1 and item_id = ?2', [projectId, itemId]);
        return {detached: Number(res.changes) > 0};
      },
    },
    detachItem: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '项目成员清理请求无效。');
        const itemId = requirePayloadString(record, 'itemId', '成员标识无效。').trim();
        const res = await context.db.run('delete from project_items where item_id = ?1', [itemId]);
        return {deleted: Number(res.changes)};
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
  });
}
