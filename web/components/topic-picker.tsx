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
};

/** One topic out of the listed ones, searchable by typing. */
export function TopicPicker({
  id,
  topics,
  value,
  onChange,
  inputRef,
  invalid,
  describedBy,
  onBlur,
}: TopicPickerProps) {
  return (
    <Combobox items={[...topics]} value={value} onValueChange={(next) => onChange(next as string | null)}>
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
              <Truncated text={topicId} className="flex-1 font-mono text-xs" />
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
