/** Original render/function.rs sampled evaluation and domain clamp (MIT). */
export function clampDomain(value: number, domain: readonly number[], index: number): number {
  const lo = domain[index * 2], hi = domain[index * 2 + 1];
  return lo !== undefined && hi !== undefined && hi >= lo ? Math.min(hi, Math.max(lo, value)) : value;
}
export function evalSampled(inputs: readonly number[], domain: readonly number[], range: readonly number[], size: readonly number[], bps: number, encode: readonly number[], decode: readonly number[], samples: Uint8Array, count: number): number[] {
  const m = size.length; if (m === 0 || count === 0) return Array<number>(Math.max(count, 1)).fill(0);
  const maximum = Number((1n << BigInt(bps)) - 1n);
  const sampleAt = (index: number, channel: number): number => {
    const bit = BigInt(index * count + channel) * BigInt(bps), byte = Number(bit / 8n);
    let value = 0n;
    if ([8, 16, 24, 32].includes(bps)) for (let offset = 0; offset < bps / 8; offset++) value = (value << 8n) | BigInt(samples[byte + offset] ?? 0);
    else for (let offset = 0n; offset < BigInt(bps); offset++) {const position = bit + offset, valueByte = samples[Number(position / 8n)] ?? 0; value = (value << 1n) | BigInt((valueByte >> Number(7n - position % 8n)) & 1);}
    return Number(value) / maximum;
  };
  let index = 0, stride = 1, firstFraction = 0, firstStride = 1;
  for (let input = 0; input < m; input++) {
    const value = clampDomain(inputs[input] ?? 0, domain, input), d0 = domain[input * 2]!, d1 = domain[input * 2 + 1]!, e0 = encode[input * 2]!, e1 = encode[input * 2 + 1]!;
    const encoded = d1 > d0 ? e0 + (value - d0) * (e1 - e0) / (d1 - d0) : e0;
    const position = Math.min(Math.max(size[input]! - 1, 0), Math.max(0, encoded)), floor = Math.floor(position);
    if (input === 0) {firstFraction = position - floor; firstStride = stride;}
    index += Math.min(floor, size[input]! - 1) * stride; stride *= size[input]!;
  }
  return Array.from({length: count}, (_, channel) => {
    const first = sampleAt(index, channel);
    const value = firstFraction > 0 && Math.floor(index / firstStride) % size[0]! + 1 < size[0]! ? first + (sampleAt(index + firstStride, channel) - first) * firstFraction : first;
    const lo = decode[channel * 2]!, hi = decode[channel * 2 + 1]!, decoded = lo + value * (hi - lo), r0 = range[channel * 2], r1 = range[channel * 2 + 1];
    return r0 === undefined || r1 === undefined ? decoded : Math.min(Math.max(r0, r1), Math.max(Math.min(r0, r1), decoded));
  });
}
