import { DestroyRef, ElementRef, effect, inject, untracked } from '@angular/core';

/**
 * Calls `reload` every `everyMs` while `active` is true. It stops when `active` becomes false or the
 * component is destroyed. Nothing is asked for while the browser tab is hidden, or while the page is
 * kept in the route-reuse cache and is not on screen. When the tab is shown again, it reloads at once.
 *
 * `reload` must not show a spinner. If it fails, the next turn tries again.
 * Must be called in an injection context of a component.
 */
export function reloadWhile(active: () => boolean, everyMs: number, reload: () => Promise<void>): void {
  const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;

  const run = async (): Promise<void> => {
    if (running || document.hidden || !host.isConnected) return;
    running = true;
    try {
      await reload();
    } catch (err) {
      console.error('A background reload failed; it is tried again.', err);
    } finally {
      running = false;
    }
  };
  const start = (): void => {
    clearInterval(timer);
    timer = setInterval(() => void run(), everyMs);
  };
  const stop = (): void => {
    clearInterval(timer);
    timer = undefined;
  };
  const onVisibility = (): void => {
    if (timer === undefined || document.hidden) return;
    start();
    void run();
  };

  effect(() => {
    const wanted = active();
    untracked(() => (wanted ? start() : stop()));
  });
  document.addEventListener('visibilitychange', onVisibility);
  inject(DestroyRef).onDestroy(() => {
    stop();
    document.removeEventListener('visibilitychange', onVisibility);
  });
}
