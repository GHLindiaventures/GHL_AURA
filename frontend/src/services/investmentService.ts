import { apiClient } from './apiClient';

export interface SuggestedAmount {
  amount: number;
  /** Where the amount was found, e.g. "the amount given on the lead". */
  source: string;
}

export interface InvestmentRecord {
  id: number;
  amount: number;
  /** First | Reinvestment */
  kind: 'First' | 'Reinvestment' | string;
  dealId?: number | null;
  createdAt: string;
}

export const investmentService = {
  /** An amount that is already known for the person behind this deal. Never saves anything; null when nothing is known. */
  async suggestedAmount(dealId: string | number): Promise<SuggestedAmount | null> {
    const id = parseInt(String(dealId).replace(/\D/g, ''), 10);
    if (!id) return null;
    try {
      const res = await apiClient.get<any>(`/ghl/deals/${id}/suggested-amount`);
      const d = res?.success ? res.data : null;
      return d?.found && Number(d.amount) > 0 ? { amount: Number(d.amount), source: String(d.source || 'an existing record') } : null;
    } catch {
      return null;
    }
  },

  /** First investment and reinvestments of an investor, newest first. */
  async forInvestor(investorId: string | number): Promise<InvestmentRecord[]> {
    const id = parseInt(String(investorId).replace(/\D/g, ''), 10);
    if (!id) return [];
    try {
      const res = await apiClient.get<any>(`/ghl/deals/investments?investorId=${id}`);
      return res?.success && Array.isArray(res.data) ? (res.data as InvestmentRecord[]) : [];
    } catch {
      return [];
    }
  },
};
