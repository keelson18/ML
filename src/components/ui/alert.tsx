import type { HTMLAttributes } from 'react';
import { cx } from '../../lib/ui';

const tones = {
  default: 'border-border bg-surface text-text',
  info: 'border-info/25 bg-info/5 text-text',
  warning: 'border-warning/30 bg-warning/10 text-text',
  danger: 'border-danger/30 bg-danger/10 text-text',
  success: 'border-success/30 bg-success/10 text-text',
} as const;

export function Alert({ tone = 'default', className, ...props }: HTMLAttributes<HTMLDivElement> & { tone?: keyof typeof tones }) {
  return <div role={tone === 'danger' ? 'alert' : 'status'} className={cx('relative w-full rounded-lg border p-4 text-sm', tones[tone], className)} {...props} />;
}
