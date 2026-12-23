import { Pipe, PipeTransform } from '@angular/core';

/** Turns a stored value such as `no_show` into a label a person can read: "No show". */
@Pipe({
  name: 'sentenceLabel',
})
export class SentenceLabelPipe implements PipeTransform {
  public transform(value: string | null | undefined): string {
    const words = (value ?? '').replaceAll('_', ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
}
