import { PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CardAction } from '@/components/ui/card';

/**
 * The page's own action, in the header of its card. Focus comes back to it when a row is gone. Disabled
 * without `onClick`, which is how it shows before the first snapshot.
 */
export function CreateButton({ label, onClick }: { label: string; onClick?: () => void }) {
  return (
    <CardAction className="row-span-1 self-center">
      <Button data-focus-fallback={onClick ? '' : undefined} disabled={!onClick} onClick={onClick}>
        <PlusIcon aria-hidden="true" />
        {label}
      </Button>
    </CardAction>
  );
}
