// How many subscriptions get a message published to a topic. It says only what the listing shows.
import { cn } from '@/lib/utils';
import type { SubscriptionDto } from '../../shared/types.ts';

export type FanOut = {
  count: number;
  /** How many of them have a filter, so may not receive this message. */
  filtered: number;
};

/** The listed subscriptions of a topic. The UI's own taps are never listed. */
export function fanOut(topicId: string, subscriptions: readonly SubscriptionDto[]): FanOut {
  const mine = subscriptions.filter((s) => s.topicId === topicId);
  return { count: mine.length, filtered: mine.filter((s) => s.filter !== null).length };
}

export function FanOutLine({
  topicId,
  subscriptions,
  className,
}: {
  /** null while no topic is picked. */
  topicId: string | null;
  subscriptions: readonly SubscriptionDto[];
  className?: string;
}) {
  const reach = topicId === null ? null : fanOut(topicId, subscriptions);
  return (
    <div role="status" className={cn('min-w-0 text-xs text-muted-foreground', className)}>
      {reach === null ? (
        <p>Pick a topic to see who receives it.</p>
      ) : (
        <>
          <p className={reach.count === 0 ? 'text-warning' : undefined}>
            Will be delivered to {reach.count === 1 ? '1 subscription' : `${reach.count} subscriptions`}
          </p>
          {reach.count === 0 && <p>Only this UI will see it.</p>}
          {reach.filtered > 0 && <p>{reach.filtered} with a filter may not receive it.</p>}
        </>
      )}
    </div>
  );
}
