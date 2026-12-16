export { api } from './client';
export { authApi, type AuthSession, type AdminUser, type AdminUserPage, type AdminAuditEvent } from './auth';
export { cmsApi } from './cms';
export { mlApi, coachApi, type CoachDecisionContext, type CoachMessage } from './ml';
export { tradingApi, metricsApi, type TradingPosition, type TradeRecord, type SystemMetric } from './trading';
export { workspaceApi, type UserPreferences, type PriceAlert } from './workspace';
