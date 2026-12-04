// Byte budgets for driver answers that go inline to the model. A size is the UTF-8 bytes of the
// JSON the value serializes to, quotes and escapes included.

/** UTF-8 bytes of `value` as JSON. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "");
}

/** The longest start (`head`) or end (`tail`) of `text` whose JSON string takes at most `maxBytes`, never half a surrogate pair. */
export function fitJsonString(text: string, maxBytes: number, keep: "head" | "tail"): string {
  const cut = (length: number) => (keep === "head" ? text.slice(0, length) : text.slice(text.length - length));
  // Every UTF-16 code unit takes at least one byte, so no fitting cut is longer than `maxBytes`.
  let low = 0;
  let high = Math.max(0, Math.min(text.length, maxBytes));
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(cut(middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  const edge = keep === "head" ? text.charCodeAt(low - 1) : text.charCodeAt(text.length - low);
  const halfPair = keep === "head" ? edge >= 0xd800 && edge <= 0xdbff : edge >= 0xdc00 && edge <= 0xdfff;
  return cut(low > 0 && halfPair ? low - 1 : low);
}
