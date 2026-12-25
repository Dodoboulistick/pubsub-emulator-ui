import { CircleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';

/**
 * Why a request failed, on the page background with the text at full destructive color: the shipped
 * variant puts it at 90% opacity, which is below AA in the light theme. A long text wraps, then scrolls.
 */
export function RequestError({ children }: { children: ReactNode }) {
  return (
    <Alert
      variant="destructive"
      className="max-h-40 overflow-y-auto bg-background *:data-[slot=alert-description]:text-destructive"
    >
      <CircleAlertIcon aria-hidden="true" />
      <AlertDescription className="min-w-0 text-xs [overflow-wrap:anywhere]">{children}</AlertDescription>
    </Alert>
  );
}
