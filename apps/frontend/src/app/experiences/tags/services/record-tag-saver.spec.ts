import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { injectRecordTagSaver, type RecordTagSaver } from './record-tag-saver';

describe('injectRecordTagSaver', () => {
  const service = { attachTag: vi.fn(), detachTag: vi.fn(), triggerRefresh: vi.fn() };
  const alerts = { showError: vi.fn() };
  const recordId = signal<string | null>('1');
  const tags = signal<string[]>([]);
  const issues = signal<string[]>([]);
  let saver: RecordTagSaver;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    recordId.set('1');
    TestBed.configureTestingModule({
      providers: [
        { provide: AlertService, useValue: alerts },
        { provide: TagOptionsService, useValue: { invalidate: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    saver = TestBed.runInInjectionContext(() => injectRecordTagSaver({ service, recordId, tags, issues }));
  });

  it('puts an issue back that the server did not remove', async () => {
    service.detachTag.mockRejectedValue(new Error('refused'));
    issues.set(['housing']);

    expect(await saver.remove('issue', 'transit')).toBe(false);

    expect(issues()).toEqual(['housing', 'transit']);
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(service.triggerRefresh).not.toHaveBeenCalled();
  });

  it('leaves the chips of another record alone when a change was refused after the page moved on', async () => {
    let refuse: (reason: unknown) => void = () => undefined;
    service.attachTag.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    tags.set(['donor']);

    const saving = saver.add('tag', 'donor');
    recordId.set('2');
    refuse(new Error('refused'));

    expect(await saving).toBe(false);
    expect(tags()).toEqual(['donor']);
  });
});
