import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { PersonMap } from './person-map';
import { AUDIENCE_STORIES, HOME_STORY } from './stories';

describe('PersonMap', () => {
  for (const [page, story] of Object.entries({ home: HOME_STORY, ...AUDIENCE_STORIES })) {
    it('shows the part of the record that belongs to the chosen role: ' + page, () => {
      TestBed.configureTestingModule({ imports: [PersonMap], providers: [provideRouter([])] });
      const fixture = TestBed.createComponent(PersonMap);
      fixture.componentRef.setInput('story', story.person);
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement;
      const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
      const headings = buttons.map((button) => {
        button.click();
        fixture.detectChanges();
        expect(buttons.filter((other) => other.getAttribute('aria-pressed') === 'true')).toEqual([button]);
        expect(host.querySelector('[aria-live] pc-story-art')?.childElementCount).toBe(1);
        return host.querySelector('[aria-live] h3')?.textContent;
      });
      expect(headings).toEqual(story.person.roles.map((role) => role.heading));
    });
  }
});
