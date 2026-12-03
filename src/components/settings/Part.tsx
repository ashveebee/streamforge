import type { ReactNode } from 'react';
import { Card } from '@/components/ui/Card';

/** A settings section: its own card in a list, or one part of a bigger card (`bare`). */
export function Part({ bare, children }: { bare?: boolean; children: ReactNode }) {
  if (bare) return <div>{children}</div>;
  return (
    <li>
      <Card>{children}</Card>
    </li>
  );
}
