import type { PublicSubmissionRepo } from '../repositories/public-submission.repo';
import type { WebFormsRepo } from '../repositories/web-forms.repo';

/** The repositories every web-forms service works with; the controller builds one set. */
export interface WebFormsDeps {
  repo: WebFormsRepo;
  submissionRepo: PublicSubmissionRepo;
}

/** Base of the web-forms services: holds the shared dependencies under the names the code uses. */
export abstract class WebFormsService {
  protected readonly submissionRepo: PublicSubmissionRepo;
  private readonly repo: WebFormsRepo;

  constructor(deps: WebFormsDeps) {
    this.repo = deps.repo;
    this.submissionRepo = deps.submissionRepo;
  }

  protected getRepo(): WebFormsRepo {
    return this.repo;
  }
}
