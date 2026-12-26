/** The characters that separate one address from the next in To, Cc and Bcc. */
const ADDRESS_SEPARATOR = /[;,]/;

/** Splits an address field into its trimmed, non-empty entries. */
export function splitAddresses(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(ADDRESS_SEPARATOR)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** The entry being typed: what stands after the last separator. */
export function lastAddress(raw: string): string {
  return (raw.split(ADDRESS_SEPARATOR).at(-1) ?? '').trim();
}

/** The field with the entry being typed replaced by `address`, ready for the next one. */
export function completeLastAddress(raw: string, address: string): string {
  const typed = raw.split(ADDRESS_SEPARATOR).at(-1) ?? '';
  const before = raw.slice(0, raw.length - typed.length).trimEnd();
  return `${before ? `${before} ` : ''}${address}, `;
}
