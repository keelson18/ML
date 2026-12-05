import { createContext, useContext, useId, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from '../../lib/ui';

interface TabsContextValue { value: string; onValueChange: (value: string) => void; id: string }
const TabsContext = createContext<TabsContextValue | null>(null);

function useTabs() {
  const context = useContext(TabsContext);
  if (!context) throw new Error('Tabs components must be rendered inside Tabs.');
  return context;
}

export function Tabs({ value, onValueChange, className, children }: { value: string; onValueChange: (value: string) => void; className?: string; children: ReactNode }) {
  const id = useId();
  return <TabsContext.Provider value={{ value, onValueChange, id }}><div className={className}>{children}</div></TabsContext.Provider>;
}

export function TabsList({ className, 'aria-label': ariaLabel, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div role="tablist" aria-label={ariaLabel} aria-orientation="horizontal" className={cx('inline-flex items-center gap-1 rounded-lg border border-border bg-surface p-1', className)} {...props} />;
}

export function TabsTrigger({ value, className, children, onKeyDown, ...props }: Omit<HTMLAttributes<HTMLButtonElement>, 'value'> & { value: string; children: ReactNode }) {
  const tabs = useTabs();
  const selected = tabs.value === value;
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const list = event.currentTarget.closest('[role="tablist"]');
    const triggers = [...(list?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    const current = triggers.indexOf(event.currentTarget);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? triggers.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : -1) + triggers.length) % triggers.length;
    const target = triggers[next];
    if (target) {
      target.focus();
      const nextValue = target.dataset.value;
      if (nextValue) tabs.onValueChange(nextValue);
    }
  };
  return <button type="button" role="tab" aria-selected={selected} aria-controls={`${tabs.id}-panel`} id={`${tabs.id}-tab-${value}`} tabIndex={selected ? 0 : -1} data-value={value} onClick={() => tabs.onValueChange(value)} onKeyDown={onTabKeyDown} className={cx('inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-sm', className)} {...props}>{children}</button>;
}

export function TabsContent({ value, className, ...props }: HTMLAttributes<HTMLDivElement> & { value: string }) {
  const tabs = useTabs();
  return <div role="tabpanel" id={`${tabs.id}-panel`} aria-labelledby={`${tabs.id}-tab-${value}`} hidden={tabs.value !== value} tabIndex={0} className={cx('mt-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)} {...props} />;
}
