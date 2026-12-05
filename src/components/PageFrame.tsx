import { useId, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

interface Props {
  title: string;
  eyebrow: string;
  description: ReactNode;
  icon: LucideIcon;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

export default function PageFrame({ title, eyebrow, description, icon: Icon, actions, className, children }: Props) {
  const titleId = `page-title-${useId()}`;
  const descriptionId = `${titleId}-description`;
  return (
    <section className={`page-frame${className ? ` ${className}` : ''}`} aria-labelledby={titleId}>
      <header className="page-heading">
        <div className="page-heading-copy"><div className="page-eyebrow"><Icon aria-hidden="true" className="w-3.5 h-3.5" /> {eyebrow}</div><h1 id={titleId} aria-describedby={descriptionId}>{title}</h1><p id={descriptionId}>{description}</p></div>
        {actions && <div className="page-heading-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}
