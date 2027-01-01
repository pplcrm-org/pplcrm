/** Splits at every comma that is not inside double quotes. `unclosed` is true when a quote never ends. */
function splitAtCommas(value: string, honourQuotes: boolean): { items: string[]; unclosed: boolean } {
  const items: string[] = [];
  let itemStart = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (quoted && char === '\\') {
      i++; // an escaped character inside quotes, such as \" in a name
    } else if (honourQuotes && char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      items.push(value.slice(itemStart, i));
      itemStart = i + 1;
    }
  }
  items.push(value.slice(itemStart));
  return { items, unclosed: quoted };
}

/**
 * Splits a To/Cc/Bcc header into its addresses, at commas outside quotes.
 *
 * The sender writes the header and it can hold thousands of addresses, so this reads each character
 * once. A regular expression that looked ahead for an even number of quotes needed time that grew
 * with the square of the length, on the one thread that serves every workspace.
 */
export function splitAddressList(value: string): string[] {
  const split = splitAtCommas(value, true);
  // With a quote that never ends, everything after it would become one address.
  const { items } = split.unclosed ? splitAtCommas(value, false) : split;
  return items.map((item) => item.trim()).filter((item) => item !== '');
}

/** Most characters kept of a sender's name; the sender writes the header and it can be any length. */
const MAX_SENDER_NAME_LENGTH = 200;

/** The name in front of the address of a From header (`"Roe, Jane" <address>`), or null when there is none. */
export function nameBeforeAddress(value: string): string | null {
  const address = bracketedAddress(value);
  if (address === null) return null;
  const name = value.slice(0, value.indexOf(`<${address}>`)).trim();
  const quoted = name.length > 1 && name.startsWith('"') && name.endsWith('"');
  return (quoted ? name.slice(1, -1).replace(/\\(.)/g, '$1') : name) || null;
}

/** A sender's name as stored. Null when it is empty or only repeats the address. */
export function storedSenderName(name: string | null | undefined, address: string | null): string | null {
  const clean = (name ?? '').trim().slice(0, MAX_SENDER_NAME_LENGTH).trim();
  return clean === '' || clean.toLowerCase() === address?.trim().toLowerCase() ? null : clean;
}

/** The address between angle brackets (`Name <address>`), or null when there is none. */
export function bracketedAddress(value: string): string | null {
  let open = value.indexOf('<');
  while (open !== -1) {
    const close = value.indexOf('>', open + 1);
    if (close === -1) return null;
    if (close > open + 1) return value.slice(open + 1, close);
    open = value.indexOf('<', close);
  }
  return null;
}
