/** The kinds of a conversation binding (plan 5.18, third step, fourth item). The kind is
 * the kind of submission the conversation's session provides, as stored. Core names only
 * the kinds whose sessions it still provides itself; a package declares the kinds it
 * provides (`agent.submissionKinds`) and answers for them — whether a resource of such a
 * kind may be bound, and whether a session stays within its scope — where Core used to
 * read the tables of the domain (`session-kinds.mts`). */

/** The shape of a kind, as a package may declare it: a letter, then letters, digits, `_`,
 * `.`, `:` or `-`, at most 64 characters. Migration 245 keeps stored kinds to the same shape. */
export const BINDING_KIND = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;

/** Whether a resource of the kind exists, by the table Core keeps for it: only the kinds
 * whose sessions Core still provides itself. Undefined for any other kind, each of which a
 * package provides (plan 5.18, third and fourth steps): whether its resource exists is the
 * package's answer, asked before Core takes its own connection, so a transaction only
 * learns that it was given. */
export function coreBindingTargetQuery(kind: string): string | undefined {
  switch (kind) {
    case 'note': return "select exists(select 1 from note_pages p where p.id=?1 and not exists(select 1 from reading_note_sources s where s.page_id=p.id)) as present";
    case 'readingNote': return 'select exists(select 1 from reading_note_sources where block_id=?1) as present';
    default: return undefined;
  }
}

export function bindingTargetSql(kind: string, targetConfirmed: boolean): string | null | undefined {
  if (kind === 'note') {
    return targetConfirmed
      ? 'select exists(select 1 from note_pages p where p.id=?1) as present'
      : coreBindingTargetQuery(kind);
  }
  if (kind === 'readingNote') {
    return targetConfirmed ? null : coreBindingTargetQuery(kind);
  }
  return undefined;
}
