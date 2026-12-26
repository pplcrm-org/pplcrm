import type { RouterInputs } from './trpc-types';
import { Service } from '@angular/core';
import { TRPCService } from './trpc-service';

@Service()
export class VolunteerService extends TRPCService {
  public getAll(options?: RouterInputs['volunteer']['getAll']) {
    return this.api.volunteer.getAll.query(options);
  }

  public getById(id: string) {
    return this.api.volunteer.getById.query(id);
  }

  public add(row: RouterInputs['volunteer']['add']) {
    return this.api.volunteer.add.mutate(row);
  }

  public update(id: string, data: RouterInputs['volunteer']['update']['data']) {
    return this.api.volunteer.update.mutate({ id, data });
  }

  public delete(id: string) {
    return this.api.volunteer.delete.mutate(id);
  }

  public getShiftsForEvent(eventId: string, context?: { skipErrorHandler: boolean }) {
    return this.api.volunteer.getShiftsForEvent.query(eventId, context && { context });
  }

  public signupVolunteer(
    payload: {
      event_id: string;
      person_id: string;
      status?: 'signed_up' | 'attended' | 'no_show' | 'cancelled';
      hours_worked?: number | null;
      notes?: string | null;
    },
    context?: { skipErrorHandler: boolean },
  ) {
    return this.api.volunteer.signupVolunteer.mutate(payload, { context });
  }

  public updateShift(
    id: string,
    data: {
      status?: 'signed_up' | 'attended' | 'no_show' | 'cancelled';
      hours_worked?: number | null;
      notes?: string | null;
    },
    context?: { skipErrorHandler: boolean },
  ) {
    return this.api.volunteer.updateShift.mutate({ id, data }, { context });
  }

  public deleteShift(id: string, context?: { skipErrorHandler: boolean }) {
    return this.api.volunteer.deleteShift.mutate(id, { context });
  }

  public getHistoryForPerson(personId: string, context?: { skipErrorHandler: boolean }) {
    return this.api.volunteer.getHistoryForPerson.query(personId, context ? { context } : undefined);
  }

  public getVolunteerStats(personId: string) {
    return this.api.volunteer.getVolunteerStats.query(personId);
  }
}
