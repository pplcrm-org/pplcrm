import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

import type { BrowserContext } from '@playwright/test';

/**
 * A phone signal that a test can really cut.
 *
 * `context.setOffline()` alone is not enough: around a page reload the browser sometimes let a request
 * through while it reported being offline. So the phone reaches the app only through this relay, and
 * without a signal the relay refuses every connection. `setOffline` is still used, because the
 * browser's online and offline events are part of what a phone notices.
 */
export interface Signal {
  /** The address the phone opens instead of the app's own. */
  url: string;
  lose(context: BrowserContext): Promise<void>;
  restore(context: BrowserContext): Promise<void>;
  close(): void;
}

export async function startSignal(target: { host: string; port: number }): Promise<Signal> {
  const open = new Set<Socket>();
  let connected = true;

  const track = (socket: Socket): void => {
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    // A cut connection reports an error on both ends; that is the point of cutting it.
    socket.on('error', () => socket.destroy());
  };
  const cut = (): void => open.forEach((socket) => socket.destroy());

  const server = createServer((phone) => {
    track(phone);
    if (!connected) {
      phone.destroy();
      return;
    }
    const app = connect(target.port, target.host);
    track(app);
    phone.on('close', () => app.destroy());
    app.on('close', () => phone.destroy());
    phone.pipe(app).pipe(phone);
  });
  server.listen(0, 'localhost');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://localhost:${port}`,
    lose: async (context) => {
      connected = false;
      cut();
      await context.setOffline(true);
    },
    restore: async (context) => {
      connected = true;
      await context.setOffline(false);
    },
    close: () => {
      cut();
      server.close();
    },
  };
}
