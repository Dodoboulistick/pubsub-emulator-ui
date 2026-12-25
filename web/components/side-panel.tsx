import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { panelOpener, panelReturnFocus } from '@/lib/ui-store';

export type SidePanelProps = {
  open: boolean;
  title: string;
  /** Muted text under the title. */
  subtitle?: ReactNode;
  /** A control in the header, left of the close button. */
  headerAction?: ReactNode;
  /** Without a footer, the children bring their own PanelContent. */
  footer?: ReactNode;
  /** Shown above the footer, outside the scrolling body. */
  error?: ReactNode;
  initialFocus?: ComponentProps<typeof SheetContent>['initialFocus'];
  /** The primary button, also on Cmd/Ctrl+Enter anywhere in the panel. */
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
};

/** Back to the control that opened the panel, or to the page's fallback when that one is gone. */
function returnFocus(): HTMLElement | boolean {
  const back = panelReturnFocus();
  if (back) {
    // A frame later, so that the closing panel does not take focus away again.
    requestAnimationFrame(back);
    return false;
  }
  const opener = panelOpener();
  if (opener?.isConnected && opener !== document.body) return opener;
  return document.querySelector<HTMLElement>('[data-focus-fallback]') ?? true;
}

/** What is under the header: the scrolling body, then an error, then the fixed footer. */
export function PanelContent({
  error,
  footer,
  children,
}: {
  error?: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 *:shrink-0">{children}</div>
      {error && <div className="shrink-0 px-4 pb-4">{error}</div>}
      <div className="flex shrink-0 items-center justify-end gap-4 border-t p-4">{footer}</div>
    </>
  );
}

/**
 * The shell of every panel on the right: a header, a scrolling body and a fixed footer. It closes with
 * Esc or its close button only, so a stray click cannot lose what was typed, and the feed behind it is
 * not blurred.
 */
export function SidePanel({
  open,
  title,
  subtitle,
  headerAction,
  footer,
  error,
  initialFocus,
  onSubmit,
  onClose,
  children,
}: SidePanelProps) {
  // Capture, so a list that is open in the panel does not also take the Enter.
  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    e.stopPropagation();
    // A held key must not send again and again.
    if (!e.repeat) onSubmit();
  };
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()} disablePointerDismissal>
      <SheetContent
        side="right"
        overlayClassName="supports-backdrop-filter:backdrop-blur-none"
        className="gap-0 data-[side=right]:sm:max-w-[480px]"
        initialFocus={initialFocus}
        finalFocus={returnFocus}
        onKeyDownCapture={onKeyDownCapture}
      >
        <SheetHeader className="h-14 shrink-0 flex-row items-center gap-2 border-b py-0 pr-12">
          <div className="min-w-0 flex-1">
            <SheetTitle className="text-sm font-semibold">{title}</SheetTitle>
            {subtitle && <SheetDescription className="truncate text-xs">{subtitle}</SheetDescription>}
          </div>
          {headerAction}
        </SheetHeader>
        {footer === undefined ? (
          children
        ) : (
          <PanelContent error={error} footer={footer}>
            {children}
          </PanelContent>
        )}
      </SheetContent>
    </Sheet>
  );
}
