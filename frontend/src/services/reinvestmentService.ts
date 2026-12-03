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

export const reinvestmentService = {
  /** Is this phone / e-mail already an investor, a KYC in progress or a customer? Never throws. */
  async check(phone?: string, email?: string, pan?: string): Promise<ExistingContactMatch | null> {
    try {
      const qs = new URLSearchParams();
      if (phone) qs.set('phone', phone);
      if (email) qs.set('email', email);
      if (pan) qs.set('pan', pan);
      const res = await apiClient.get<any>(`/reinvestment/check?${qs.toString()}`);
      const data = res?.success ? (res.data as ExistingContactMatch) : null;
      return data && (data.matched || data.existingLead) ? data : null;
    } catch {
      return null;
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
