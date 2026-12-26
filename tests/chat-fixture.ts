import { setTimeout as delay } from 'node:timers/promises';
import type { Moderator } from '../server/moderation.ts';
export const testModerate: Moderator = async (text) => {
  if (text.startsWith('Fixture slow')) await delay(700);
  if (text === 'Fixture outage') return { verdict: 'unavailable', status: 503 };
  if (text === 'Fixture throttle') return { verdict: 'unavailable', status: 429 };
  return { verdict: text === 'Fixture deny' ? 'block' : 'allow', status: 200 };
};
