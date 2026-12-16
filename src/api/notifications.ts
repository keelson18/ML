import { isSupabaseConfigured, supabase } from '../lib/supabase';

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
  // The client falls back to a placeholder URL when no Supabase env vars are set; skip the
  // doomed request instead of surfacing a console fetch error for every signed-in visitor.
  if (!isSupabaseConfigured) return [];
  const { data, error } = await supabase.from('in_app_notifications')
    .select('id,notification_type,title,body,href,created_at,read_at')
    .eq('user_id', userId).order('created_at', { ascending: false }).limit(25);
  if (error) throw error;
  return data ?? [];
}

export async function markNotificationRead(userId: string, id: string): Promise<void> {
  const { error } = await supabase.from('in_app_notifications').update({ read_at: new Date().toISOString() })
    .eq('id', id).eq('user_id', userId).is('read_at', null);
  if (error) throw error;
}
