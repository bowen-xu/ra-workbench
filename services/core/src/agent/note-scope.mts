// Original agent/note_scope.rs, c54f796: one typed Note/ReadingNote scope for queue and same-turn commands.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { Resource } from './note-submission/source.mts';

export type Scope = {
  kind: 'note';
  resourceId: string;
} | {
  kind: 'readingNote';
  resourceId: string;
};
export const ScopeSerde = defineSerde<Scope>({
  kind: 'enum',
  tag: 'kind',
  denyUnknown: true,
  variants: ['note', 'readingNote'].map(name => ({
    name,
    shape: {
      kind: 'struct',
      denyUnknown: true,
      fields: { resourceId: { shape: { kind: 'uuid' } } },
    },
  })),
});
export const Scope = {
  from(resource: Resource): Scope {
    return {
      kind: resource.kind === 'page' ? 'note' : 'readingNote',
      resourceId: resource.id(),
    };
  },
  resource(scope: Scope): Resource {
    return scope.kind === 'note' ? Resource.Page(scope.resourceId) : Resource.Reading(scope.resourceId);
  },
};
