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

export type TopicStatsDto = { id: string; total: number; rate: number; buckets: number[] };

export type StatsDto = {
  /** Server time of this sample; the last bucket is the last completed second before it. */
  at: string;
  subscriptionCount: number;
  observed: number;
  rate: number;
  /** 60 one-second counts, oldest first. */
  buckets: number[];
  topics: TopicStatsDto[];
};

export type Snapshot = {
  /** When this server process started; a different value means a new server with new seq numbers. */
  startedAt: string;
  status: ConnectionStatus;
  topics: TopicDto[];
  messages: MessageDto[];
  stats: StatsDto;
};

export type LiveEvents = {
  snapshot: Snapshot;
  status: ConnectionStatus;
  topics: TopicDto[];
  messages: MessageDto[];
  stats: StatsDto;
};
