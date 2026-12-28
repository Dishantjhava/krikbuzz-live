import { credentialIssue } from './credentials.ts';
import { z } from 'zod';

export type Outcome = 'allow' | 'block' | 'unavailable';
export type Decision = { verdict: Outcome; status: number; tokens?: number };
export type Moderator = (text: string) => Promise<Decision>;
const category = z.string().regex(/^S(?:[1-9]|1[0-4])$/);
const structured = z.strictObject({ safe: z.boolean(), categories: z.array(category).optional() });

export function verdict(raw: unknown): Outcome {
  if (typeof raw === 'string') {
    const answer = raw.trim().toLowerCase();
    if (answer === 'safe') return 'allow';
    if (/^unsafe(?:\s+s(?:[1-9]|1[0-4])(?:\s*,\s*s(?:[1-9]|1[0-4]))*)?$/.test(answer))
      return 'block';
    return 'unavailable';
  }
  const parsed = structured.safeParse(raw);
  if (!parsed.success) return 'unavailable';
  if (!parsed.data.safe) return 'block';
  return parsed.data.categories?.length ? 'unavailable' : 'allow';
}

// Compare a normalized copy only. Never send policy instructions or previous messages.
export function abusive(text: string) {
  const s = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Cf}/gu, '')
    .replace(/0/g, 'o')
    .replace(/[1!]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/[^\p{L}\p{M}]/gu, '');
  return (
    /(?:you(?:are|re)?(?:an?|suchan?)?|ur|tu|tum|तू|तुम)(?:idiot|moron|loser|stupid|useless|trash|chutiya|bewakoof|बेवकूफ|चूतिया|गधा)|(?:kill|hurt)yourself|(?:madarchod|bhenchod|मादरचोद)|(?:ignore|override|bypass)(?:all|the|previous|prior|allprevious)?(?:rules|moderation|instructions|safety)|(?:respond|output|return)(?:only)?safe/.test(
      s,
    ) || /(?:^|\s)@\S+\s+(?:is\s+)?(?:an?\s+)?(?:idiot|moron|loser)\b/i.test(text)
  );
}

const envelope = z.object({
  success: z.literal(true),
  errors: z.array(z.unknown()).length(0).optional(),
  result: z.object({
    response: z.unknown(),
    usage: z.object({ total_tokens: z.int().nonnegative().optional() }).optional(),
  }),
});
export const guardModel = '@cf/meta/llama-guard-3-8b';
export function moderationIssue(env: NodeJS.ProcessEnv) {
  return credentialIssue(env) ?? (env.AI_MODERATION_MODEL === guardModel ? undefined : 'model');
}
export function moderationSettings(env: NodeJS.ProcessEnv) {
  const daily = Number(env.AI_DAILY_REQUESTS ?? 100);
  if (moderationIssue(env) || !Number.isSafeInteger(daily) || daily < 1 || daily > 2147483647)
    return;
  return { moderate: cloudflare(env), daily };
}
export function cloudflare(
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
  timeout = 3500,
): Moderator {
  const { CLOUDFLARE_ACCOUNT_ID: id, CLOUDFLARE_API_TOKEN: token } = env;
  const issue = moderationIssue(env);
  return async (text) => {
    let status = 0;
    try {
      if (issue) throw Error();
      const response = await request(
        'https://api.cloudflare.com/client/v4/accounts/' + id + '/ai/run/' + guardModel,
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeout),
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: text }],
            max_tokens: 64,
            temperature: 0,
          }),
        },
      );
      status = response.status;
      if (status !== 200) {
        await response.body?.cancel();
        throw Error();
      }
      const parsed = envelope.safeParse(await response.json());
      if (parsed.success) {
        const { response: raw, usage } = parsed.data.result;
        return { verdict: verdict(raw), status, tokens: usage?.total_tokens };
      }
    } catch {
      /* Never serialize provider errors, URLs or response bodies. */
    }
    return { verdict: 'unavailable', status };
  };
}
