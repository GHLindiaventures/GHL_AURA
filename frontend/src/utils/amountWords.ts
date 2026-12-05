/**
 * Writes a rupee amount the way it is spoken in India, so the user can see what they typed:
 * 5000 -> "₹5,000 (5 Thousand)", 500000 -> "₹5,00,000 (5 Lakh)", 25000000 -> "₹2,50,00,000 (2.5 Crore)".
 * Returns '' for empty, zero, negative or non-numeric input.
 */
export function formatAmountInWords(value: string | number | null | undefined): string {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? '').replace(/,/g, ''));
  if (!isFinite(n) || n <= 0) return '';

  const trim = (x: number) => String(Math.round(x * 100) / 100);
  let words: string;
  if (n >= 1e7) words = `${trim(n / 1e7)} Crore`;
  else if (n >= 1e5) words = `${trim(n / 1e5)} Lakh`;
  else if (n >= 1e3) words = `${trim(n / 1e3)} Thousand`;
  else words = '';

  const grouped = `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  return words ? `${grouped} (${words})` : grouped;
}
