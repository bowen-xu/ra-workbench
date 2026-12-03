/** Original String::as_ptr on the test-owned UTF8 text slot; never a JS value-equality substitute. */
export interface TextAllocationOwner {text: string;}
export type AllocationIdentity = (owner: TextAllocationOwner) => bigint;
