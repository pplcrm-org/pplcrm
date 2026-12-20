import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { NewslettersController } from '../controller';
import type { NewsletterEventsRepo } from '../repositories/newsletter-events.repo';
import type { NewslettersRepo } from '../repositories/newsletters.repo';

/** The controller methods the services call back into, so the controller's own guards still apply. */
export type NewsletterHost = Pick<NewslettersController, 'getOneById' | 'add' | 'update'>;

/** The repositories and controller every newsletter service works with; the controller builds one set. */
export interface NewsletterDeps {
  repo: NewslettersRepo;
  eventsRepo: NewsletterEventsRepo;
  userActivity: UserActivityRepo;
  host: NewsletterHost;
}

/** Base of the newsletter services: holds the shared dependencies under the names the code uses. */
export abstract class NewsletterService {
  protected readonly eventsRepo: NewsletterEventsRepo;
  protected readonly userActivity: UserActivityRepo;
  private readonly repo: NewslettersRepo;
  private readonly host: NewsletterHost;

  constructor(deps: NewsletterDeps) {
    this.repo = deps.repo;
    this.eventsRepo = deps.eventsRepo;
    this.userActivity = deps.userActivity;
    this.host = deps.host;
  }

  protected getRepo(): NewslettersRepo {
    return this.repo;
  }

  protected getOneById(...args: Parameters<NewsletterHost['getOneById']>): ReturnType<NewsletterHost['getOneById']> {
    return this.host.getOneById(...args);
  }

  protected add(...args: Parameters<NewsletterHost['add']>): ReturnType<NewsletterHost['add']> {
    return this.host.add(...args);
  }

  protected update(...args: Parameters<NewsletterHost['update']>): ReturnType<NewsletterHost['update']> {
    return this.host.update(...args);
  }
}
