import { countOf } from '@uxcommon/number-text';
import { Component, computed, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Icon } from '@icons/icon';
import { AutoComplete } from '@uxcommon/components/autocomplete/autocomplete';
import { SegmentedChoice, type SegmentedOption } from '@uxcommon/components/segmented-choice/segmented-choice';
import { TagsService } from '@experiences/tags/services/tags-service';
import { QueryBuilderGroupNode, QueryBuilderNode, QueryBuilderRuleNode } from '@common';

export interface QueryBuilderField {
  name: string;
  label: string;
  operators: { value: string; label: string }[];
  /**
   * Comparisons that are no longer offered for this field. A stored condition that uses one still shows
   * it, selected, so that opening the condition does not change it. A new condition cannot choose one.
   */
  retiredOperators?: { value: string; label: string }[];
  inputType: 'text' | 'autocomplete' | 'select' | 'number' | 'date' | 'none';
  choices?: { value: string; label: string }[];
}

@Component({
  selector: 'pc-query-builder',
  imports: [CommonModule, AutoComplete, Icon, SegmentedChoice],
  templateUrl: 'query-builder.html',
})
export class QueryBuilderComponent {
  // Inputs
  public readonly group = input.required<QueryBuilderGroupNode>();
  public readonly fields = input.required<QueryBuilderField[]>();
  public readonly tagSvc = input<TagsService>();
  public readonly showSummary = input<boolean>(true);
  public readonly summaryMatches = input<number | null>(null);
  public readonly summaryCounting = input<boolean>(false);
  public readonly summaryError = input<string | null>(null);

  // Outputs
  public readonly changed = output<void>();

  protected readonly conjunctions: SegmentedOption<'AND' | 'OR'>[] = [
    { id: 'AND', label: 'All of these' },
    { id: 'OR', label: 'Any of these' },
  ];

  // Actions
  public addGroup() {
    this.group().rules.push({
      kind: 'group',
      id: Math.random().toString(36).substring(2),
      conjunction: 'AND',
      rules: [],
    });
    this.emitChange();
  }

  public addRule() {
    const defaultField = this.fields()[0];
    const defaultFieldName = defaultField?.name || '';
    const defaultOp = defaultField?.operators[0]?.value || '';

    this.group().rules.push({
      kind: 'rule',
      id: Math.random().toString(36).substring(2),
      field: defaultFieldName,
      op: defaultOp,
      value: '',
    });
    this.emitChange();
  }

  public removeItem(index: number) {
    this.group().rules.splice(index, 1);
    this.emitChange();
  }

  public setConjunction(conj: 'AND' | 'OR') {
    this.group().conjunction = conj;
    this.emitChange();
  }

  public setField(index: number, fieldName: string) {
    const node = this.group().rules[index]!;
    if (this.isRule(node)) {
      const fieldDef = this.getFieldDef(fieldName);
      node.field = fieldName;
      node.op = fieldDef?.operators[0]?.value || '';
      node.value = '';
      this.emitChange();
    }
  }

  public setOp(index: number, op: string) {
    const node = this.group().rules[index]!;
    if (this.isRule(node)) {
      node.op = op;
      // Reset value if we switch to empty/notempty
      if (['empty', 'notempty', 'isEmpty', 'isNotEmpty'].includes(op)) {
        node.value = undefined;
      }
      this.emitChange();
    }
  }

  protected capitalized(value: unknown): string {
    const text = String(value);
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  public setRuleValue(index: number, value: unknown) {
    const node = this.group().rules[index]!;
    if (this.isRule(node)) {
      node.value = value;
      this.emitChange();
    }
  }

  public emitChange() {
    this.changed.emit();
  }

  // Type Guards & Helpers
  public isRule(node: QueryBuilderNode): node is QueryBuilderRuleNode {
    return node.kind === 'rule';
  }

  public isGroup(node: QueryBuilderNode): node is QueryBuilderGroupNode {
    return node.kind === 'group';
  }

  public asGroup(node: QueryBuilderNode): QueryBuilderGroupNode {
    return node as QueryBuilderGroupNode;
  }

  public getFieldDef(fieldName: string): QueryBuilderField | undefined {
    return this.fields().find((f) => f.name === fieldName);
  }

  /** The comparisons to offer for this condition: those of its field, and a retired one if the condition uses it. */
  protected operatorsFor(node: QueryBuilderRuleNode): { value: string; label: string }[] {
    const fieldDef = this.getFieldDef(node.field);
    const offered = fieldDef?.operators ?? [];
    if (offered.some((operator) => operator.value === node.op)) return offered;
    const retired = fieldDef?.retiredOperators?.find((operator) => operator.value === node.op);
    return retired ? [...offered, retired] : offered;
  }

  public showValueInput(node: QueryBuilderRuleNode): boolean {
    return !['empty', 'notempty', 'isEmpty', 'isNotEmpty'].includes(node.op);
  }

  /** "1,234 match", beside the summary. */
  protected readonly matchText = computed<string>(() => {
    const count = this.summaryMatches() ?? 0;
    return countOf(count, 'match', 'matches');
  });

  /** The conditions as one sentence: "Tag is “Donor” and (City is “Ottawa” or City is “Gatineau”)". */
  public summarizeGroup(group: QueryBuilderGroupNode): string {
    if (!group.rules?.length) return 'Everyone';
    return group.rules.map((node) => this.summarizeNode(node)).join(group.conjunction === 'OR' ? ' or ' : ' and ');
  }

  private summarizeNode(node: QueryBuilderNode): string {
    if (this.isRule(node)) {
      const fieldDef = this.getFieldDef(node.field);
      const fieldLabel = fieldDef?.label || node.field;
      // Read the summary back in the words the pickers used ("is “Active”"),
      // not the wire values ("eq active") — it is the same sentence the Lists
      // table shows under DEFINITION.
      const opLabel = this.operatorsFor(node).find((o) => o.value === node.op)?.label ?? node.op;
      if (['empty', 'notempty', 'isEmpty', 'isNotEmpty'].includes(node.op)) {
        return `${fieldLabel} ${opLabel}`;
      }
      const val = fieldDef?.choices?.find((c) => c.value === node.value)?.label ?? (node.value || '…');
      return `${fieldLabel} ${opLabel} “${val}”`;
    }
    // Only a group inside another one needs its brackets, and only when it holds more than one condition.
    const group = this.asGroup(node);
    const text = this.summarizeGroup(group);
    return group.rules.length > 1 ? `(${text})` : text;
  }
}
