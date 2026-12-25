import { toast } from 'sonner';

/** A toast at the bottom left, so it never covers the footer of a panel. A long name wraps. */
export function notify(text: string): void {
  toast(<span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>, { position: 'bottom-left' });
}
