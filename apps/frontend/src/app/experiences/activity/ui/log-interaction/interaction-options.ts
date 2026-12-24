import { INTERACTION_TYPE_LABELS, INTERACTION_TYPES } from '@common';
import type { InteractionType } from '@common';
import type { PcIconNameType } from '@icons/icons.index';

export interface InteractionOption {
  value: InteractionType;
  label: string;
  icon: PcIconNameType;
}

const ICONS: Record<InteractionType, PcIconNameType> = {
  call: 'phone',
  door_knock: 'map-pin',
  note: 'envelope',
  meeting: 'user-group',
};

export const INTERACTION_OPTIONS: readonly InteractionOption[] = INTERACTION_TYPES.map((value) => ({
  value,
  label: INTERACTION_TYPE_LABELS[value],
  icon: ICONS[value],
}));
