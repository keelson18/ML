import type { TradeDecision } from './decision-engine';
import type { Candle } from '../../../src/lib/types';
import type { PendingPaperOrder, PlanEvent, TradePlan } from '../trader/types';

export interface PaperJournalEntry {
  id: string; planId?: string; accountId: string; symbol: string; datasetId: string;
  configHash: string; engineVersions: Record<string, string>; active_event_ids: string[];
  metrics: Record<string, number | string | boolean | null>;
  createdAt: string;
}

export type PaperOrderSide = 'buy' | 'sell';
export type PaperPositionStatus = 'open' | 'closed';

export interface PaperPosition {
  id: string;
  orderId?: string;
  symbol: string;
  assetId: string;
  side: PaperOrderSide;
  quantity: number;
  entryPrice: number;
  requestedEntryPrice?: number;
  confidenceAtEntry?: number;
  entryFee: number;
  entrySlippage?: number;
  entrySpread?: number;
  stopLoss?: number;
  takeProfit?: number;
  initialRisk?: number;
  initialQuantity?: number;
  targets?: { price: number; fractionOfPosition: number }[];
  targetsTaken?: number[];
  barsHeld?: number;
  maxFavorablePrice?: number;
  maxAdversePrice?: number;
  datasetId?: string;
  engineVersions?: Record<string, string>;
  planId?: string;
  managementEvents?: Array<{ occurredAt: string; action: string }>;
  thesisInvalidatedAt?: string;
  status: PaperPositionStatus;
  openedAt: string;
  closedAt?: string;
}

export interface PaperTrade {
  id: string;
  positionId: string;
  orderId?: string;
  symbol: string;
  side: PaperOrderSide;
  quantity: number;
  entryPrice: number;
  requestedEntryPrice?: number;
  confidenceAtEntry?: number;
  engineVersions: Record<string, string>;
  exitPrice: number;
  fees: number;
  entryFee: number;
  exitFee: number;
  slippage: number;
  entrySlippage: number;
  exitSlippage: number;
  spread?: number;
  entrySpread?: number;
  exitSpread?: number;
  realizedPnl: number;
  executionVersion: string;
  openedAt: string;
  closedAt: string;
  exitReason: string;
  maeR: number | null;
  mfeR: number | null;
}

export interface PaperAccountState {
  accountId: string;
  cash: number;
  positions: PaperPosition[];
  trades: PaperTrade[];
  processedCandles?: Record<string, number>;
  tradePlans?: TradePlan[];
  pendingPaperOrders?: PendingPaperOrder[];
  planEvents?: PlanEvent[];
  tradeJournal?: PaperJournalEntry[];
  dailyReviews?: Array<{ reviewDate: string; metrics: unknown }>;
  shadowSignals?: Array<{ planId: string; symbol: string; candleTime: number; reason: string }>;
  executionGateResults?: Array<{ id: string; accountId: string; symbol: string; gate: string; result: 'rejected'; reason: string; occurredAt: string }>;
}

export interface PaperOrderRequest {
  orderId: string;
  positionId: string;
  decisionId: string;
  assetId: string;
  symbol: string;
  decision: ExecutableTradeDecision;
  riskApproved: boolean;
  portfolioApproved: boolean;
  quantity: number;
  requestedPrice: number;
  feeRate: number;
  slippageRate: number;
  /** Full bid/ask spread width as a fraction of the execution reference price. */
  spreadRate?: number;
  stopLoss?: number;
  takeProfit?: number;
  targets?: { price: number; fractionOfPosition: number }[];
  datasetId?: string;
  planId?: string;
  executionVersion: string;
  timestamp?: string;
}

export type PaperOrderResult =
  | { accepted: false; orderId: string; status: 'rejected'; reason: string; account: PaperAccountState }
  | { accepted: true; orderId: string; status: 'filled'; fillPrice: number; fee: number; account: PaperAccountState };

function validPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function orderSide(decision: TradeDecision['decision']): PaperOrderSide | null {
  if (decision === 'BUY') return 'buy';
  if (decision === 'SELL') return 'sell';
  return null;
}

function rejected(account: PaperAccountState, orderId: string, reason: string): PaperOrderResult {
  return { accepted: false, orderId, status: 'rejected', reason, account };
}

