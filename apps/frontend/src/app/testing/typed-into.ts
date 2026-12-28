/** The event of a number field after somebody typed this text into it and left it. */
export function typedInto(text: string): Event {
  const input = document.createElement('input');
  input.value = text;
  const event = new Event('change');
  input.dispatchEvent(event);
  return event;
}
