/** Only the original std::future::poll_fn one-poll scheduling primitive; shutdown action stays in the caller. */
export type Poll<T> = {kind: 'Pending'} | {kind: 'Ready'; value: T};
export interface OwnedFuture<T> {pollOnce(): Promise<Poll<T>>; join(): Promise<T>;}
export type OwnFuture = <T>(body: () => Promise<T>) => OwnedFuture<T>;
