import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { AppShell } from '@/components/app-shell';
import { Dashboard } from './pages/dashboard.tsx';
import { TopicFeed } from './pages/topic-feed.tsx';

const rootRoute = createRootRoute({ component: AppShell });

const dashboardRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Dashboard });

const topicRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/topics/$topicId',
  component: function TopicRoute() {
    const { topicId } = topicRoute.useParams();
    return <TopicFeed topicId={topicId} />;
  },
});

export const router = createRouter({ routeTree: rootRoute.addChildren([dashboardRoute, topicRoute]) });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
