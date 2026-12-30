import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { type AvatarStatus, UserAvatarComponent, avatarStatusOf, avatarToneClass, initialsOf } from './user-avatar';

describe('initialsOf', () => {
  it.each([
    ['Jane A. Smith', 'JS'],
    ['Cher', 'C'],
    ['  ', '?'],
    [null, '?'],
  ])('gives %s the initials %s', (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });
});

describe('avatarToneClass', () => {
  it('gives a person one colour, with or without the middle name', () => {
    expect(avatarToneClass('Jane Anne Smith')).toBe(avatarToneClass('jane  smith'));
  });

  it('uses all six colours', () => {
    const names = Array.from({ length: 200 }, (_, i) => `Person${i} Example`);
    expect(new Set(names.map(avatarToneClass)).size).toBe(6);
  });

  it('gives a record with no name the plain circle', () => {
    expect(avatarToneClass(' ')).toContain('bg-primary/15');
  });
});

describe('avatarStatusOf', () => {
  it.each([
    [{ do_not_contact: true, volunteer_status: 'active', staff_status: 'active' }, 'do-not-contact'],
    [{ do_not_contact: false, volunteer_status: 'active', staff_status: 'active' }, 'volunteer'],
    [{ volunteer_status: 'former', staff_status: 'active' }, 'staff'],
    [{ volunteer_status: 'former', staff_status: 'former' }, null],
    [{}, null],
    [null, null],
  ])('reads %o as %s', (person, status) => {
    expect(avatarStatusOf(person)).toBe(status);
  });
});

describe('UserAvatarComponent', () => {
  function render(status: AvatarStatus | null): HTMLElement {
    const fixture = TestBed.createComponent(UserAvatarComponent);
    fixture.componentRef.setInput('name', 'Jane Smith');
    fixture.componentRef.setInput('status', status);
    fixture.componentRef.setInput('besideName', true);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('names the badge for a screen reader and skips the initials', () => {
    const el = render('do-not-contact');
    expect(el.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Do not contact');
    expect(el.querySelector('[role="img"] rect')).not.toBeNull();
    expect(el.querySelector('.rounded-full')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('draws no badge without a status', () => {
    expect(render(null).querySelector('[role="img"]')).toBeNull();
  });
});
