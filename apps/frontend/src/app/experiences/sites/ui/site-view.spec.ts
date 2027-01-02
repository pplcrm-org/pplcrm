import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { SITE_TEMPLATES, defaultSiteContent, siteAccent, type PublicSite, type SiteTemplate } from '@common';
import { SITE_TEMPLATE_INFO } from '@common';

import { DRAFT_ADDRESS } from '../site-editor-model';
import { SiteView } from './site-view';

const EVENTS = {
  orgName: 'Riverside',
  timeZone: 'America/Toronto',
  events: [
    {
      slug: 'town hall',
      name: 'Town hall',
      description: 'Bring your questions.',
      location_address: '14 Mill Lane',
      start_time: '2027-03-06T23:30:00.000Z',
      end_time: '2027-03-07T01:00:00.000Z',
    },
  ],
};
const SHIFTS = {
  orgName: 'Riverside',
  timeZone: 'America/Toronto',
  events: [
    {
      slug: 'door-knock',
      name: 'Door knocking',
      description: null,
      location_address: null,
      start_time: '2027-03-08T15:00:00.000Z',
      end_time: '2027-03-08T17:00:00.000Z',
    },
  ],
};
const FORM = {
  status: 'open',
  orgName: 'Riverside',
  form: {
    id: 'form-1',
    name: 'Plan a visit',
    description: null,
    submit_label: 'Send',
    thanks_title: 'Thanks!',
    thanks_body: 'Done.',
    redirect_url: null,
    fields: [{ key: 'email', label: 'Email', type: 'text', on: true, required: true }],
  },
};

function site(template: SiteTemplate, over: Partial<PublicSite> = {}): PublicSite {
  return {
    orgName: 'Riverside',
    tenantSlug: 'riverside',
    template,
    accent: siteAccent(template, null),
    content: { ...defaultSiteContent(template), headline: 'A headline of our own' },
    mainFormSlug: 'visit',
    updatesFormSlug: null,
    donationSlug: 'give',
    showEvents: true,
    showShifts: true,
    canonicalUrl: 'https://riverside.pplforms.com/',
    ...over,
  };
}

@Component({
  imports: [SiteView],
  template: `<pc-site-view [site]="shown()" [preview]="preview()" />`,
})
class Host {
  public readonly shown = signal(site('church'));
  public readonly preview = signal(false);
}

