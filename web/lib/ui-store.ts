// Which panel is open and what was typed in it. It lives outside the routes, so a panel stays open while
// the page below changes, and what was typed survives closing it.
import { create } from 'zustand';
import { emptyDraft, type PublishDraft } from './publish-draft.ts';

/** One panel at a time. */
export type Panel = { kind: 'publish' };

export type UiState = {
  panel: Panel | null;
  /** The publish form, kept for the page's lifetime. */
  draft: PublishDraft;
};

export const useUi = create<UiState>(() => ({ panel: null, draft: emptyDraft() }));

let opener: HTMLElement | null = null;

/** The control that had focus when the panel was opened: closing returns focus to it. */
export function panelOpener(): HTMLElement | null {
  return opener;
}

/** Opens the publish panel. A topic given here replaces the draft's topic and nothing else. */
export function openPublish(topicId?: string): void {
  const active = typeof document === 'undefined' ? null : document.activeElement;
  opener = active as HTMLElement | null;
  useUi.setState((s) => ({
    panel: { kind: 'publish' },
    draft: topicId === undefined ? s.draft : { ...s.draft, topicId },
  }));
}

export function closePanel(): void {
  useUi.setState({ panel: null });
}

export function updateDraft(patch: Partial<PublishDraft>): void {
  useUi.setState((s) => ({ draft: { ...s.draft, ...patch } }));
}

export function resetDraft(): void {
  useUi.setState({ draft: emptyDraft() });
}
