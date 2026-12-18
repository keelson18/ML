import { authenticatedBackendRequest } from '../lib/backend-api';

export interface InAppNotification {
  id: string;
  notification_type: string;
  title: string;
  body: string;
  href: string;
  created_at: string;
  read_at: string | null;
}

export async function fetchNotifications(userId: string): Promise<InAppNotification[]> {
  void userId;
  const response = await authenticatedBackendRequest<{ notifications: InAppNotification[] }>('/api/v1/me/notifications?limit=25');
  return response.notifications;
}

export async function markNotificationRead(userId: string, id: string): Promise<void> {
  void userId;
  await authenticatedBackendRequest<{ read: boolean }>(`/api/v1/me/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
}