describe('an organization’s website', () => {
  let fixture: ComponentFixture<Host>;
  let root: HTMLElement;
  let asked: string[];
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    asked = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      const body = url.includes('/api/event-pages/org') ? EVENTS : url.includes('/api/events/org') ? SHIFTS : FORM;
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    }) as unknown as typeof fetch;
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (): null => null } } } }],
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function show(shown: PublicSite, preview = false): Promise<void> {
    fixture = TestBed.createComponent(Host);
    fixture.componentInstance.shown.set(shown);
    fixture.componentInstance.preview.set(preview);
    await settle();
    root = fixture.nativeElement;
  }

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  }

  const link = (text: string): HTMLAnchorElement | undefined =>
    Array.from(root.querySelectorAll('a')).find((a) => a.textContent?.trim() === text);

  it.each(SITE_TEMPLATES)(
    'shows the %s template in its colour, with the organization’s text and live lists',
    async (template) => {
      await show(site(template));

      const page = root.querySelector<HTMLElement>('.pc-site');
      expect(page?.dataset['site']).toBe(template);
      expect(page?.style.getPropertyValue('--site-accent')).toBe(siteAccent(template, null));
      // Every colour of the scheme is set, not only the main one.
      for (const [name, value] of Object.entries(SITE_TEMPLATE_INFO[template].schemes[0]?.colours ?? {})) {
        expect(page?.style.getPropertyValue(`--site-${name}`)).toBe(value);
      }
      expect(root.textContent).toContain('A headline of our own');
      // The event template names the event under a headline of the site's own.
      expect(root.textContent).toContain('Town hall');
      expect(root.textContent).toContain('Door knocking');
      // The form is the live one, asked for by the organization's subdomain.
      expect(root.querySelector('form[aria-label="Plan a visit"]')).not.toBeNull();
      expect(asked.some((url) => url.endsWith('/api/forms/f/visit?t=riverside'))).toBe(true);
      expect(root.textContent).toContain('Powered by pplCRM');
    },
  );

  it('community: leads each thing a visitor can do to its place on the page, and leaves out what is off', async () => {
    await show(site('community'));
    const doors = (): (string | null)[] =>
      Array.from(root.querySelectorAll('.site-door')).map((door) => door.getAttribute('href'));
    expect(doors()).toEqual(['#help', '#volunteer', '#give']);
    for (const place of doors()) expect(root.querySelector(place ?? '')).not.toBeNull();

    await show(site('community', { mainFormSlug: null, showShifts: false }));
    expect(doors()).toEqual(['#give']);
    await show(site('community', { mainFormSlug: null, showShifts: false, donationSlug: null }));
    expect(root.querySelector('.site-doors')).toBeNull();
  });

  it('issue: shows what someone said with who said it, and no empty band without it', async () => {
    const said = { quote: 'I learned to read there.', quote_by: 'Farah N.' };
    await show(site('issue', { content: { ...defaultSiteContent('issue'), ...said } }));
    expect(root.querySelector('blockquote')?.textContent).toBe('I learned to read there.');
    expect(root.querySelector('figcaption')?.textContent).toBe('Farah N.');
    // The day of each date stands large, with its month under it.
    expect(root.querySelector('.site-day')?.textContent).toBe('6');
    expect(root.querySelector('.site-day-month')?.textContent).toBe('March');

    await show(site('issue'));
    expect(root.querySelector('blockquote')).toBeNull();
    expect(root.querySelector('.site-voice')).toBeNull();
  });

  it('event: is about the next published event, in the organization’s time zone', async () => {
    await show(site('event', { content: { ...defaultSiteContent('event'), directions: 'Bus 4 stops outside.' } }));
    // 23:30 UTC on 6 March is still Saturday the 6th in Toronto.
    expect(root.querySelector('.site-date-number')?.textContent).toBe('6');
    expect(root.querySelector('.site-date-line')?.textContent).toBe('Saturday, March');
    // Without a headline of its own, the page is named after the event.
    expect(root.querySelector('h1')?.textContent).toBe('Town hall');
    expect(root.querySelector('.site-event-link a')?.getAttribute('href')).toMatch(/\/e\/town%20hall$/);
    expect(root.querySelector('#where')?.textContent).toContain('Bus 4 stops outside.');
    // The only event is at the top, so there are no more dates to list.
    expect(root.querySelector('#events')).toBeNull();
  });

  it('event: has no date without an upcoming event, and says so only in the editor', async () => {
    await show(site('event', { showEvents: false }));
    expect(root.querySelector('.site-date')).toBeNull();
    expect(root.querySelector('h1')?.textContent).toBe('A headline of our own');
    expect(root.textContent).not.toContain('The date of your next published event shows here.');

    await show(site('event', { showEvents: false }), true);
    expect(root.textContent).toContain('The date of your next published event shows here.');
  });

  it('shows each time in the organization’s time zone and links each row to its own page', async () => {
    await show(site('church'));
    // 23:30 UTC on 6 March is 6:30 in the evening in Toronto, still the 6th.
    expect(root.textContent).toContain('Sat, Mar 6, 6:30 PM');
    const hrefs = Array.from(root.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((href) => href.endsWith('/e/town%20hall'))).toBe(true);
    expect(hrefs.some((href) => href.endsWith('/v/door-knock'))).toBe(true);
  });

  it('asks for the lists by the organization’s subdomain', async () => {
    await show(site('office'));
    expect(asked.some((url) => url.endsWith('/api/event-pages/org?t=riverside'))).toBe(true);
    expect(asked.some((url) => url.endsWith('/api/events/org?t=riverside'))).toBe(true);
  });

  it('does not ask for a list that is switched off, and leaves its section out', async () => {
    await show(site('campaign', { showEvents: false, showShifts: false }));
    expect(asked.some((url) => url.includes('/org'))).toBe(false);
    expect(root.textContent).not.toContain('Town hall');
    expect(root.textContent).not.toContain('Door knocking');
  });

  it('leaves a list out when it cannot be read', async () => {
    globalThis.fetch = vi.fn((input: RequestInfo | URL) =>
      String(input).includes('/org')
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(FORM) }),
    ) as unknown as typeof fetch;
    await show(site('church'));
    expect(root.textContent).toContain('A headline of our own');
    expect(root.textContent).not.toContain('Town hall');
  });

  it('links the giving section to the donation page, and leaves it out without one', async () => {
    await show(site('church'));
    expect(link('Give now')?.getAttribute('href')).toContain('give');

    await show(site('church', { donationSlug: null }));
    expect(link('Give now')).toBeUndefined();
  });

  it('leaves the form section out when the site has no published form', async () => {
    await show(site('office', { mainFormSlug: null }));
    expect(root.querySelector('form')).toBeNull();
    expect(asked.some((url) => url.includes('/api/forms/f/'))).toBe(false);
  });

  it('in the full preview, is the page a visitor sees, but sends nothing', async () => {
    @Component({ imports: [SiteView], template: `<pc-site-view [site]="shown" [inert]="true" />` })
    class Full {
      public readonly shown = site('church', { updatesFormSlug: null });
    }
    const full = TestBed.createComponent(Full);
    for (let pass = 0; pass < 3; pass += 1) {
      full.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    full.detectChanges();
    const page: HTMLElement = full.nativeElement;
    expect(page.querySelector('.site-in-preview')).toBeNull();
    expect(page.textContent).not.toContain('Your picture shows here.');
    expect(page.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled).toBe(true);
    expect(page.textContent).toContain('This is a preview. Nothing is sent from here.');
  });

  it('in the editor, sends nothing from the form and says where an empty part goes', async () => {
    await show(site('church', { mainFormSlug: null, updatesFormSlug: null }), true);
    expect(root.querySelector('.site-in-preview')).not.toBeNull();
    expect(root.textContent).toContain('Your picture shows here.');
    // A form that was taken off is gone, with its heading.
    expect(root.textContent).not.toContain('Plan a visit');

    await show(site('church', { mainFormSlug: DRAFT_ADDRESS }), true);
    expect(root.textContent).toContain('The form you chose shows here once you publish it in Forms.');
    await show(site('church', { mainFormSlug: DRAFT_ADDRESS }));
    expect(root.textContent).not.toContain('The form you chose shows here');
    expect(root.textContent).not.toContain('Plan a visit');

    await show(site('church'), true);
    const send = root.querySelector<HTMLButtonElement>('form[aria-label="Plan a visit"] button[type="submit"]');
    expect(send?.disabled).toBe(true);
    expect(root.textContent).toContain('This is a preview. Nothing is sent from here.');
  });
});
