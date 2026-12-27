import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import type { PublicEventKind } from './public-event-fields';
import { EventRenderComponent, type PublicEventPreview } from './event-render';

const preview: PublicEventPreview = {
  name: 'Town Hall',
  description: '',
  when: 'Tuesday, January 5, 2027 · 1:00 PM – 3:00 PM EST',
  location: '',
  capacity: null,
  remaining: null,
  contactEmail: '',
  contactPhone: '',
  isPast: false,
  isPrivate: false,
  tickets: [{ name: 'General admission', description: '', price: 'Free' }],
  fields: ['mobile:required'],
};

async function render(kind: PublicEventKind): Promise<HTMLElement> {
  const fixture = TestBed.createComponent(EventRenderComponent);
  fixture.componentRef.setInput('kind', kind);
  fixture.componentRef.setInput('orgName', 'Friends of the Park');
  fixture.componentRef.setInput('preview', preview);
  fixture.detectChanges();
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('EventRenderComponent', () => {
  it('shows the name, the tickets and the collected fields, with nothing disabled', async () => {
    const page = await render('event');

    expect(page.textContent).toContain('Town Hall');
    expect(page.textContent).toContain('General admission');
    expect(page.textContent).toContain('Phone number');
    expect(page.textContent).toContain('Confirm RSVP');
    expect(page.querySelector('[disabled]')).toBeNull();
    expect(page.querySelector('input')?.closest('[inert]')).not.toBeNull();
  });

  it('shows no tickets for a volunteer shift', async () => {
    const page = await render('volunteer');

    expect(page.textContent).not.toContain('General admission');
    expect(page.textContent).toContain('Sign up to volunteer');
  });
});
