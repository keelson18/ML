import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight, BarChart3, Bitcoin, Check, ChevronDown, Pickaxe,
  Search, TrendingUp, X, type LucideIcon,
} from 'lucide-react';
import type { MarketType, Timeframe } from '../../lib/types';
import { MARKET_TYPES, TIMEFRAMES } from '../../lib/types';
import PopupSelect from './PopupSelect';

const MARKET_ICONS: Record<MarketType, LucideIcon> = {
  crypto: Bitcoin,
  forex: ArrowLeftRight,
  commodity: Pickaxe,
  index: BarChart3,
  stock: TrendingUp,
};

interface CommonProps {
  id?: string;
  className?: string;
  ariaLabel: string;
}

export function MarketTypeSelect({ id, className, ariaLabel, value, onChange, showIcon = false }: CommonProps & {
  value: MarketType;
  onChange: (value: MarketType) => void;
  showIcon?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const Icon = MARKET_ICONS[value];
  const selected = MARKET_TYPES.find((item) => item.value === value);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <button id={id} type="button" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} title={selected?.label ?? 'Markets'}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex w-full min-w-0 items-center justify-between gap-2 ${className ?? 'rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text hover:border-primary/50'}`}>
        {showIcon && <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? 'Markets'}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div role="listbox" aria-label={ariaLabel}
        className="absolute left-0 top-full z-[80] mt-2 min-w-48 overflow-hidden rounded-xl border border-border bg-surface p-1.5 shadow-2xl">
        {MARKET_TYPES.map((item) => {
          const ItemIcon = MARKET_ICONS[item.value];
          const active = item.value === value;
          return <button key={item.value} type="button" role="option" aria-selected={active}
            onClick={() => { onChange(item.value); setOpen(false); }}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-bg ${active ? 'bg-primary/10 text-primary' : 'text-text'}`}>
            <ItemIcon className="h-4 w-4" aria-hidden="true" />
            <span className="flex-1">{item.label}</span>
            {active && <Check className="h-4 w-4" />}
          </button>;
        })}
      </div>}
    </div>
  );
}

export function MarketSymbolSelect({ id, className, ariaLabel, value, onChange, markets }: CommonProps & {
  value: string;
  onChange: (symbol: string) => void;
  markets: Array<{ symbol: string; label: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = markets.find((market) => market.symbol === value);
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return markets.filter((market) => !normalized
      || market.symbol.toLowerCase().includes(normalized)
      || market.label.toLowerCase().includes(normalized));
  }, [markets, query]);
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const choose = (symbol: string) => {
    onChange(symbol);
    setOpen(false);
    setQuery('');
  };
  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <button id={id} type="button" aria-label={ariaLabel} aria-haspopup="dialog" aria-expanded={open} title={selected?.label ?? value ?? 'Select market'}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex w-full min-w-0 items-center justify-between gap-2 ${className ?? 'rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium text-text hover:border-primary/50'}`}>
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? value ?? 'Select market'}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div role="dialog" aria-label={ariaLabel}
        className="absolute left-0 top-full z-[90] mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border bg-surface shadow-2xl">
        <div className="border-b border-border p-3">
          <div className="mb-2 flex items-center justify-between">
            <div><p className="text-sm font-semibold text-text">Select market</p><p className="text-[11px] text-muted">{markets.length} instruments in this category</p></div>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close market selector" className="rounded-lg p-1.5 text-muted hover:bg-bg hover:text-text"><X className="h-4 w-4" /></button>
          </div>
          <label className="flex items-center gap-2 rounded-lg border border-border bg-bg px-3 py-2">
            <Search className="h-4 w-4 shrink-0 text-muted" />
            <input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder="Search symbol or name" aria-label="Search markets"
              className="min-w-0 flex-1 bg-transparent text-sm text-text outline-none placeholder:text-muted" />
            {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="text-muted hover:text-text"><X className="h-3.5 w-3.5" /></button>}
          </label>
        </div>
        <div className="max-h-72 overflow-y-auto p-1.5" role="listbox" aria-label="Available markets">
          {filtered.map((market) => {
            const active = market.symbol === value;
            return <button key={market.symbol} type="button" role="option" aria-selected={active}
              onClick={() => choose(market.symbol)}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-bg ${active ? 'bg-primary/10' : ''}`}>
              <span className="min-w-0 flex-1"><span className={`block text-sm font-semibold ${active ? 'text-primary' : 'text-text'}`}>{market.symbol}</span><span className="block truncate text-xs text-muted">{market.label}</span></span>
              {active && <Check className="h-4 w-4 shrink-0 text-primary" />}
            </button>;
          })}
          {!filtered.length && <p className="px-3 py-8 text-center text-sm text-muted">No markets match “{query}”.</p>}
        </div>
      </div>}
    </div>
  );
}

export function TimeframeSelect({ id, className, ariaLabel, value, onChange }: CommonProps & {
  value: Timeframe;
  onChange: (timeframe: Timeframe) => void;
}) {
  return (
    <PopupSelect id={id} ariaLabel={ariaLabel} value={value} onChange={(next) => onChange(next as Timeframe)}
      className={className} options={TIMEFRAMES.map((item) => ({ value: item.value, label: item.label }))} />
  );
}

export function TimeframeButtons({ value, onChange, ariaLabel = 'Chart timeframe' }: {
  value: Timeframe;
  onChange: (timeframe: Timeframe) => void;
  ariaLabel?: string;
}) {
  return (
    <div className="dashboard-timeframes" aria-label={ariaLabel}>
      {TIMEFRAMES.map((item) => (
        <button key={item.value} type="button" onClick={() => onChange(item.value)} aria-pressed={value === item.value} className={value === item.value ? 'is-active' : ''}>
          {item.label}
        </button>
      ))}
    </div>
  );
}
