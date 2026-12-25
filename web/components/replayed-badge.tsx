import { RotateCcwIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { isReplayed, useUi } from '@/lib/ui-store';

/**
 * Marks a copy this page sent again. It reads the store itself: feed rows are memoized on the message, and
 * the reply that names the copy can arrive after the copy does.
 */
export function ReplayedBadge({ topicId, messageId }: { topicId: string; messageId: string }) {
  const replayed = useUi((s) => isReplayed(s, topicId, messageId));
  if (!replayed) return null;
  return (
    <Badge variant="outline" className="shrink-0 font-sans">
      <RotateCcwIcon aria-hidden="true" />
      replayed
    </Badge>
  );
}
