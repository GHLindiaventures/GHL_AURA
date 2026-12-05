import { formatAmountInWords } from './amountWords';

const CRORE = 10_000_000;
const LAKH = 100_000;

/** The investment capacity bands, lowest to highest. `max` is exclusive; the last band has no upper limit. */
export const CAPACITY_BANDS: { label: string; min: number; max: number }[] = [
  { label: '₹1 Cr – ₹5 Cr', min: 1 * CRORE, max: 5 * CRORE },
  { label: '₹5 Cr – ₹10 Cr', min: 5 * CRORE, max: 10 * CRORE },
  { label: '₹10 Cr – ₹25 Cr', min: 10 * CRORE, max: 25 * CRORE },
  { label: '₹25 Cr+', min: 25 * CRORE, max: Infinity },
];

/** Lowest amount a capacity label allows, e.g. "₹5 Cr – ₹10 Cr" -> 50000000. null when the label has no number. */
export function capacityMinAmount(label?: string | null): number | null {
  const m = String(label ?? '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(Cr|L|Lakh|Lac)?/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!isFinite(n) || n <= 0) return null;
  const unit = (m[2] || '').toLowerCase();
  return unit === 'cr' ? n * CRORE : unit ? n * LAKH : null;
}

/** The capacity band an amount belongs to. null when the amount is below the lowest band. */
export function capacityForAmount(amount: number): string | null {
  if (!isFinite(amount) || amount < CAPACITY_BANDS[0].min) return null;
  return CAPACITY_BANDS.find(b => amount >= b.min && amount < b.max)?.label ?? null;
}

/** Message shown when an amount is below what the chosen capacity allows. */
export function capacityMinMessage(label: string, min: number): string {
  return `The amount cannot be less than ${formatAmountInWords(min)} for the capacity "${label}". Increase the amount, or choose a lower capacity.`;
}