export function simulatePaperOrder(
  account: PaperAccountState,
  request: PaperOrderRequest,
): PaperOrderResult {
  const side = orderSide(request.decision.decision);
  if (!side) return rejected(account, request.orderId, 'Only directional decisions can be considered for a paper order.');
  if (side !== 'buy') return rejected(account, request.orderId, 'Short paper positions are not enabled for this account; SELL only closes or reduces a long.');
  if (!request.riskApproved || !request.portfolioApproved) {
    return rejected(account, request.orderId, 'Paper execution requires approved risk and portfolio gates.');
  }
  if (!validPositive(request.quantity) || !validPositive(request.requestedPrice)) {
    return rejected(account, request.orderId, 'Quantity and requested price must be greater than zero.');
  }
  if (!Number.isFinite(request.feeRate) || request.feeRate < 0 || request.feeRate >= 1
    || !Number.isFinite(request.slippageRate) || request.slippageRate < 0 || request.slippageRate >= 1
    || !Number.isFinite(request.spreadRate ?? 0) || (request.spreadRate ?? 0) < 0 || (request.spreadRate ?? 0) >= 1) {
    return rejected(account, request.orderId, 'Fee and slippage rates must be finite values in [0, 1).');
  }
  if (!Number.isFinite(account.cash) || account.cash < 0) {
    return rejected(account, request.orderId, 'Paper account cash must be finite and non-negative.');
  }
  if (account.positions.some((position) => position.status === 'open' && position.symbol === request.symbol)) {
    return rejected(account, request.orderId, 'Only one open paper position per symbol is supported by this simulator.');
  }

  const afterSlippage = side === 'buy'
    ? request.requestedPrice * (1 + request.slippageRate)
    : request.requestedPrice * (1 - request.slippageRate);
  const halfSpreadRate = (request.spreadRate ?? 0) / 2;
  const fillPrice = side === 'buy'
    ? afterSlippage * (1 + halfSpreadRate)
    : afterSlippage * (1 - halfSpreadRate);
  const notional = fillPrice * request.quantity;
  const fee = notional * request.feeRate;
  const requiredCash = notional + fee;
  if (account.cash < requiredCash) {
    return rejected(account, request.orderId, 'Insufficient paper cash for the requested position.');
  }

  const timestamp = request.timestamp ?? new Date().toISOString();
  const position: PaperPosition = {
    id: request.positionId,
    orderId: request.orderId,
    symbol: request.symbol,
    assetId: request.assetId,
    side,
    quantity: request.quantity,
    entryPrice: fillPrice,
    requestedEntryPrice: request.requestedPrice,
    confidenceAtEntry: Number.isFinite(request.decision.confidence) ? request.decision.confidence : undefined,
    entryFee: fee,
    entrySlippage: Math.abs(request.requestedPrice * (1 + request.slippageRate) - request.requestedPrice) * request.quantity,
    entrySpread: Math.abs(fillPrice - request.requestedPrice * (1 + request.slippageRate)) * request.quantity,
    stopLoss: request.stopLoss,
    takeProfit: request.takeProfit,
    initialRisk: request.stopLoss === undefined ? undefined : Math.abs(fillPrice - request.stopLoss),
    initialQuantity: request.quantity,
    targets: request.targets ?? (request.takeProfit === undefined ? [] : [{ price: request.takeProfit, fractionOfPosition: 1 }]),
    targetsTaken: [],
    barsHeld: 0,
    maxFavorablePrice: fillPrice,
    maxAdversePrice: fillPrice,
    datasetId: request.datasetId ?? 'manual-paper',
    engineVersions: request.decision.engineVersions ?? {},
    planId: request.planId,
    status: 'open',
    openedAt: timestamp,
  };

  return {
    accepted: true,
    orderId: request.orderId,
    status: 'filled',
    fillPrice,
    fee,
    account: {
      ...account,
      cash: account.cash - requiredCash,
      positions: [...account.positions, position],
      trades: account.trades,
    },
  };
}

export function closePaperPosition(
  account: PaperAccountState,
  symbol: string,
  exitPrice: number,
  feeRate: number,
  executionVersion: string,
  tradeId: string,
  timestamp = new Date().toISOString(),
  candle?: Pick<Candle, 'high' | 'low'>,
  slippageRate = 0,
  spreadRate = 0,
): { account: PaperAccountState; trade: PaperTrade } | { account: PaperAccountState; error: string } {
  const position = account.positions.find((candidate) => candidate.status === 'open' && candidate.symbol === symbol);
  if (!position) return { account, error: 'No open paper position exists for this symbol.' };
  return reducePaperPosition(account, position.id, position.quantity, exitPrice, feeRate, executionVersion, tradeId, timestamp, 'stop-or-target', candle, slippageRate, spreadRate);
}

