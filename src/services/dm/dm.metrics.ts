import { logger } from '../../utils/logger';

const counters = {
  conversationsCreated: 0,
  messagesSent: 0,
  messagesDeduplicated: 0,
  messagesEdited: 0,
  messagesDeleted: 0,
  reactionsToggled: 0,
  reportsSubmitted: 0,
  rateLimited: 0,
  unauthorized: 0,
  pushSent: 0,
  pushSkipped: 0,
  purgedMessages: 0,
};

export type DmMetric = keyof typeof counters;

export function dmIncr(metric: DmMetric, n = 1): void {
  counters[metric] += n;
}

export function getDmMetrics(): Readonly<typeof counters> {
  return { ...counters };
}

export function resetDmMetrics(): void {
  (Object.keys(counters) as DmMetric[]).forEach((k) => {
    counters[k] = 0;
  });
}

export function logDmMetrics(): void {
  logger.info('[dm] metrics', getDmMetrics());
}
