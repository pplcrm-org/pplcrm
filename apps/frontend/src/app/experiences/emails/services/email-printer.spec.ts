import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import { EmailPrinter } from './email-printer';
import { EmailImagesStore } from './store/email-images.store';
import { EmailsStore } from './store/emailstore';

describe('EmailPrinter', () => {
  const email = {
    id: '7',
    folder_id: ALL_FOLDERS.INBOX,
    from_email: 'sender@example.com',
    subject: 'Road <b>works</b>',
    is_favourite: false,
    attachment_count: 0,
    status: 'open' as const,
    updated_at: new Date(0),
  };
  const frame = () => document.querySelector('iframe');

  function setup(loadEmailWithHeaders: () => Promise<unknown>) {
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailImagesStore, useValue: { mayShow: () => false } },
        {
          provide: EmailsStore,
          useValue: {
            getEmailBodyById: () => signal(undefined),
            loadEmailWithHeaders,
          },
        },
      ],
    });
    return TestBed.inject(EmailPrinter);
  }

  afterEach(() => {
    vi.restoreAllMocks();
    frame()?.remove();
  });

  it('prints only the message with its details, in a frame that cannot run scripts', async () => {
    const printer = setup(() =>
      Promise.resolve({
        body: '<p>Hello</p><img src="https://tracker.example/a.png">',
        header: { email: { to_list: [{ email: 'a@example.com' }, { email: 'b@example.com' }] } },
      }),
    );
    const print = vi.fn();
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue({
      print,
      addEventListener: vi.fn(),
    } as unknown as Window);
    await printer.print(email);
    const element = frame();
    expect(element?.getAttribute('sandbox')).toBe('allow-same-origin allow-modals');
    const html = element?.srcdoc ?? '';
    expect(html).toContain('Road &lt;b&gt;works&lt;/b&gt;');
    expect(html).toContain('To: a@example.com, b@example.com');
    expect(html).toContain('Hello');
    expect(html).not.toContain('tracker.example');

    expect(print).toHaveBeenCalledTimes(1);
  });

  it('rejects when the message cannot be loaded', async () => {
    const printer = setup(() => Promise.reject(new Error('offline')));
    await expect(printer.print(email)).rejects.toThrow('offline');
    expect(frame()).toBeNull();
  });
});