export function reducePaperPosition(
  account: PaperAccountState,
  positionId: string,
  requestedQuantity: number,
  exitPrice: number,
  feeRate: number,
  executionVersion: string,
  tradeId: string,
  timestamp = new Date().toISOString(),
  exitReason = 'manual-reduction',
  candle?: Pick<Candle, 'high' | 'low'>,
  slippageRate = 0,
  spreadRate = 0,
): { account: PaperAccountState; trade: PaperTrade } | { account: PaperAccountState; error: string } {
  const position = account.positions.find((candidate) => candidate.status === 'open' && candidate.id === positionId);
  if (!position) return { account, error: 'No open paper position exists for this symbol.' };
  if (!validPositive(requestedQuantity) || !validPositive(exitPrice) || !Number.isFinite(feeRate) || feeRate < 0 || feeRate >= 1 || !Number.isFinite(slippageRate) || slippageRate < 0 || slippageRate >= 1 || !Number.isFinite(spreadRate) || spreadRate < 0 || spreadRate >= 1) {
    return { account, error: 'Exit quantity and price must be positive; fee and slippage rates must be finite values in [0, 1).' };
  }

  const quantity = Math.min(position.quantity, requestedQuantity);
  const afterSlippage = position.side === 'buy' ? exitPrice * (1 - slippageRate) : exitPrice * (1 + slippageRate);
  const halfSpreadRate = spreadRate / 2;
  const fillPrice = position.side === 'buy' ? afterSlippage * (1 - halfSpreadRate) : afterSlippage * (1 + halfSpreadRate);
  const exitNotional = fillPrice * quantity;
  const exitFee = exitNotional * feeRate;
  const allocatedEntryFee = position.quantity > 0 ? position.entryFee * quantity / position.quantity : 0;
  const allocatedEntrySlippage = position.quantity > 0 ? (position.entrySlippage ?? 0) * quantity / position.quantity : 0;
  const exitSlippage = Math.abs(exitPrice - afterSlippage) * quantity;
  const entrySpread = position.quantity > 0 ? (position.entrySpread ?? 0) * quantity / position.quantity : 0;
  const exitSpread = Math.abs(afterSlippage - fillPrice) * quantity;
  const pricePnl = position.side === 'buy' ? (fillPrice - position.entryPrice) * quantity : (position.entryPrice - fillPrice) * quantity;
  const realizedPnl = pricePnl - allocatedEntryFee - exitFee;
  const releasedCash = position.side === 'buy' ? exitNotional - exitFee : position.entryPrice * quantity + pricePnl - exitFee;
  const remainingQuantity = Math.max(0, position.quantity - quantity);
  const isClosed = remainingQuantity <= Number.EPSILON * Math.max(1, position.quantity);
  const observedHigh = Math.max(candle?.high ?? exitPrice, exitPrice);
  const observedLow = Math.min(candle?.low ?? exitPrice, exitPrice);
  const favorablePrice = position.side === 'buy'
    ? Math.max(position.maxFavorablePrice ?? position.entryPrice, observedHigh)
    : Math.min(position.maxFavorablePrice ?? position.entryPrice, observedLow);
  const adversePrice = position.side === 'buy'
    ? Math.min(position.maxAdversePrice ?? position.entryPrice, observedLow)
    : Math.max(position.maxAdversePrice ?? position.entryPrice, observedHigh);
  const initialRisk = position.initialRisk;
  const mfeR = initialRisk && initialRisk > 0
    ? position.side === 'buy' ? (favorablePrice - position.entryPrice) / initialRisk : (position.entryPrice - favorablePrice) / initialRisk
    : null;
  const maeR = initialRisk && initialRisk > 0
    ? position.side === 'buy' ? (adversePrice - position.entryPrice) / initialRisk : (position.entryPrice - adversePrice) / initialRisk
    : null;
  const closedPosition: PaperPosition = {
    ...position,
    maxFavorablePrice: favorablePrice,
    maxAdversePrice: adversePrice,
    quantity: isClosed ? 0 : remainingQuantity,
    entryFee: Math.max(0, position.entryFee - allocatedEntryFee),
    entrySlippage: Math.max(0, (position.entrySlippage ?? 0) * (position.quantity - quantity) / position.quantity),
    entrySpread: Math.max(0, (position.entrySpread ?? 0) * (position.quantity - quantity) / position.quantity),
    entrySpread: Math.max(0, (position.entrySpread ?? 0) * (position.quantity - quantity) / position.quantity),
    status: isClosed ? 'closed' : 'open',
    closedAt: isClosed ? timestamp : undefined,
  };
  const trade: PaperTrade = {
    id: tradeId,
    positionId: position.id,
    orderId: position.orderId,
    symbol: position.symbol,
    side: position.side,
    quantity,
    entryPrice: position.entryPrice,
    requestedEntryPrice: position.requestedEntryPrice,
    confidenceAtEntry: position.confidenceAtEntry,
    exitPrice: fillPrice,
    fees: allocatedEntryFee + exitFee,
    entryFee: allocatedEntryFee,
    exitFee,
    slippage: allocatedEntrySlippage + exitSlippage,
    entrySlippage: allocatedEntrySlippage,
    exitSlippage,
    spread: entrySpread + exitSpread,
    entrySpread,
    exitSpread,
    realizedPnl,
    executionVersion,
    engineVersions: { ...position.engineVersions, execution: executionVersion },
    openedAt: position.openedAt,
    closedAt: timestamp,
    exitReason,
    maeR,
    mfeR,
  };

  return {
    account: {
      ...account,
      cash: account.cash + releasedCash,
      positions: account.positions.map((candidate) => candidate.id === position.id ? closedPosition : candidate),
      trades: [...account.trades, trade],
    },
    trade,
  };
}

/** The execution simulator only needs a directional decision, not its full audit envelope. */
export type ExecutableTradeDecision = Pick<TradeDecision, 'decision'> & Partial<Omit<TradeDecision, 'decision'>>;
