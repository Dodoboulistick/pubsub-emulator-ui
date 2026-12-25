import type { Ref } from 'react';
import { Truncated } from '@/components/truncated';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox';

export type TopicPickerProps = {
  id: string;
  topics: readonly string[];
  value: string | null;
  onChange: (topicId: string | null) => void;
  inputRef?: Ref<HTMLInputElement>;
  invalid?: boolean;
  /** The id of the error text under the field. */
  describedBy?: string;
  onBlur?: () => void;
  /** Adds an item above the topics that stands for no topic; the value is then null. */
  noneLabel?: string;
};

/** The value of that item: no topic can have this name. */
const NONE = '';

/** One topic out of the listed ones, or none, searchable by typing. */
export function TopicPicker({
  id,
  topics,
  value,
  onChange,
  inputRef,
  invalid,
  describedBy,
  onBlur,
  noneLabel,
}: TopicPickerProps) {
  const withNone = noneLabel !== undefined;
  return (
    <Combobox
      items={withNone ? [NONE, ...topics] : [...topics]}
      value={withNone ? (value ?? NONE) : value}
      onValueChange={(next) => onChange(next === NONE ? null : (next as string | null))}
      itemToStringLabel={(item: string) => (item === NONE ? (noneLabel ?? '') : item)}
    >
      <ComboboxInput
        id={id}
        ref={inputRef}
        placeholder="Pick a topic"
        title={value ?? undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onBlur={onBlur}
        className="w-full [&_input]:font-mono [&_input]:text-xs"
      />
      <ComboboxContent>
        <ComboboxEmpty>
          {topics.length === 0 ? 'No topics yet. Create one on the Topics page.' : 'No topics found'}
        </ComboboxEmpty>
        <ComboboxList>
          {(topicId: string) => (
            <ComboboxItem key={topicId} value={topicId}>
              {topicId === NONE ? (
                <span className="flex-1 text-xs">{noneLabel}</span>
              ) : (
                <Truncated text={topicId} className="flex-1 font-mono text-xs" />
              )}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
