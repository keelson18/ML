import type { HTMLAttributes } from 'react';
import { cx } from '../../lib/ui';

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden="true" className={cx('motion-safe:animate-pulse rounded-md bg-muted/20', className)} {...props} />;
}
