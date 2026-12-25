import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import {
  ActivityIcon,
  HashIcon,
  InboxIcon,
  LayoutDashboardIcon,
  RadioTowerIcon,
  SendIcon,
} from 'lucide-react';
import { ConnectionBanner, StatusPill } from '@/components/connection';
import { CreateSubscriptionPanel } from '@/components/create-subscription-panel';
import { CreateTopicPanel } from '@/components/create-topic-panel';
import { PublishPanel } from '@/components/publish-panel';
import { NoTopics, TopicListSkeleton } from '@/components/states';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatCompact } from '@/lib/format';
import { openPublish } from '@/lib/ui-store';
import { useLive } from '../live.ts';

/**
 * A 4px accent bar on the active item, an accent icon and the active background. The router marks the
 * active link with aria-current (the buttons here are links), so the styles key on that, not on data-active.
 */
const NAV_ACTIVE =
  'relative aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-semibold aria-[current=page]:before:absolute aria-[current=page]:before:inset-y-0 aria-[current=page]:before:left-0 aria-[current=page]:before:w-1 aria-[current=page]:before:bg-primary aria-[current=page]:[&>svg]:text-primary';

/**
 * The main navigation, in order. `exact` keeps an item from lighting up for the routes below it:
 * /topics/orders is a feed, not the Topics list.
 */
export const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboardIcon, exact: true },
  { to: '/feed', label: 'All topics', icon: ActivityIcon, exact: false },
  { to: '/topics', label: 'Topics', icon: HashIcon, exact: true },
  { to: '/subscriptions', label: 'Subscriptions', icon: InboxIcon, exact: false },
] as const;

function Truncated({ text, className }: { text: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={`min-w-0 flex-1 truncate ${className ?? ''}`} />}>
        {text}
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

function TopicQuickList() {
  const topics = useLive((s) => s.topics);
  const stats = useLive((s) => s.stats);
  const status = useLive((s) => s.status);
  if (!status || !stats) return <TopicListSkeleton />;
  if (topics.length === 0)
    return <NoTopics compact emulatorHost={status.emulatorHost} projectId={status.projectId} />;
  const byId = new Map(stats.topics.map((t) => [t.id, t]));
  return (
    <SidebarMenu>
      {topics.map((t) => {
        const s = byId.get(t.id);
        const recent = (s?.buckets.slice(-2) ?? []).some((n) => n > 0);
        return (
          <SidebarMenuItem key={t.id}>
            <SidebarMenuButton
              className={NAV_ACTIVE}
              render={
                <Link
                  to="/topics/$topicId"
                  params={{ topicId: t.id }}
                  activeProps={{ 'aria-current': 'page' }}
                />
              }
            >
              <span
                className={`size-2 shrink-0 rounded-full ${recent ? 'bg-primary' : 'bg-transparent'}`}
                aria-hidden="true"
              />
              <Truncated text={t.id} className="font-mono text-xs" />
              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {formatCompact(s?.total ?? 0)}
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

function AppSidebar() {
  const status = useLive((s) => s.status);
  return (
    <Sidebar>
      <SidebarHeader className="h-14 flex-row items-center gap-2 border-b px-4">
        <RadioTowerIcon className="size-4" aria-hidden="true" />
        <span className="truncate text-sm font-semibold">Pub/Sub Emulator UI</span>
      </SidebarHeader>
      <SidebarContent className="gap-0 overflow-hidden">
        <SidebarGroup>
          <nav aria-label="Main">
            <SidebarMenu>
              {NAV_ITEMS.map(({ to, label, icon: Icon, exact }) => (
                <SidebarMenuItem key={to}>
                  <SidebarMenuButton
                    className={NAV_ACTIVE}
                    render={
                      <Link to={to} activeOptions={{ exact }} activeProps={{ 'aria-current': 'page' }} />
                    }
                  >
                    <Icon aria-hidden="true" />
                    <span>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </nav>
        </SidebarGroup>
        <Separator />
        <SidebarGroup className="min-h-0 flex-1 pb-0">
          <SidebarGroupLabel className="text-xs font-semibold">Topics</SidebarGroupLabel>
          <ScrollArea className="min-h-0 flex-1">
            <TopicQuickList />
          </ScrollArea>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="gap-2 border-t p-4">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-muted-foreground">Emulator</div>
          <div className="truncate font-mono text-xs">{status?.emulatorHost ?? '-'}</div>
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold text-muted-foreground">Project</div>
          <div className="truncate font-mono text-xs">{status?.projectId ?? '-'}</div>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

/** The topic of a `/topics/$topicId` path, decoded, or undefined on every other page. */
function topicOfPath(pathname: string): string | undefined {
  if (!pathname.startsWith('/topics/')) return undefined;
  const raw = pathname.slice('/topics/'.length);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function pageTitle(pathname: string): string {
  if (pathname === '/') return 'Dashboard';
  if (pathname === '/feed') return 'All topics';
  if (pathname === '/topics') return 'Topics';
  if (pathname === '/subscriptions') return 'Subscriptions';
  return topicOfPath(pathname) ?? 'Pub/Sub Emulator UI';
}

export function AppShell() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const reachable = useLive((s) => s.reachable);
  const status = useLive((s) => s.status);
  const loaded = useLive((s) => s.startedAt !== null);
  return (
    <SidebarProvider className="h-svh">
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4">
          <Tooltip>
            <TooltipTrigger render={<SidebarTrigger className="lg:hidden" aria-label="Open navigation" />} />
            <TooltipContent>Open navigation</TooltipContent>
          </Tooltip>
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{pageTitle(pathname)}</h1>
          <Button variant="outline" disabled={!loaded} onClick={() => openPublish(topicOfPath(pathname))}>
            <SendIcon aria-hidden="true" />
            Publish message
          </Button>
          <StatusPill reachable={reachable} status={status} />
          <ThemeToggle />
        </header>
        <ConnectionBanner reachable={reachable} status={status} />
        <div className="min-h-0 flex-1 overflow-auto">
          <Outlet />
        </div>
        <PublishPanel />
        <CreateTopicPanel />
        <CreateSubscriptionPanel />
      </SidebarInset>
    </SidebarProvider>
  );
}
