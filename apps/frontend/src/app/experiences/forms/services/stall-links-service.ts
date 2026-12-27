import { Service } from '@angular/core';

import type { StallLinkRow, StallReviewRow } from '@common';

import { TRPCService } from '../../../services/api/trpc-service';

/** The page that calls shows a failure in its own words. */
const QUIET = { context: { skipErrorHandler: true } };

/**
 * Staff side of sign-up sheet mode: the links that open one published form on a volunteer's tablet,
 * and the entries from a tablet that wait for a person to decide.
 */
@Service()
export class StallLinksService extends TRPCService<'stall_links'> {
  public forForm(formId: string): Promise<StallLinkRow[]> {
    return this.api.stallLinks.forForm.query({ form_id: formId }, QUIET);
  }

  public create(formId: string, label: string | null): Promise<StallLinkRow> {
    return this.api.stallLinks.create.mutate({ form_id: formId, label }, QUIET);
  }

  /** Turns the link off. Tablets stop taking new entries when they next reach the server. */
  public revoke(id: string): Promise<void> {
    return this.api.stallLinks.revoke.mutate({ id }, QUIET);
  }

  public reviewList(formId: string): Promise<StallReviewRow[]> {
    return this.api.stallLinks.reviewList.query({ form_id: formId }, QUIET);
  }

  /** Makes the entry a form response, with the answers as corrected. */
  public acceptReview(id: string, answers: Record<string, string>): Promise<void> {
    return this.api.stallLinks.acceptReview.mutate({ id, answers }, QUIET);
  }

  public discardReview(id: string): Promise<void> {
    return this.api.stallLinks.discardReview.mutate({ id }, QUIET);
  }

  /** Entries the tablets of one volunteer last said they hold. */
  public waitingForVolunteer(volunteerId: string): Promise<number> {
    return this.api.stallLinks.waitingForVolunteer.query({ volunteer_id: volunteerId }, QUIET);
  }
}
