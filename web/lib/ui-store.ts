// Which panel is open and what was typed in it. It lives outside the routes, so a panel stays open while
// the page below changes, and what was typed survives closing it.
import { create } from 'zustand';
import type { MessageDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';
import { draftFromMessage, emptyDraft, type PublishDraft } from './publish-draft.ts';

/** One panel at a time. */
export type Panel =
  | { kind: 'publish' }
  | { kind: 'create-topic' }
  /** `topicId` is the topic it was opened for, or null. */
  | { kind: 'create-subscription'; topicId: string | null }
  | {
      kind: 'republish';
      /** The message the form was filled from. The same object for as long as this panel is open. */
      source: { topicId: string; messageId: string };
      /** Its own draft, gone when the panel closes. */
      draft: PublishDraft;
      startedInBase64: boolean;
    };

export type UiState = {
  panel: Panel | null;
  /** The publish form, kept for the page's lifetime. */
  draft: PublishDraft;
  /** The copies this page sent again, by topic and message ID. Replaced on change, never mutated. */
  replayed: ReadonlySet<string>;
};

export const useUi = create<UiState>(() => ({ panel: null, draft: emptyDraft(), replayed: new Set() }));

let opener: HTMLElement | null = null;
let returnTo: (() => void) | undefined;

/** The control that had focus when the panel was opened: closing returns focus to it. */
export function panelOpener(): HTMLElement | null {
  return opener;
}

/** Set when the opening screen moves focus itself, because the control that had it will be gone. */
export function panelReturnFocus(): (() => void) | undefined {
  return returnTo;
}

function rememberOpener(returnFocus?: () => void): void {
  opener = typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
  returnTo = returnFocus;
}

/** Opens the publish panel. A topic given here replaces the draft's topic and nothing else. */
export function openPublish(topicId?: string): void {
  rememberOpener();
  useUi.setState((s) => ({
    panel: { kind: 'publish' },
    draft: topicId === undefined ? s.draft : { ...s.draft, topicId },
  }));
}

/** Opens the publish panel filled from a message. The shared draft is not read and not written. */
export function openRepublish(
  message: Pick<MessageDto, 'topicId' | 'messageId' | 'attributes' | 'orderingKey'>,
  bytes: Uint8Array,
  returnFocus?: () => void,
): void {
  rememberOpener(returnFocus);
  const draft = draftFromMessage(message, bytes);
  useUi.setState({
    panel: {
      kind: 'republish',
      source: { topicId: message.topicId, messageId: message.messageId },
      draft,
      startedInBase64: draft.mode === 'base64',
    },
  });
}

/** A new object each time, so a form can tell one opening from the next. */
export function openCreateTopic(): void {
  rememberOpener();
  useUi.setState({ panel: { kind: 'create-topic' } });
}

export function openCreateSubscription(topicId: string | null = null): void {
  rememberOpener();
  useUi.setState({ panel: { kind: 'create-subscription', topicId } });
}

export function closePanel(): void {
  useUi.setState({ panel: null });
}

/** Changes the draft of the open panel. */
export function updateDraft(patch: Partial<PublishDraft>): void {
  useUi.setState((s) =>
    s.panel?.kind === 'republish'
      ? { panel: { ...s.panel, draft: { ...s.panel.draft, ...patch } } }
      : { draft: { ...s.draft, ...patch } },
  );
}

export function resetDraft(): void {
  useUi.setState({ draft: emptyDraft() });
}

const replayedKey = (topicId: string, messageId: string) => JSON.stringify([topicId, messageId]);

export function markReplayed(topicId: string, messageId: string): void {
  useUi.setState((s) => ({ replayed: new Set(s.replayed).add(replayedKey(topicId, messageId)) }));
}

export function isReplayed(state: Pick<UiState, 'replayed'>, topicId: string, messageId: string): boolean {
  return state.replayed.has(replayedKey(topicId, messageId));
}

/**
 * Forgets the copies when the emulator goes to waiting: its message IDs start again when it restarts, so an
 * old mark could name a new message. Call once; returns the unsubscribe function.
 */
export function watchReplayed(): () => void {
  return useLive.subscribe((live, before) => {
    if (live.status?.state !== 'waiting' || before.status?.state === 'waiting') return;
    useUi.setState({ replayed: new Set() });
  });
}
