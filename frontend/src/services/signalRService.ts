import {
  HubConnection,
  HubConnectionBuilder,
  LogLevel,
  HubConnectionState,
} from '@microsoft/signalr';
import { getAuthToken } from '../utils/authHeaders';
import { apiClient } from './apiClient';

export type SignalREventCallback = (...args: any[]) => void;

class SignalRService {
  private connection: HubConnection | null = null;
  private listeners: Map<string, Set<SignalREventCallback>> = new Map();
  private isConnecting: boolean = false;

  public async startConnection(): Promise<void> {
    if (typeof window === 'undefined') return;

    const token = getAuthToken();

    if (!token) {
      return;
    }

    if (
      this.connection &&
      (this.connection.state === HubConnectionState.Connected ||
        this.connection.state === HubConnectionState.Connecting)
    ) {
      return;
    }

    if (this.isConnecting) return;
    this.isConnecting = true;

    try {
      const apiBase = apiClient.getBaseUrl().replace(/\/api\/?$/, '');
      const hubUrl = `${apiBase}/hubs/platform`;
      this.connection = new HubConnectionBuilder()
        .withUrl(import.meta.env.VITE_HUB_URL || hubUrl, {
          accessTokenFactory: () => getAuthToken() || '',
        })
        .withAutomaticReconnect([0, 2000, 5000, 10000, 30000])
        .configureLogging(LogLevel.Warning)
        .build();

      // Register standard system handlers
      this.connection.on('UserSuspended', (userId: number, email: string, reason: string) => {
        this.emit('UserSuspended', { userId, email, reason });

        const rawUser = sessionStorage.getItem('nexus_current_user') || localStorage.getItem('nexus_current_user');
        if (rawUser) {
          try {
            const u = JSON.parse(rawUser);
            if (String(u.id) === String(userId) || u.email?.toLowerCase() === email?.toLowerCase()) {
              sessionStorage.removeItem('nexus_auth_token');
              localStorage.removeItem('nexus_auth_token');
              alert(`Session Terminated: ${reason || 'Your account has been suspended by platform administration.'}`);
              window.location.href = '/login';
            }
          } catch {}
        }
      });

      this.connection.on('UserActivated', (userId: number, email: string) => {
        this.emit('UserActivated', { userId, email });
      });

      this.connection.on('TenantSuspended', (tenantId: number, reason: string) => {
        this.emit('TenantSuspended', { tenantId, reason });

        const rawTenant = sessionStorage.getItem('nexus_current_tenant') || localStorage.getItem('nexus_current_tenant');
        if (rawTenant) {
          try {
            const t = JSON.parse(rawTenant);
            if (String(t.id) === String(tenantId)) {
              sessionStorage.removeItem('nexus_auth_token');
              localStorage.removeItem('nexus_auth_token');
              alert(`Organization Suspended: ${reason || 'Your organization account has been suspended.'}`);
              window.location.href = '/login';
            }
          } catch {}
        }
      });

      this.connection.on('TenantActivated', (tenantId: number) => {
        this.emit('TenantActivated', { tenantId });
      });

      this.connection.on('MaintenanceModeToggled', (enabled: boolean, message: string) => {
        this.emit('MaintenanceModeToggled', { enabled, message });
        window.dispatchEvent(
          new CustomEvent('nexus_maintenance_mode', { detail: { enabled, message } })
        );
      });

      this.connection.on('AnnouncementBroadcast', (announcement: any) => {
        this.emit('AnnouncementBroadcast', announcement);
        window.dispatchEvent(
          new CustomEvent('nexus_announcement_broadcast', { detail: announcement })
        );
      });

      this.connection.on('AnnouncementCreated', (data: any) => {
        this.emit('AnnouncementCreated', data);
        window.dispatchEvent(
          new CustomEvent('nexus_announcement_created', { detail: data })
        );
      });

      this.connection.on('AnnouncementActivated', (data: any) => {
        this.emit('AnnouncementActivated', data);
        window.dispatchEvent(
          new CustomEvent('nexus_announcement_activated', { detail: data })
        );
      });

      this.connection.on('AnnouncementDeactivated', (data: any) => {
        this.emit('AnnouncementDeactivated', data);
        window.dispatchEvent(
          new CustomEvent('nexus_announcement_deactivated', { detail: data })
        );
      });

      this.connection.on('AnnouncementDeleted', (data: any) => {
        this.emit('AnnouncementDeleted', data);
        window.dispatchEvent(
          new CustomEvent('nexus_announcement_deleted', { detail: data })
        );
      });

      this.connection.on('SessionRevoked', (tokenId: string, userId: number) => {
        this.emit('SessionRevoked', { tokenId, userId });
      });

      this.connection.on('PlatformDataUpdated', (entityType: string, action: string) => {
        this.emit('PlatformDataUpdated', { entityType, action });
      });

      // Real-Time Chat handlers
      this.connection.on('ReceiveChatMessage', (message: any) => {
        this.emit('ReceiveChatMessage', message);
      });
      this.connection.on('ChatUserTyping', (convId: string, userId: number, userName: string, isTyping: boolean) => {
        this.emit('ChatUserTyping', { convId, userId, userName, isTyping });
      });
      this.connection.on('ChatConversationUpdated', (conversationId: string) => {
        this.emit('ChatConversationUpdated', { conversationId });
      });
      this.connection.on('ChatMessageRead', (conversationId: string, userId: number, messageId: string) => {
        this.emit('ChatMessageRead', { conversationId, userId, messageId });
      });

      this.connection.on('NotificationReceived', (notification: any) => {
        this.emit('NotificationReceived', notification);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('nexus_notifications_updated'));
        }
      });

      this.connection.onreconnecting((error?: Error) => {
        console.warn('SignalR reconnecting...', error);
        this.emit('reconnecting', error);
      });

      this.connection.onreconnected((connectionId?: string) => {
        console.info('SignalR reconnected:', connectionId);
        this.emit('reconnected', connectionId);
        window.dispatchEvent(
          new CustomEvent('nexus_signalr_reconnected', { detail: { connectionId } })
        );
      });

      this.connection.onclose((error?: Error) => {
        console.warn('SignalR connection closed:', error);
        this.emit('close', error);
      });

      await this.connection.start();
    } catch (err) {
      console.warn('SignalR Hub Connection initialization warning:', err);
    } finally {
      this.isConnecting = false;
    }
  }

  public async stopConnection(): Promise<void> {
    if (this.connection) {
      try {
        await this.connection.stop();
      } catch {}
      this.connection = null;
    }
  }

  public on(event: string, callback: SignalREventCallback): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback);

    return () => {
      this.listeners.get(event)?.delete(callback);
    };
  }

  private emit(event: string, data: any): void {
    const handlers = this.listeners.get(event);
    if (handlers) {
      handlers.forEach(fn => {
        try {
          fn(data);
        } catch (err) {
          console.error(`Error in SignalR listener for ${event}:`, err);
        }
      });
    }
  }
}

export const signalRService = new SignalRService();
