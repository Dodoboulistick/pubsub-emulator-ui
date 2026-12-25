import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** A delete icon is muted until it is pointed at or focused. */
export const DELETE_ICON = 'hover:text-destructive focus-visible:text-destructive';

/** One icon button of a table row, named by its label and tooltip. */
export function RowAction({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className={cn('text-muted-foreground', className)}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className="max-w-sm break-all">{label}</TooltipContent>
    </Tooltip>
  );
}
