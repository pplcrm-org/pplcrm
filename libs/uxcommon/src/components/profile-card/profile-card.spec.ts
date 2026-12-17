import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Component } from '@angular/core';
import { ProfileCard } from './profile-card';
import { describe, it, expect, beforeEach } from 'vitest';
import { By } from '@angular/platform-browser';

@Component({
  imports: [ProfileCard],
  template: `<pc-profile-card avatarText="AB"><h2 class="name">Ada Byron</h2></pc-profile-card>`,
})
class Host {}

describe('ProfileCard Component', () => {
  let fixture: ComponentFixture<ProfileCard>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ProfileCard, Host],
    }).compileComponents();

    fixture = TestBed.createComponent(ProfileCard);
    fixture.detectChanges();
  });

  it('shows no avatar when no avatar input is given', () => {
    expect(fixture.debugElement.query(By.css('.avatar'))).toBeNull();
    expect(fixture.debugElement.query(By.css('img'))).toBeNull();
    expect(fixture.debugElement.query(By.css('pc-icon'))).toBeNull();
  });

  it('prefers the image over initials and an icon when all three are given', () => {
    fixture.componentRef.setInput('avatarUrl', 'https://example.com/a.png');
    fixture.componentRef.setInput('avatarText', 'JD');
    fixture.componentRef.setInput('iconName', 'home');
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('img'))).toBeTruthy();
    expect(fixture.debugElement.query(By.css('.avatar')).nativeElement.textContent.trim()).toBe('');
    expect(fixture.debugElement.query(By.css('pc-icon'))).toBeNull();
  });

  it('prefers initials over an icon when there is no image', () => {
    fixture.componentRef.setInput('avatarText', 'JD');
    fixture.componentRef.setInput('iconName', 'home');
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('.avatar')).nativeElement.textContent.trim()).toBe('JD');
    expect(fixture.debugElement.query(By.css('pc-icon'))).toBeNull();
  });

  it('renders initials as text, not markup', () => {
    fixture.componentRef.setInput('avatarText', '<i>X</i>');
    fixture.detectChanges();

    const avatar = fixture.debugElement.query(By.css('.avatar')).nativeElement as HTMLElement;
    expect(avatar.textContent?.trim()).toBe('<i>X</i>');
    expect(avatar.querySelector('i')).toBeNull();
  });

  it('shows the image and drops the avatar again when the input is cleared', () => {
    fixture.componentRef.setInput('avatarUrl', 'https://example.com/a.png');
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('img'))).toBeTruthy();

    fixture.componentRef.setInput('avatarUrl', null);
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('.avatar'))).toBeNull();
  });

  it('should render initials when avatarText is provided', () => {
    fixture.componentRef.setInput('avatarText', 'JD');
    fixture.detectChanges();
    const avatarEl = fixture.debugElement.query(By.css('.avatar'));
    expect(avatarEl).toBeTruthy();
    expect(avatarEl.nativeElement.textContent.trim()).toBe('JD');
  });

  it('should render image when avatarUrl is provided', () => {
    fixture.componentRef.setInput('avatarUrl', 'https://example.com/avatar.jpg');
    fixture.detectChanges();
    const imgEl = fixture.debugElement.query(By.css('img'));
    expect(imgEl).toBeTruthy();
    expect(imgEl.nativeElement.getAttribute('src')).toBe('https://example.com/avatar.jpg');
  });

  it('should render icon when iconName is provided', () => {
    fixture.componentRef.setInput('iconName', 'home');
    fixture.detectChanges();
    const iconEl = fixture.debugElement.query(By.css('pc-icon'));
    expect(iconEl).toBeTruthy();
  });

  it('renders projected content inside the card', () => {
    const hostFixture = TestBed.createComponent(Host);
    hostFixture.detectChanges();

    const card = hostFixture.debugElement.query(By.css('pc-profile-card')).nativeElement as HTMLElement;
    expect(card.querySelector('.name')?.textContent).toBe('Ada Byron');
    expect(card.querySelector('.avatar')?.textContent?.trim()).toBe('AB');
  });
});
