import { RouterProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { watchRecovery } from '@/components/connection';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { initTheme, useTheme } from '@/lib/theme';
import { watchReplayed } from '@/lib/ui-store';
import { connectLive } from './live.ts';
import { router } from './router.tsx';
import './styles.css';

function ThemedToaster() {
  const { resolved } = useTheme();
  return <Toaster theme={resolved} position="bottom-right" />;
}

const root = document.getElementById('root');
if (root) {
  initTheme();
  watchRecovery();
  watchReplayed();
  connectLive();
  createRoot(root).render(
    <TooltipProvider>
      <RouterProvider router={router} />
      <ThemedToaster />
    </TooltipProvider>,
  );
}
