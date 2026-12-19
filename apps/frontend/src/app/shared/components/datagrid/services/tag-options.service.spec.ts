import { TestBed } from '@angular/core/testing';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TagPaletteService } from '@experiences/tags/ui/tag-palette.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TagOptionsService } from './tag-options.service';

type Answer = { rows: { name: string }[]; count: number };

describe('TagOptionsService', () => {
  const getAll = vi.fn<() => Promise<Answer>>();
  let svc: TagOptionsService;

  const answer = (...names: string[]): Answer => ({ rows: names.map((name) => ({ name })), count: names.length });

  beforeEach(() => {
    vi.useFakeTimers();
    getAll.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: TagsService, useValue: { getAll } },
        { provide: TagPaletteService, useValue: { ensurePalette: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    svc = TestBed.inject(TagOptionsService);
  });

  afterEach(() => vi.useRealTimers());

  it('does not ask again straight after the answer "none", but does after a while', async () => {
    getAll.mockResolvedValue(answer());
    expect(await svc.getTagNames()).toEqual([]);
    expect(await svc.getTagNames()).toEqual([]);
    expect(getAll).toHaveBeenCalledTimes(1);

    // An import has since added the first tag.
    getAll.mockResolvedValue(answer('donor'));
    vi.advanceTimersByTime(30_000);
    expect(await svc.getTagNames()).toEqual(['donor']);
  });

  it('asks again at once after a tag was created here', async () => {
    getAll.mockResolvedValue(answer());
    await svc.getTagNames();
    getAll.mockResolvedValue(answer('vip', 'donor', 'vip'));
    await svc.invalidate('tag');
    expect(await svc.getTagNames()).toEqual(['donor', 'vip']);
  });

  it('does not take a failed request for "none"', async () => {
    getAll.mockRejectedValueOnce(new Error('offline'));
    expect(await svc.getTagNames()).toEqual([]);
    getAll.mockResolvedValue(answer('donor'));
    expect(await svc.getTagNames()).toEqual(['donor']);
  });

  it('ignores an answer that a newer request has replaced', async () => {
    let answerOld: (value: Answer) => void = () => undefined;
    getAll.mockReturnValueOnce(new Promise<Answer>((resolve) => (answerOld = resolve)));
    const waiting = svc.getTagNames();
    getAll.mockResolvedValue(answer('donor'));
    await svc.invalidate('tag');
    answerOld(answer());
    expect(await waiting).toEqual(['donor']);
    expect(await svc.getTagNames()).toEqual(['donor']);
  });
});
