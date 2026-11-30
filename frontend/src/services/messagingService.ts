import { apiClient } from './apiClient';

export type MessageChannel = 'sms' | 'whatsapp';

export interface SentMessage {
  id: number;
  channel: MessageChannel | string;
  toNumber: string;
  body: string;
  status: string;
  errorMessage?: string | null;
  leadId?: number | null;
  customerId?: number | null;
  sentByName?: string | null;
  createdAt: string;
}

export interface MessagingStatus {
  smsConfigured: boolean;
  whatsAppConfigured: boolean;
  /** WhatsApp runs on Twilio's shared sandbox number: each recipient must send the join code first. */
  whatsAppSandbox: boolean;
}

export const messagingService = {
  async getStatus(): Promise<MessagingStatus | null> {
    try {
      const res = await apiClient.get<any>('/messages/status');
      return res?.success ? (res.data as MessagingStatus) : null;
    } catch {
      return null;
    }
  },

  /** Sends an SMS / WhatsApp message to a lead or customer. The server refuses numbers that are not theirs. */
  async send(input: { to: string; body: string; channel: MessageChannel; leadId?: number; customerId?: number; callSid?: string }): Promise<{ success: boolean; message?: string; data?: SentMessage }> {
    try {
      const res = await apiClient.post<any>('/messages/send', input);
      return { success: Boolean(res?.success), message: res?.message, data: res?.data };
    } catch (err: any) {
      return { success: false, message: err?.message || 'The message could not be sent.' };
    }
  },

  async getHistory(contact: { leadId?: number; customerId?: number }, take = 20): Promise<SentMessage[]> {
    try {
      const qs = new URLSearchParams();
      if (contact.leadId) qs.set('leadId', String(contact.leadId));
      else if (contact.customerId) qs.set('customerId', String(contact.customerId));
      qs.set('take', String(take));
      const res = await apiClient.get<any>(`/messages?${qs.toString()}`);
      return res?.success && Array.isArray(res.data) ? (res.data as SentMessage[]) : [];
    } catch {
      return [];
    }
  },
};
