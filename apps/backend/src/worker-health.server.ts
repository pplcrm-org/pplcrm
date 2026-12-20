import fastify from 'fastify';

import { healthRoutes } from './app/health-routes';
import { requestLogging } from './app/lib/request-logging';
import { env } from './env';

/** Answers the container's health probes in a process that runs background jobs and no API. */
export class WorkerHealthServer {
  private readonly server = fastify(requestLogging());

  constructor() {
    this.server.register(healthRoutes);
  }

  public async close(): Promise<void> {
    await this.server.close();
  }

  public async serve(): Promise<void> {
    try {
      await this.server.listen({ port: env.port, host: env.host });
    } catch (err) {
      this.server.log.error(err);
      process.exit(1);
    }
  }
}
