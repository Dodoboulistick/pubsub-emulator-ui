import { HashIcon } from 'lucide-react';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';

/** Shown by the sidebar list and the dashboard table when the emulator has no topics. */
export function NoTopics({ emulatorHost, projectId }: { emulatorHost: string; projectId: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <HashIcon className="size-5" aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-lg font-semibold">No topics yet</EmptyTitle>
        <EmptyDescription>
          Topics show up here as soon as an app creates one on{' '}
          <span className="font-mono text-xs">{emulatorHost}</span> in project{' '}
          <span className="font-mono text-xs">{projectId}</span>. If your apps use another project, restart
          with --project &lt;id&gt;.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Quick-list rows before the first snapshot: same 32px rows as the real list, no text. */
export function TopicListSkeleton() {
  return (
    <div className="flex flex-col gap-1 p-2" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-8 w-full" />
      ))}
    </div>
  );
}
