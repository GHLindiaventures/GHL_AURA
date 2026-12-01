import { apiClient, ApiResponse } from './apiClient';
import { NotificationItem } from '../types';

export interface ServerNotificationDto {
  id: number;
  title: string;
  message: string;
  type: string;
  priority: string;
  link?: string | null;
  senderName?: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface SentBroadcastDto {
  broadcastId: string;
  title: string;
  message: string;
  type: string;
  priority: string;
  link?: string | null;
  target: string;
  recipients: number;
  createdAt: string;
}

export interface BroadcastRequest {
  title: string;
  message: string;
  type: string;
  priority: string;
  link?: string;
  target: string;
}

function formatRelativeTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return dt.toLocaleDateString();
}

export function mapServerNotification(dto: ServerNotificationDto, companyId?: string): NotificationItem {
  return {
    id: String(dto.id),
    companyId: companyId || '',
    type: (dto.type as NotificationItem['type']) || 'info',
    title: dto.title,
    message: dto.message,
    timestamp: formatRelativeTime(dto.createdAt),
    read: dto.isRead,
    link: dto.link || undefined,
    createdByName: dto.senderName || undefined,
    priority: (dto.priority as NotificationItem['priority']) || 'normal',
    createdAt: dto.createdAt,
  };
}

export const notificationService = {
  async getAll(companyId?: string): Promise<NotificationItem[]> {
    const res = await apiClient.get<ApiResponse<ServerNotificationDto[]>>('/sales-executive/notifications');
    const list = res?.data || [];
    return list.map((d) => mapServerNotification(d, companyId));
  },

  async markRead(id: string): Promise<void> {
    await apiClient.patch(`/sales-executive/notifications/${encodeURIComponent(id)}/read`, {});
    window.dispatchEvent(new Event('nexus_notifications_updated'));
  },

  async markAllRead(): Promise<void> {
    await apiClient.post('/sales-executive/notifications/read-all', {});
    window.dispatchEvent(new Event('nexus_notifications_updated'));
  },

  async broadcast(payload: BroadcastRequest): Promise<{ broadcastId: string; recipients: number }> {
    const res = await apiClient.post<ApiResponse<{ broadcastId: string; recipients: number }>>(
      '/sales-executive/notifications/broadcast',
      payload
    );
    window.dispatchEvent(new Event('nexus_notifications_updated'));
    return res.data;
  },

  async getSentBroadcasts(): Promise<SentBroadcastDto[]> {
    const res = await apiClient.get<ApiResponse<SentBroadcastDto[]>>('/sales-executive/notifications/sent');
    return res?.data || [];
  },
};
