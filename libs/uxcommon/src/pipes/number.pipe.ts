import { Pipe, PipeTransform } from '@angular/core';

import { formatNumber } from '../number-text';

/** `formatNumber` for templates: `{{ total() | pcNumber }}` gives "6,301". Nothing for a missing number. */
@Pipe({ name: 'pcNumber' })
export class PcNumberPipe implements PipeTransform {
  public transform(value: number | null | undefined): string {
    return value == null ? '' : formatNumber(value);
  }
}
