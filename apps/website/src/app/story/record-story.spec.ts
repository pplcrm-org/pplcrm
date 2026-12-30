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

  it('keeps donations off the page for offices, which leave them to the campaign', () => {
    const office = AUDIENCE_STORIES.office;
    expect(JSON.stringify([office.record, office.questions])).not.toMatch(/donat|gives|given/i);
  });
});
