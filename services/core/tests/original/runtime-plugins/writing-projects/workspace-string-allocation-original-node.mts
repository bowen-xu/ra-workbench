/** Test-only lowering of the original caller-owned Rust String. The input's text
 * accessor reads its retained UTF8 allocation; reassignment creates a new one.
 * This observes that owned slot, not V8's private primitive-string representation. */
import koffi from 'koffi';
import type {TextAllocationOwner} from './workspace-string-allocation-original-contract.mts';

interface Slot {bytes: Buffer; length: number}
const slots = new WeakMap<TextAllocationOwner, Slot>();
function utf8(text: string): Slot {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.toString('utf8') !== text) throw new Error('ORIGINAL_STRING_UTF8_REQUIRED');
  return {bytes: bytes.length === 0 ? Buffer.alloc(1) : bytes, length: bytes.length};
}
function ownedSlot(owner: TextAllocationOwner): Slot {
  let slot = slots.get(owner);
  if (slot !== undefined) return slot;
  const property = Object.getOwnPropertyDescriptor(owner, 'text');
  if (!property || !property.configurable || !property.writable || typeof property.value !== 'string') {
    throw new Error('ORIGINAL_STRING_OWNED_SLOT_REQUIRED');
  }
  slot = utf8(property.value); slots.set(owner, slot);
  const retained = slot;
  Object.defineProperty(owner, 'text', {
    enumerable: property.enumerable ?? false, configurable: false,
    get() {return retained.bytes.toString('utf8', 0, retained.length);},
    set(value: unknown) {
      if (typeof value !== 'string') throw new Error('ORIGINAL_STRING_TEXT_REQUIRED');
      const replacement = utf8(value); retained.bytes = replacement.bytes; retained.length = replacement.length;
    },
  });
  return retained;
}
function library() {
  const owner = koffi.load(process.platform === 'win32' ? 'msvcrt.dll' : null);
  return {owner, firstByte: owner.func('const void *memchr(const void *bytes, int value, size_t size)')};
}
let binding: ReturnType<typeof library> | undefined;
export function allocationIdentity(owner: TextAllocationOwner): bigint {
  const slot = ownedSlot(owner); binding ??= library();
  // Koffi 2.15 address accepts external pointers, not a Buffer directly. memchr
  // obtains its first byte's actual address without copying or allocating text.
  const pointer: unknown = binding.firstByte(slot.bytes, slot.bytes[0] ?? 0, 1);
  if (pointer === null || pointer === undefined) throw new Error('ORIGINAL_STRING_ADDRESS_UNAVAILABLE');
  return koffi.address(pointer);
}
