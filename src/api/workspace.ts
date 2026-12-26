import { supabase } from '../lib/supabase';
import { authenticatedBackendRequest } from '../lib/backend-api';

export interface UserPreferences {
  theme: 'light' | 'dark';
  notifications: { marketAlerts: boolean; news: boolean };
}

export interface PriceAlert {
  id: string;
  symbol: string;
  direction: 'above' | 'below';
  targetPrice: number;
  active: boolean;
  triggeredAt: string | null;
  createdAt: string;
}

function mapAlert(row: Record<string, unknown>): PriceAlert {
  return {
    id: row.id as string,
    symbol: row.symbol as string,
    direction: row.direction as PriceAlert['direction'],
    targetPrice: Number(row.target_price),
    active: row.active as boolean,
    triggeredAt: (row.triggered_at as string) ?? null,
    createdAt: row.created_at as string,
  };
}

export const workspaceApi = {
  async getPreferences(): Promise<UserPreferences | null> {
    return authenticatedBackendRequest<UserPreferences>('/api/v1/me/preferences');
  },

  async savePreferences(preferences: Partial<UserPreferences>): Promise<void> {
    await authenticatedBackendRequest<{ theme: UserPreferences['theme']; notifications: UserPreferences['notifications'] }>(
      '/api/v1/me/preferences',
      { method: 'PUT', body: JSON.stringify(preferences) },
    );
  },

  async getWatchlist(userId: string): Promise<string[]> {
    void userId;
    const response = await authenticatedBackendRequest<{ symbols: string[] }>('/api/v1/me/watchlist');
    return response.symbols;
  },

  async saveWatchlist(userId: string, symbols: string[]): Promise<void> {
    void userId;
    await authenticatedBackendRequest<{ symbols: string[] }>('/api/v1/me/watchlist', {
      method: 'PUT',
      body: JSON.stringify({ symbols }),
    });
  },

  async getAlerts(): Promise<PriceAlert[]> {
    const { data, error } = await supabase.from('price_alerts').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return (data ?? []).map(mapAlert);
  },

  async createAlert(input: Pick<PriceAlert, 'symbol' | 'direction' | 'targetPrice'>): Promise<PriceAlert> {
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw new Error('Sign in to create a price alert.');
    const { data, error } = await supabase.from('price_alerts').insert({
      user_id: user.id,
      symbol: input.symbol,
      direction: input.direction,
      target_price: input.targetPrice,
    }).select('*').single();
    if (error) throw error;
    return mapAlert(data);
  },

  async deleteAlert(id: string): Promise<void> {
    const { error } = await supabase.from('price_alerts').delete().eq('id', id);
    if (error) throw error;
  },

  async markAlertTriggered(id: string): Promise<void> {
    const { error } = await supabase.from('price_alerts').update({ active: false, triggered_at: new Date().toISOString() }).eq('id', id).eq('active', true);
    if (error) throw error;
  },
};
