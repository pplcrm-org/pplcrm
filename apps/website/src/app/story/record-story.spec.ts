import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { RecordStory } from './record-story';
import { AUDIENCE_STORIES, HOME_STORY } from './stories';

describe('RecordStory', () => {
  for (const [page, story] of Object.entries({ home: HOME_STORY, ...AUDIENCE_STORIES })) {
    it('tells the whole year without a click: ' + page, () => {
      TestBed.configureTestingModule({ imports: [RecordStory], providers: [provideRouter([])] });
      const fixture = TestBed.createComponent(RecordStory);
      fixture.componentRef.setInput('story', story.record);
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement;
      const textOf = (selector: string): (string | undefined)[] =>
        Array.from(host.querySelectorAll(selector), (element) => element.textContent?.trim());
      expect(textOf('ol h3')).toEqual(story.record.steps.map((step) => step.event));
      expect(textOf('.tie')).toEqual(story.record.steps.map((step) => step.label));
    });
  }

  it.each(Object.entries(AUDIENCE_STORIES))(
    'tells %s about its own work, in months that follow each other',
    (_page, story) => {
      const months = 'January February March April May June July August September October November December'.split(' ');
      const order = story.record.steps.map((step) => months.indexOf(step.when));
      expect(order).toEqual([...new Set(order)].sort((a, b) => a - b));
      expect(order).not.toContain(-1);
    },
  );

  it('keeps door knocking off the pages of organizations that have it switched off', () => {
    for (const story of [AUDIENCE_STORIES.nonprofit, AUDIENCE_STORIES.church]) {
      expect(JSON.stringify([story.record, story.questions])).not.toMatch(/door knock|canvass/i);
      expect(story.bands).not.toContain('field');
    }
  });

  it('keeps donations off the page for offices, which leave them to the campaign', () => {
    const office = AUDIENCE_STORIES.office;
    expect(JSON.stringify([office.record, office.questions, office.features.intro])).not.toMatch(/donat|gives|given/i);
    expect(office.features.without).toContain('/features/fundraising');
  });
});
