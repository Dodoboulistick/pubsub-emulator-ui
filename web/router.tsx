import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouteComponent,
  type RouterHistory,
} from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { AppShell } from '@/components/app-shell';
import { type FeedSearch, parseFeedSearch } from './feed/search.ts';
import type { FeedScope } from './live.ts';
import { Dashboard } from './pages/dashboard.tsx';
import { FeedPage } from './pages/feed.tsx';
import { parseSubscriptionsSearch, SubscriptionsPage } from './pages/subscriptions.tsx';
import { TopicsPage } from './pages/topics.tsx';

const ALL: FeedScope = { kind: 'all' };

/** The routes of the app. Tests pass their own history and a root without the shell. */
export function createAppRouter(options: { history?: RouterHistory; root?: RouteComponent } = {}) {
  const rootRoute = createRootRoute({ component: options.root ?? AppShell });

  const dashboardRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Dashboard });

  const feedRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/feed',
    validateSearch: parseFeedSearch,
    component: function AllTopicsRoute() {
      const search = feedRoute.useSearch();
      const navigate = feedRoute.useNavigate();
      const onSearchChange = useCallback(
        (patch: Partial<FeedSearch>) =>
          navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true }),
        [navigate],
      );
      return <FeedPage scope={ALL} search={search} onSearchChange={onSearchChange} />;
    },
  });

  const topicsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/topics',
    component: TopicsPage,
  });

  const topicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/topics/$topicId',
    // A topic's feed has a search text and a selected message, but no topic filter.
    validateSearch: (raw: Record<string, unknown>) => {
      const { topics: _topics, ...rest } = parseFeedSearch(raw);
      return rest;
    },
    component: function TopicRoute() {
      const { topicId } = topicRoute.useParams();
      const search = topicRoute.useSearch();
      const navigate = topicRoute.useNavigate();
      const onSearchChange = useCallback(
        (patch: Partial<FeedSearch>) => {
          const { topics: _topics, ...rest } = patch;
          navigate({ search: (prev) => ({ ...prev, ...rest }), replace: true });
        },
        [navigate],
      );
      const scope = useMemo<FeedScope>(() => ({ kind: 'topic', topicId }), [topicId]);
      return <FeedPage scope={scope} search={search} onSearchChange={onSearchChange} />;
    },
  });

  const subscriptionsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/subscriptions',
    validateSearch: parseSubscriptionsSearch,
    component: function SubscriptionsRoute() {
      const { s } = subscriptionsRoute.useSearch();
      const navigate = subscriptionsRoute.useNavigate();
      const onSelect = useCallback(
        (name: string | null) => navigate({ search: name === null ? {} : { s: name }, replace: true }),
        [navigate],
      );
      return <SubscriptionsPage selected={s ?? null} onSelect={onSelect} />;
    },
  });

  return createRouter({
    routeTree: rootRoute.addChildren([
      dashboardRoute,
      feedRoute,
      topicsRoute,
      topicRoute,
      subscriptionsRoute,
    ]),
    history: options.history,
  });
}

export const router = createAppRouter();

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
