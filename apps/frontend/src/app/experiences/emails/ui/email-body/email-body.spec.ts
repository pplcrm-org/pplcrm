import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '@frontend/auth/auth-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { EmailsService } from '../../services/emails-service';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailBody } from './email-body';

const REMOTE_IMAGE = '<p>Hello</p><img src="https://tracker.example/a.png">';

describe('EmailBody', () => {
  let fixture: ComponentFixture<EmailBody>;
  const body = signal<string | undefined>(undefined);
  const header = signal<unknown>(null);
  const alerts = { showError: vi.fn() };
  const service = { getImageSenders: vi.fn(), setAlwaysShowImages: vi.fn() };

  const email = (overrides: Partial<EmailType> = {}): EmailType => ({
    id: '7',
    folder_id: ALL_FOLDERS.INBOX,
    from_email: 'Sender@Example.com',
    is_favourite: false,
    attachment_count: 0,
    status: 'open',
    updated_at: new Date(0),
    ...overrides,
  });
  const element = (): HTMLElement => fixture.nativeElement;
  const frame = (): HTMLIFrameElement | null => element().querySelector('iframe');
  const button = (label: string): HTMLButtonElement | undefined =>
    [...element().querySelectorAll('button')].find((b) => b.textContent?.includes(label));

  async function render(html: string | undefined, value = email(), senders: string[] = []): Promise<void> {
    service.getImageSenders.mockResolvedValue(senders);
    body.set(html);
    fixture = TestBed.createComponent(EmailBody);
    fixture.componentRef.setInput('email', value);
    await fixture.whenStable();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    header.set(null);
    TestBed.configureTestingModule({
      imports: [EmailBody],
      providers: [
        provideTanStackQuery(() => new QueryClient({ defaultOptions: { queries: { retry: false } } })),
        { provide: AlertService, useValue: alerts },
        { provide: AuthService, useValue: { getUserSignal: () => signal({ id: '1' }) } },
        { provide: EmailsService, useValue: service },
        {
          provide: EmailsStore,
          useValue: {
            getEmailBodyById: () => body,
            getEmailHeaderById: () => header,
            loadEmailWithHeaders: vi.fn().mockResolvedValue(null),
          },
        },
      ],
    });
  });

  it('shows the message in a named, focusable frame that cannot run scripts or reach the app', async () => {
    await render(REMOTE_IMAGE);
    expect(frame()?.getAttribute('sandbox')?.split(' ').sort()).toEqual([
      'allow-popups',
      'allow-popups-to-escape-sandbox',
    ]);
    expect(frame()?.title).toBe('Email message');
    expect(frame()?.getAttribute('tabindex')).toBe('0');
    expect(frame()?.srcdoc).toContain('Hello');
    // The message itself never enters the app's own page.
    expect(element().querySelector('img')).toBeNull();
  });

  // inbox-edge-1: a file the sender marked "inline" that the message does not show was listed nowhere.
  describe('the attachment list', () => {
    const attachment = (filename: string, cid: string | null, is_inline = true) => ({
      id: filename,
      filename,
      cid,
      is_inline,
      size_bytes: 10,
    });
    const listed = () => ['form.pdf', 'logo.png'].filter((name) => element().textContent?.includes(name));
    const attach = (cid: string | null) =>
      header.set({ attachments: [attachment('form.pdf', null), attachment('logo.png', cid)] });

    it.each([
      ['a signed address', '7/attachments/cid/Logo%40x%261?st=abc', ALL_FOLDERS.INBOX],
      ['a stored address', '7/attachments/cid/logo@x&amp;1', ALL_FOLDERS.INBOX],
      ['the original reference, in spam', 'cid:logo@x&amp;1', ALL_FOLDERS.SPAM],
    ])('leaves out only an inline file that the body shows by %s', async (_how, src, folder_id) => {
      attach('logo@x&1');
      await render(`<p>Hi</p><img src="${src}">`, email({ folder_id }));
      expect(listed()).toEqual(['form.pdf']);
    });

    it('lists an inline file whose id the body does not use, also when it uses a longer one', async () => {
      attach('logo');
      await render('<img src="7/attachments/cid/logo2?st=abc">');
      expect(listed()).toEqual(['form.pdf', 'logo.png']);
    });

    it('leaves inline files out until the body has loaded', async () => {
      attach('logo');
      await render(undefined);
      expect(listed()).toEqual([]);
    });
  });

  it('shows no frame until the body has loaded', async () => {
    await render(undefined);
    expect(frame()).toBeNull();
  });

  it('blocks remote images until the user asks, then shows them for that email only', async () => {
    await render(REMOTE_IMAGE);
    expect(frame()?.srcdoc).not.toContain('tracker.example');
    button('Show images')?.click();
    await fixture.whenStable();
    expect(frame()?.srcdoc).toContain('tracker.example');
    expect(service.setAlwaysShowImages).not.toHaveBeenCalled();

    fixture.componentRef.setInput('email', email({ id: '8' }));
    await fixture.whenStable();
    expect(frame()?.srcdoc).not.toContain('tracker.example');
  });

  it('keeps the same frame, and so the reader’s place, when the email is marked read', async () => {
    await render(REMOTE_IMAGE);
    const before = frame();
    fixture.componentRef.setInput('email', email({ is_read: true }));
    await fixture.whenStable();
    expect(frame()).toBe(before);
  });

  it('offers nothing when the message has no remote images', async () => {
    await render('<p>Hello</p>');
    expect(element().querySelector('button')).toBeNull();
  });

  it('remembers a sender, and can forget the sender again', async () => {
    await render(REMOTE_IMAGE);
    service.setAlwaysShowImages.mockResolvedValue({ sender_email: 'sender@example.com', show: true });
    service.getImageSenders.mockResolvedValue(['sender@example.com']);
    button('Always show from')?.click();
    await vi.waitFor(() => expect(button('Stop always showing')?.disabled).toBe(false));
    expect(service.setAlwaysShowImages).toHaveBeenCalledWith('7', true);
    expect(frame()?.srcdoc).toContain('tracker.example');

    service.setAlwaysShowImages.mockResolvedValue({ sender_email: 'sender@example.com', show: false });
    service.getImageSenders.mockResolvedValue([]);
    button('Stop always showing')?.click();
    await vi.waitFor(() => expect(button('Show images')).toBeDefined());
    expect(service.setAlwaysShowImages).toHaveBeenLastCalledWith('7', false);
    expect(frame()?.srcdoc).not.toContain('tracker.example');
  });

  it('loads images at once for a remembered sender, matched without regard to case', async () => {
    await render(REMOTE_IMAGE, email(), ['sender@example.com']);
    await vi.waitFor(() => expect(frame()?.srcdoc).toContain('tracker.example'));
  });

  it('keeps images blocked, and says so, when the choice cannot be saved', async () => {
    await render(REMOTE_IMAGE);
    service.setAlwaysShowImages.mockRejectedValue(new Error('no'));
    button('Always show from')?.click();
    await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalled());
    expect(frame()?.srcdoc).not.toContain('tracker.example');
  });

  it('keeps images blocked in spam, also for a remembered sender', async () => {
    await render(REMOTE_IMAGE, email({ folder_id: ALL_FOLDERS.SPAM }), ['sender@example.com']);
    await vi.waitFor(() => expect(service.getImageSenders).toHaveBeenCalled());
    await fixture.whenStable();
    expect(frame()?.srcdoc).not.toContain('tracker.example');
    expect(button('Show images')).toBeUndefined();
  });
});
