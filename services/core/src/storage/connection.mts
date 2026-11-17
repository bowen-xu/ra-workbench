import type sqlite3 from '@appthreat/sqlite3';
/** The one native SQL connection owned by Database; admission precedes its mutex. */
export type Connection = Awaited<ReturnType<typeof sqlite3.open>>;
