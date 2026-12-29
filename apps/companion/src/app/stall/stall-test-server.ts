import { vi } from 'vitest';

import type { StallAck, StallConfig, StallUploadType } from '@common/companion';

/** Test double for the server side of sign-up sheet mode. Used by the stall specs only. */

export const STALL_CODE = 'MARKET42';
export const STALL_SESSION = 'device-session-one';

export function stallConfig(over: Partial<StallConfig> = {}): StallConfig {
  return {
    link: 'open',
    org_name: 'Riverton Votes',
    form: {
      name: 'Market sign-up',
      description: 'Stay in touch with the campaign.',
      submit_label: 'Sign me up',
      thanks_title: 'Thanks for signing up!',
      thanks_body: 'We will be in touch.',
      fields: [
        { key: 'full_name', label: 'Full name', type: 'text', on: true, required: true },
        { key: 'email', label: 'Email', type: 'text', on: true, required: true },
        { key: 'mobile', label: 'Mobile', type: 'text', on: true, required: false },
      ],
    },
    ...over,
  };
}

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

/**
 * Saves each entry id once, like the real ledger, and can be made to fail in the ways a stall meets:
 * no connection, an answer that is lost on the way back, a refusal.
 */
export class StallServer {
  /** Every upload request as it arrived. */
  public readonly uploads: (StallUploadType & { session: string | null; code: string })[] = [];
  /** Entry ids the server holds, each once. */
  public readonly saved: string[] = [];
  public config = stallConfig();
  /** 'down' = no connection, 'lose-answer' = saves but the answer never arrives, a number = that status. */
  public state: 'up' | 'down' | 'lose-answer' | number = 'up';
  /** What the server answers for an entry it has not seen, by the email typed. */
  public answerFor: (email: string) => StallAck['status'] = () => 'accepted';
  /**
   * The status with which the server refuses a whole request that holds an entry with this email, as
   * a server does that cannot read one entry (400) or finds the request too large (413). Null: it reads it.
   */
  public unreadable: (email: string) => number | null = () => null;
  /** The reason the server gives with a `refused` answer, when the entry itself is at fault. */
  public refusalReason: string | null = null;

  public readonly fetch = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
    if (!String(url).startsWith('/api/')) {
      return Promise.resolve({ ok: true, text: () => Promise.resolve('<svg></svg>') } as unknown as Response);
    }
    if (this.state === 'down') return Promise.reject(new TypeError('no connection'));
    if (typeof this.state === 'number') return Promise.resolve(json({ error: 'No.' }, this.state));
    if (init?.method === 'POST') return this.receive(String(url), init);
    return Promise.resolve(json(this.config));
  });

  private receive(url: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as StallUploadType;
    const headers = init.headers as Record<string, string>;
    const code = url.split('/')[3] ?? '';
    this.uploads.push({ ...body, code, session: headers['X-Companion-Session'] ?? null });
    for (const entry of body.entries) {
      const refusal = this.unreadable(entry.answers['email'] ?? '');
      if (refusal != null) return Promise.resolve(json({ error: 'No.' }, refusal));
    }
    const acks: StallAck[] = body.entries.map((entry) => {
      if (this.saved.includes(entry.op_id)) return { op_id: entry.op_id, status: 'duplicate' };
      const status = this.answerFor(entry.answers['email'] ?? '');
      if (status === 'accepted' || status === 'review') this.saved.push(entry.op_id);
      if (status === 'refused' && this.refusalReason) return { op_id: entry.op_id, status, reason: this.refusalReason };
      return { op_id: entry.op_id, status };
    });
    if (this.state === 'lose-answer') return Promise.reject(new TypeError('connection lost'));
    return Promise.resolve(json({ acks, link: this.config.link }));
  }
}
