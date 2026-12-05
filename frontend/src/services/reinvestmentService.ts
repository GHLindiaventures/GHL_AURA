import { apiClient } from './apiClient';

export interface ExistingContactMatch {
  matched: boolean;
  /** Investor (has invested) | InProcess (KYC / deal in progress) | Customer */
  kind: string;
  confidence: string;
  matchedBy: string[];
  name?: string | null;
  kycStatus?: string | null;
  dealStage?: string | null;
  previousIrmId?: number | null;
  previousIrmName?: string | null;
  previousIrmUnavailableReason?: string | null;
  summary: string;
  /** A lead with the same phone / e-mail that is already in the list. */
  existingLead?: { id: number; name: string; status: string; assignedAgentName?: string | null } | null;
}

export interface ReinvestmentEnquiryInput {
  name: string;
  phone?: string;
  email?: string;
  city?: string;
  investmentAmount?: string;
  message?: string;
  source?: 'Website' | 'Meta Ads' | 'Walk-in' | 'Manual';
}

export interface ReinvestmentRequestItem {
  id: number;
  source: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  investmentAmount?: string | null;
  message?: string | null;
  enquiryCount: number;
  lastEnquiryAt: string;
  createdAt: string;
  matchKind: string;
  matchConfidence: string;
  matchedBy: string[];
  investorId?: number | null;
  kycId?: number | null;
  customerId?: number | null;
  previousIrmId?: number | null;
  previousIrmName?: string | null;
  status: 'Pending' | 'Assigned' | 'Dismissed' | 'Merged';
  assignedIrmId?: number | null;
  decidedAt?: string | null;
}

export interface IrmOption {
  id: number;
  name: string;
  openLeads: number;
  pendingFollowups: number;
  unavailableReason?: string | null;
}

export interface ActionResult { success: boolean; message?: string }

const act = async (path: string, body: unknown): Promise<ActionResult> => {
  try {
    const res = await apiClient.post<any>(path, body);
    return { success: Boolean(res?.success), message: res?.message };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Something went wrong.' };
  }
};

export const reinvestmentService = {
  async listRequests(status: string = 'Pending'): Promise<ReinvestmentRequestItem[]> {
    const res = await apiClient.get<any>(`/reinvestment/requests?status=${encodeURIComponent(status)}`);
    return res?.success ? (res.data as ReinvestmentRequestItem[]) : [];
  },

  async listIrms(): Promise<IrmOption[]> {
    const res = await apiClient.get<any>('/reinvestment/irms');
    return res?.success ? (res.data as IrmOption[]) : [];
  },

  assign(id: number, irmId: number, transferInvestor: boolean, note?: string): Promise<ActionResult> {
    return act(`/reinvestment/requests/${id}/assign`, { irmId, transferInvestor, note });
  },

  notAMatch(id: number, note?: string): Promise<ActionResult> {
    return act(`/reinvestment/requests/${id}/not-a-match`, { note });
  },

  dismiss(id: number, note?: string): Promise<ActionResult> {
    return act(`/reinvestment/requests/${id}/dismiss`, { note });
  },

  /**
   * Is this phone / e-mail already an investor, a KYC in progress or a customer? Never throws.
   * Returns null when nobody matches, and undefined when the check itself could not be completed (so the caller can
   * keep showing what it already knows instead of treating a failed request as "no match").
   */
  async check(phone?: string, email?: string, pan?: string): Promise<ExistingContactMatch | null | undefined> {
    try {
      const qs = new URLSearchParams();
      if (phone) qs.set('phone', phone);
      if (email) qs.set('email', email);
      if (pan) qs.set('pan', pan);
      const res = await apiClient.get<any>(`/reinvestment/check?${qs.toString()}`);
      const data = res?.success ? (res.data as ExistingContactMatch) : null;
      if (!res?.success) return undefined;
      return data && (data.matched || data.existingLead) ? data : null;
    } catch {
      return undefined;
    }
  },

  /** Sends an existing investor's enquiry to the admin's reinvestment requests instead of creating a duplicate lead. */
  async createRequest(input: ReinvestmentEnquiryInput): Promise<{ success: boolean; message?: string }> {
    try {
      const res = await apiClient.post<any>('/reinvestment/requests', input);
      return { success: Boolean(res?.success), message: res?.message };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Could not send the request.' };
    }
  },
};
