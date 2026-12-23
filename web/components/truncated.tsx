import type { ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** One line cut with an ellipsis; the whole text is in the tooltip. For names, IDs and filters. */
export function Truncated({ text, className }: { text: string; className?: string }) {
  return (
    <TruncatedAs text={text} element={<span className={`block min-w-0 truncate ${className ?? ''}`} />} />
  );
}

/** The same for any element: a link, a button. `element` gets the text as its content. */
export function TruncatedAs({ text, element }: { text: string; element: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={element}>{text}</TooltipTrigger>
      <TooltipContent className="max-w-sm break-all">{text}</TooltipContent>
    </Tooltip>
  );
}
