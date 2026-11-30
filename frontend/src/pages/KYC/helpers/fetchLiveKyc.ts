import { getAuthHeaders } from '../../../utils/authHeaders';
import { apiUrl } from '../../../utils/apiUrl';

const tryGet = async (path: string): Promise<any | null> => {
  try {
    const res = await fetch(apiUrl(path), { headers: getAuthHeaders() });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.success && json.data ? json.data : null;
  } catch {
    return null;
  }
};

const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');

/**
 * Finds the real KYC record for a pipeline deal.
 *
 * `deal.customerId` is the INVESTOR id, not the KYC id, so it must be looked up with
 * `/by-investor/{id}`; using it as a KYC id loads another person's record (or nothing).
 * Order: the deal's own KYC id, then investor id, then e-mail, then phone.
 */
export const fetchLiveKycForDeal = async (deal: any): Promise<any | null> => {
  const kycId = deal?.kycId || deal?.kycRecordId;
  if (kycId && /^\d+$/.test(String(kycId))) {
    const byId = await tryGet(`/irm/kyc/${kycId}`);
    if (byId) return byId;
  }

  const investorId = deal?.customerId || deal?.investorId;
  if (investorId && /^\d+$/.test(String(investorId))) {
    const byInvestor = await tryGet(`/irm/kyc/by-investor/${investorId}`);
    if (byInvestor) return byInvestor;
  }

  if (deal?.email) {
    const byEmail = await tryGet(`/irm/kyc/by-email?email=${encodeURIComponent(deal.email)}`);
    if (byEmail) return byEmail;
  }

  const phone = digits(deal?.phone).slice(-10);
  if (phone.length === 10) {
    const byPhone = await tryGet(`/irm/kyc/by-phone?phone=${encodeURIComponent(phone)}`);
    if (byPhone) return byPhone;
  }
  return null;
};
