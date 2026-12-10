/** The search question of the context resource search (plan 6.5, second slice).
 * The search read the tables of three domains in Core's connection. For the two
 * kinds that belong to packages it now asks the selected package that declares a
 * search for the kind, before Core takes its connection — the operation takes the
 * connection for its own transaction — and Core merges the answers with its own
 * rows (the notes, and every kind no package declares a search for) in the order
 * it always kept. Core keeps the bound of the query and the ceiling of a kind; the
 * package owns what a candidate of its kind is and how it is labelled. A failed
 * ask, or an answer that is not the kind's candidates, is the search's storage
 * failure, as a failed read of its tables was. */
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../../storage/index.mts';
import {Error} from '../error.mts';
import {SelectionSerde, type ResourceKind, type Selection} from './contracts.mts';

/** The ceiling of one kind: the limit the search always kept. */
const LIMIT = 60;
/** The kinds a package answered, once every ask is done. */
export type SearchAnswers = Readonly<Record<string, readonly Selection[] | undefined>>;

/** The candidates of the kind as its provider states them: the first `LIMIT` in
 * its order, each a selection of that kind. Anything else is refused. */
function candidates(answer: unknown, kind: ResourceKind): Selection[] {
  const list = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? (answer as {candidates?: unknown}).candidates : undefined;
  if (!Array.isArray(list)) throw new Error('Unavailable');
  return list.slice(0, LIMIT).map(item => {
    // The codec is the search result's own: a resource and its label, nothing else.
    const selection = SelectionSerde.decode(encodeCanonicalJsonValue(item as JsonValue));
    if (selection.resource.kind !== kind) throw new Error('Unavailable');
    return selection;
  });
}

/** Asks every leaf kind a selected package declares a search for, each with its
 * kind named in the question. Group kinds (those with inventory or directory)
 * answer catalog search instead. */
export async function askSearch(store: AppStore, query: string): Promise<SearchAnswers> {
  if (Buffer.byteLength(query) > 512) throw new Error('InvalidInput');
  const providers = store.contextSourceProviders(), answers: Record<string, readonly Selection[] | undefined> = {};
  if (providers === null) return answers;
  for (const kind of providers.kinds()) {
    const provider = providers.provider(kind);
    if (provider?.search === undefined || provider.inventory !== undefined || provider.directory !== undefined) continue;
    try {answers[kind] = candidates(await providers.question(kind, 'search', {question: 'search', kind, query}), kind);}
    catch {throw new Error('Unavailable');}
  }
  return answers;
}
