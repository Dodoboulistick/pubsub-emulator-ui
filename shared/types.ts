/** The server keeps this many bytes of a payload in a message's `preview`. */
export const PREVIEW_BYTES = 2048;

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
  /** False when the message was too large for the server to keep: only this preview exists. */
  retained: boolean;
};

/** One message with its full payload, for the detail drawer. */
export type MessageDetailDto = MessageDto & {
  /** The whole payload, base64. */
  data: string;
};

/** One subscription of the user's apps, as the emulator reports it. The UI's own taps are never listed. */
export type SubscriptionDto = {
  id: string;
  /** null when the topic was deleted. */
  topicId: string | null;
  /** null means pull. */
  pushEndpoint: string | null;
  ackDeadlineSeconds: number | null;
  ordering: boolean;
  filter: string | null;
  /** Short ID when it is in this project, else the full resource name. */
  deadLetterTopic: string | null;
  maxDeliveryAttempts: number | null;
  retryMinSeconds: number | null;
  retryMaxSeconds: number | null;
  retainAcked: boolean;
  expirationSeconds: number | null;
};

/** Body of POST /api/topics/:topicId/messages. `data` is the payload in base64, whatever was typed. */
export type PublishRequest = { data: string; attributes: Record<string, string>; orderingKey: string };

/** Reply of publish and replay. */
export type PublishedDto = { topicId: string; messageId: string };

/** Body of POST /api/subscriptions. Optional fields are left out when the user leaves them empty. */
export type CreateSubscriptionRequest = {
  name: string;
  topicId: string;
  /** Absent means pull. */
  pushEndpoint?: string;
  ordering?: boolean;
  ackDeadlineSeconds?: number;
  filter?: string;
  /** Short ID of a topic in the same project. */
  deadLetterTopic?: string;
  maxDeliveryAttempts?: number;
  retryMinSeconds?: number;
  retryMaxSeconds?: number;
};

/** Reply of a create. */
export type CreatedDto = { id: string };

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
  subscriptions: SubscriptionDto[];
  messages: MessageDto[];
  stats: StatsDto;
};

export type LiveEvents = {
  snapshot: Snapshot;
  status: ConnectionStatus;
  topics: TopicDto[];
  subscriptions: SubscriptionDto[];
  messages: MessageDto[];
  stats: StatsDto;
};
