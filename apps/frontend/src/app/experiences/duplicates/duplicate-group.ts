import { Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { CanWriteDirective } from '@uxcommon/write-access';
import { PcDatePipe } from '../../shared/pipes/pc-date.pipe';

/** One of the records that may be the same. */
export interface ComparedRecord {
  id: string;
  name: string;
  /** Where the record opens. */
  link: string;
  createdAt: string | Date;
}

/** One field, with its value in each record, in the order of the records. */
export interface ComparedRow {
  label: string;
  values: readonly string[];
  /** The field that made the records a possible duplicate. */
  matched?: boolean;
}

export type MergeRole = 'target' | 'source';

/**
 * One group of possible duplicates: people, households or companies. Every record is a column and every
 * field a row, so the values stand side by side. On a phone the name of the field stands above its values,
 * which leaves the whole width to the records.
 */
@Component({
  selector: 'pc-duplicate-group',
  imports: [CanWriteDirective, Icon, PcDatePipe, RouterLink, StatusBadge],
  host: { class: 'block' },
  templateUrl: './duplicate-group.html',
})
export class DuplicateGroupComponent {
  public readonly records = input.required<readonly ComparedRecord[]>();
  public readonly rows = input.required<readonly ComparedRow[]>();
  public readonly confidence = input.required<'high' | 'possible'>();
  /** "Matched on: address" */
  public readonly why = input.required<string>();
  /** What the merge will do with the two chosen records; '' until both are chosen. */
  public readonly preview = input<string>('');
  public readonly targetId = input<string>();
  public readonly sourceId = input<string>();
  public readonly selected = input<boolean>(false);
  public readonly busy = input<boolean>(false);

  public readonly selectedChange = output<boolean>();
  public readonly roleChange = output<{ id: string; role: MergeRole }>();
  public readonly dismiss = output<void>();
  public readonly merge = output<void>();

  /** Smallest width at which a column can still be read; two or three fit on a phone. */
  protected readonly minColumnRem = 6.5;
}
