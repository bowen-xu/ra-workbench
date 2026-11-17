/** Original bounded process-local proof cache; no SQL, document reads or write grants. */
export class PublicationProofCache {
  private entries: {id: string; fingerprint: Buffer}[] = [];
  private poisoned = false;
  contains(id: string, fingerprint: Uint8Array): boolean {
    if (this.poisoned) {this.entries = []; return false;}
    return this.entries.some(entry => entry.id === id && entry.fingerprint.equals(fingerprint));
  }
  invalidate(id: string): void {this.mutate(() => {this.entries = this.entries.filter(entry => entry.id !== id);});}
  record(id: string, fingerprint: Uint8Array): void {
    if (fingerprint.byteLength !== 32) throw new RangeError('PUBLICATION_FINGERPRINT_LENGTH');
    this.mutate(() => {
      this.entries = this.entries.filter(entry => entry.id !== id);
      this.entries.push({id, fingerprint: Buffer.from(fingerprint)});
      while (this.entries.length > 64) this.entries.shift();
    });
  }
  private mutate(operation: () => void): void {
    if (this.poisoned) {this.entries = []; return;}
    try {operation();} catch (cause) {this.poisoned = true; this.entries = []; throw cause;}
  }
}
export class PublicationProofs {
  constructor(private readonly cache: PublicationProofCache) {}
  current(id: string, fingerprint: Uint8Array): boolean {return this.cache.contains(id, fingerprint);}
  invalidate(id: string): void {this.cache.invalidate(id);}
  record(id: string, fingerprint: Uint8Array): void {this.cache.record(id, fingerprint);}
}
