import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { ActivityIcon, LayoutDashboardIcon, RadioTowerIcon } from 'lucide-react';
import { ConnectionBanner, StatusPill } from '@/components/connection';
import { NoTopics, TopicListSkeleton } from '@/components/states';
import { ThemeToggle } from '@/components/theme-toggle';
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
import { useLive } from '../live.ts';

/** A 4px accent bar on the active item, and an accent icon. */
const NAV_ACTIVE =
  'relative data-active:before:absolute data-active:before:inset-y-0 data-active:before:left-0 data-active:before:w-1 data-active:before:bg-primary data-active:[&>svg]:text-primary';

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
    return <NoTopics emulatorHost={status.emulatorHost} projectId={status.projectId} />;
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
              <SidebarMenuItem>
                <SidebarMenuButton
                  className={NAV_ACTIVE}
                  render={
                    <Link to="/" activeOptions={{ exact: true }} activeProps={{ 'aria-current': 'page' }} />
                  }
                >
                  <LayoutDashboardIcon aria-hidden="true" />
                  <span>Dashboard</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  className={NAV_ACTIVE}
                  render={<Link to="/feed" activeProps={{ 'aria-current': 'page' }} />}
                >
                  <ActivityIcon aria-hidden="true" />
                  <span>All topics</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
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

function pageTitle(pathname: string): string {
  if (pathname === '/') return 'Dashboard';
  if (pathname === '/feed') return 'All topics';
  if (pathname.startsWith('/topics/')) {
    const raw = pathname.slice('/topics/'.length);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return 'Pub/Sub Emulator UI';
}

export function AppShell() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const reachable = useLive((s) => s.reachable);
  const status = useLive((s) => s.status);
  return (
    <SidebarProvider className="h-svh">
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4">
          <SidebarTrigger className="lg:hidden" aria-label="Open navigation" />
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{pageTitle(pathname)}</h1>
          <StatusPill reachable={reachable} status={status} />
          <ThemeToggle />
        </header>
        <ConnectionBanner reachable={reachable} status={status} />
        <div className="min-h-0 flex-1 overflow-auto">
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
