import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { formatDuration } from '@/lib/format';
import type { SubscriptionDto } from '../../shared/types.ts';

const DASH = '\u2014';
/** Pub/Sub's own name for the topic of a subscription whose topic was deleted. */
const DELETED_TOPIC = '_deleted-topic_';

type Field = { caption: string; value: string | null };

/** Every config field the emulator returned, in the order of the UI-SPEC. The push endpoint only for push. */
export function configFields(s: SubscriptionDto): Field[] {
  const duration = (n: number | null) => (n === null ? null : formatDuration(n));
  const fields: Field[] = [
    { caption: 'Name', value: s.id },
    { caption: 'Topic', value: s.topicId ?? DELETED_TOPIC },
    { caption: 'Delivery type', value: s.pushEndpoint === null ? 'Pull' : 'Push' },
  ];
  if (s.pushEndpoint !== null) fields.push({ caption: 'Push endpoint', value: s.pushEndpoint });
  fields.push(
    { caption: 'Ack deadline', value: duration(s.ackDeadlineSeconds) },
    { caption: 'Message ordering', value: s.ordering ? 'On' : 'Off' },
    { caption: 'Filter', value: s.filter },
    { caption: 'Dead-letter topic', value: s.deadLetterTopic },
    {
      caption: 'Max delivery attempts',
      value: s.maxDeliveryAttempts === null ? null : String(s.maxDeliveryAttempts),
    },
    { caption: 'Retry minimum backoff', value: duration(s.retryMinSeconds) },
    { caption: 'Retry maximum backoff', value: duration(s.retryMaxSeconds) },
    { caption: 'Retain acknowledged messages', value: s.retainAcked ? 'Yes' : 'No' },
    { caption: 'Expiration', value: duration(s.expirationSeconds) },
  );
  return fields;
}

/**
 * The config exactly as the emulator returned it, as caption and value pairs. Every value is React text:
 * a push endpoint is never a link, so a `javascript:` URL cannot run. Long values wrap.
 */
export function SubscriptionConfig({ subscription }: { subscription: SubscriptionDto }) {
  return (
    <dl className="flex flex-col gap-4 px-4 pb-4">
      {configFields(subscription).map((f) => (
        <div key={f.caption} className="flex flex-col gap-1">
          <dt className="text-xs font-semibold text-muted-foreground">{f.caption}</dt>
          <dd className="font-mono text-xs [overflow-wrap:anywhere]">
            {f.value === null || f.value === '' ? (
              <span className="text-muted-foreground">{DASH}</span>
            ) : (
              f.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The sheet on the right. Closing it clears the selection, and focus returns to the row that opened it. */
export function SubscriptionPanel({
  subscription,
  onClose,
}: {
  subscription: SubscriptionDto | undefined;
  onClose: () => void;
}) {
  const id = subscription?.id;
  return (
    <Sheet open={subscription !== undefined} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        finalFocus={() => {
          if (id === undefined) return true;
          const rows = document.querySelectorAll<HTMLElement>('[data-subscription]');
          return [...rows].find((r) => r.dataset.subscription === id) ?? true;
        }}
        className="gap-0 overflow-y-auto data-[side=right]:sm:max-w-md"
      >
        <SheetHeader className="h-14 justify-center border-b py-0 pr-12">
          <SheetTitle className="text-sm font-semibold">Subscription</SheetTitle>
          <SheetDescription className="sr-only">
            The configuration the emulator returned for this subscription.
          </SheetDescription>
        </SheetHeader>
        <div className="pt-4">{subscription && <SubscriptionConfig subscription={subscription} />}</div>
      </SheetContent>
    </Sheet>
  );
}
