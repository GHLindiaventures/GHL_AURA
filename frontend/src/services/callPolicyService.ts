import { apiClient, ApiResponse } from './apiClient';

export interface CompanyCallPolicy {
  allowSalesExecutiveDecline: boolean;
  allowIrmDecline: boolean;
}

const DEFAULT_POLICY: CompanyCallPolicy = {
  allowSalesExecutiveDecline: true,
  allowIrmDecline: true,
};

export const callPolicyService = {
  async getPolicy(): Promise<CompanyCallPolicy> {
    const res = await apiClient.get<ApiResponse<CompanyCallPolicy>>('/company/call-policy');
    return res?.data || DEFAULT_POLICY;
  },

  async updatePolicy(policy: CompanyCallPolicy): Promise<CompanyCallPolicy> {
    const res = await apiClient.put<ApiResponse<CompanyCallPolicy>>('/company/call-policy', policy);
    const updated = res?.data || policy;
    window.dispatchEvent(new CustomEvent('nexus_call_policy_updated', { detail: updated }));
    return updated;
  },
};
