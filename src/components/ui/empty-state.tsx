import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from '../../lib/ui';

export function EmptyState({ icon: Icon, title, description, action, className }: { icon?: LucideIcon; title: string; description?: ReactNode; action?: ReactNode; className?: string }) {
  return <section className={cx('flex min-h-40 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-surface/50 px-5 py-8 text-center', className)}>
    {Icon && <Icon aria-hidden="true" className="mb-1 h-5 w-5 text-muted-foreground" />}
    <h2 className="text-sm font-semibold text-foreground">{title}</h2>
    {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
    {action}
  </section>;
}
