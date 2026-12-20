import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface PopupSelectOption {
  value: string;
  label: string;
}

interface PopupSelectProps {
  id?: string;
  ariaLabel: string;
  value: string;
  options: PopupSelectOption[];
  onChange?: (value: string) => void;
  className?: string;
  disabled?: boolean;
}

export default function PopupSelect({ id, ariaLabel, value, options, onChange, className = '', disabled = false }: PopupSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);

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
    <div ref={rootRef} className={`relative min-w-0 ${className}`}>
      <button id={id} type="button" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open}
        disabled={disabled} onClick={() => setOpen((current) => !current)}
        className="inline-flex min-h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-left text-sm text-text shadow-sm transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-55">
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? value}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && <div role="listbox" aria-label={ariaLabel}
        className="absolute left-0 top-full z-[100] mt-2 max-h-72 min-w-full w-max max-w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-border bg-surface p-1.5 text-text shadow-2xl">
        {options.map((option) => {
          const active = option.value === value;
          return <button key={option.value} type="button" role="option" aria-selected={active}
            onClick={() => { onChange?.(option.value); setOpen(false); }}
            className={`flex w-full min-w-0 items-start gap-2 rounded-lg px-3 py-2.5 text-left text-sm leading-snug transition-colors hover:bg-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${active ? 'bg-primary/10 font-medium text-primary' : 'text-text'}`}>
            <span className="min-w-0 flex-1 whitespace-normal break-words">{option.label}</span>
            {active && <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
          </button>;
        })}
      </div>}
    </div>
  );
}
