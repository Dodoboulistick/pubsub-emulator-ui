export type ConnectionStatus = {
  state: 'waiting' | 'connected';
  emulatorHost: string;
  projectId: string;
};

export type TopicDto = { id: string; observingSince: string | null };

export type MessageDto = {
  seq: number;
  topicId: string;
  messageId: string;
  publishTime: string;
  receivedAt: string;
  orderingKey: string;
  attributes: Record<string, string>;
  preview: string;
  encoding: 'utf8' | 'base64';
  size: number;
  truncated: boolean;
};

export type Snapshot = {
  status: ConnectionStatus;
  topics: TopicDto[];
  messages: MessageDto[];
};

export type LiveEvents = {
  snapshot: Snapshot;
  status: ConnectionStatus;
  topics: TopicDto[];
  messages: MessageDto[];
};
