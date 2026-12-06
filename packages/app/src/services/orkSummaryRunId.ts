const MAX_ORK_RUN_ID_LENGTH = 256;
const MAX_REPAIRED_RUN_ID_LENGTH = 300;
// The prefix alone exceeds the literal limit. Recognize the bounded format on
// reopen, including the suffix local history can add to a conflicting row.
const REPAIRED_PREFIX = 'ork-run-v3:'.padEnd(MAX_ORK_RUN_ID_LENGTH + 1, '~');
const REPAIRED_SUFFIX = /^\d+:[0-9a-f]{16}(?::[1-9]\d*)?$/;

/** Use the same replacement in a file, its autosave, and historical identity matching. */
export function boundedOrkRunId(id: string): string {
  if (id.length <= MAX_ORK_RUN_ID_LENGTH) return id;
  if (id.length <= MAX_REPAIRED_RUN_ID_LENGTH && id.startsWith(REPAIRED_PREFIX)
    && REPAIRED_SUFFIX.test(id.slice(REPAIRED_PREFIX.length))) return id;
  // FNV-1a over UTF-16 code units. Split the 64-bit multiply by 2^40 + 435
  // into two limbs so even a very long ID can be hashed without BigInt per unit.
  let high = 0xcbf29ce4;
  let low = 0x84222325;
  for (let i = 0; i < id.length; i++) {
    low = (low ^ id.charCodeAt(i)) >>> 0;
    const product = low * 435;
    high = (Math.imul(high, 435) + (low << 8) + Math.floor(product / 0x100000000)) >>> 0;
    low = product >>> 0;
  }
  return `${REPAIRED_PREFIX}${id.length}:${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
}
