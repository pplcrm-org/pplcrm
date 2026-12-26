import { DONATION_RECEIPT_STATE_LABELS, DONATION_RECEIPT_STATES, type DonationReceiptStatus } from '@common';
import type { PcStatusType } from '@uxcommon/components/status-badge/status-badge';

export interface DonationBadge {
  label: string;
  type: PcStatusType;
  /** Shown when the pointer rests on the badge. */
  hint?: string;
}

/**
 * The color of each receipt state. Green is only for an official tax receipt, which claims more than
 * "we thanked them", so an acknowledgement stays grey.
 */
const RECEIPT_STATES: Record<DonationReceiptStatus, Omit<DonationBadge, 'label'>> = {
  receipted: { type: 'success' },
  reissue_required: {
    type: 'error',
    hint: 'The receipt was cancelled after a refund. Open the gift to reissue it.',
  },
  cancelled: { type: 'warning' },
  acknowledged: { type: 'ghost', hint: 'Donation receipt sent to the donor' },
  none: { type: 'ghost' },
};

/** The badge of a gift's receipt state. A receipt that is in force is named by its number. */
export function receiptStateBadge(state: unknown, receiptNumber?: unknown): DonationBadge {
  const known = DONATION_RECEIPT_STATES.find((s) => s === state) ?? 'none';
  const inForce = known === 'receipted' || known === 'acknowledged';
  const number = inForce && typeof receiptNumber === 'string' ? receiptNumber : '';
  return { ...RECEIPT_STATES[known], label: number || DONATION_RECEIPT_STATE_LABELS[known] };
}

/** The badge of one receipt in a gift's receipt history. */
export function receiptBadge(receipt: { status: string; cancelled_reason?: string | null }): DonationBadge {
  if (receipt.status === 'issued') return { label: 'Issued', type: RECEIPT_STATES.receipted.type };
  return { label: 'Cancelled', type: RECEIPT_STATES.cancelled.type, hint: receipt.cancelled_reason ?? undefined };
}

/** The badge of the payment itself. */
export function giftStatusBadge(status: string, partlyRefunded = false): DonationBadge {
  switch (status) {
    case 'succeeded':
      return partlyRefunded ? { label: 'Partly refunded', type: 'warning' } : { label: 'Succeeded', type: 'success' };
    case 'refunded':
      return { label: 'Refunded', type: 'error' };
    case 'disputed':
      return { label: 'Disputed', type: 'warning' };
    default:
      return { label: status.charAt(0).toUpperCase() + status.slice(1), type: 'ghost' };
  }
}
