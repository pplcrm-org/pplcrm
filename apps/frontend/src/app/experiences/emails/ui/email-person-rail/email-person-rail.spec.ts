import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailPersonRail } from './email-person-rail';

// F5:REC-6: the People page stays in memory and loads again only when it is told to.
describe('EmailPersonRail: adding the sender to People', () => {
  const persons = { add: vi.fn(), triggerRefresh: vi.fn() };

  const addSender = async (): Promise<void> => {
    TestBed.configureTestingModule({
      imports: [EmailPersonRail],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: persons },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: EmailsStore, useValue: { getEmailHeaderById: () => signal(null), refreshEmailHeader: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(EmailPersonRail, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(EmailPersonRail);
    fixture.componentRef.setInput('email', { id: '1', from_email: 'mia@example.com' } as EmailType);
    await fixture.componentInstance['addToContacts']();
  };

  beforeEach(() => vi.resetAllMocks());

  it('reloads the People page', async () => {
    await addSender();
    expect(persons.triggerRefresh).toHaveBeenCalledTimes(1);
  });

  it('control: does not when the person was not added', async () => {
    persons.add.mockRejectedValue(new Error('refused'));
    await addSender();
    expect(persons.triggerRefresh).not.toHaveBeenCalled();
  });
});
