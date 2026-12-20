/**
 * Prints a document from a hidden frame. `allow-same-origin` is needed to call print() on it. That is
 * safe here only because the frame has no `allow-scripts`, so nothing in the message can run. Never
 * add both.
 */
export function printDocument(srcdoc: string): Promise<void> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
    frame.addEventListener(
      'load',
      () => {
        const view = frame.contentWindow;
        // The next turn, because the browser is still inside print() when this event arrives.
        view?.addEventListener('afterprint', () => setTimeout(() => frame.remove()));
        view?.print();
        resolve();
      },
      { once: true },
    );
    frame.srcdoc = srcdoc;
    document.body.append(frame);
  });
}
