import { TestBed } from '@angular/core/testing';
import { FEATURE_MATRIX, PLANS_BY_KEY, planAllowsFeature } from '@common';

import { SeparateTools } from './separate-tools';
import { FEATURE_ROWS, PRICE_ROWS, SUBSCRIBERS_ONLY } from './separate-tools-content';

describe('SeparateTools', () => {
  it('charges pplCRM by subscribers and the other tools by contacts', () => {
    expect(
      PRICE_ROWS.map((row) => [row.contacts, row.subscribers, row.pplcrm, row.campaign.total, row.office.total]),
    ).toEqual([
      [2_500, 1_000, 89, 159, 150],
      [10_000, 2_500, 119, 334, 225],
      [40_000, 7_000, 179, 709, 500],
    ]);
  });

  it('works out the lower price of keeping only the subscribers in Mailchimp', () => {
    expect(SUBSCRIBERS_ONLY).toEqual({ campaign: 434, office: 225 });
  });

  it('claims for Movement only what the plan includes', () => {
    expect(planAllowsFeature('movement', 'inbox')).toBe(true);
    expect(planAllowsFeature('movement', 'canvassing')).toBe(true);
    expect(planAllowsFeature('movement', 'automations')).toBe(true);
    expect(PLANS_BY_KEY.movement.seats).toBeNull();
    const emails = FEATURE_MATRIX.flatMap((group) => group.rows).find((row) => row.label === 'Emails / month');
    const stated = FEATURE_ROWS.find((row) => row.label === 'Emails per month')?.pplcrm;
    expect(stated?.split('×')[0]).toBe(String(emails?.values.movement).split('×')[0]);
  });

  it('shows the totals, the lower price, the date and a link to each price page', async () => {
    const fixture = TestBed.createComponent(SeparateTools);
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;

    expect(element.textContent).toContain('$709');
    expect(element.textContent).toContain('$410 + $299');
    expect(element.textContent).toContain('$434');
    expect(element.textContent).toContain('30 December 2026');
    expect(element.querySelectorAll('a')).toHaveLength(3);
  });
});
