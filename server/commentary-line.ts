import type { Ball, Outcome } from '../shared/cricket.ts';

// Only complete clauses are licensed. In particular a wicket has no dismissal method.
const clauses: Record<Outcome, string[]> = {
  0: [
    'Dot ball',
    'No run',
    'Nothing added',
    'No runs',
    'A dot ball',
    '{bowl} keeps {bat} scoreless on this ball',
  ],
  1: [
    'A single',
    'One run',
    'A single for {bat}',
    '{bat} takes a single',
    '{bat} picks up a run',
    'One for {bat}',
  ],
  2: ['Two runs', 'A pair of runs', 'Two for {bat}', '{bat} picks up two', '{bat} takes two runs'],
  3: ['Three runs', 'Three for {bat}', '{bat} picks up three', '{bat} takes three runs'],
  4: [
    'Four',
    'Boundary for {bat}',
    'Four runs',
    'A four for {bat}',
    '{bat} hits a four',
    'Four for {bat}',
    'Four runs for {bat}',
    'A boundary for {bat}',
  ],
  6: [
    'Six',
    'Six runs',
    'Six for {bat}',
    '{bat} hits a six',
    'A six for {bat}',
    'Six runs for {bat}',
  ],
  W: [
    'Wicket',
    '{bat} is out',
    '{bowl} takes a wicket',
    'A wicket for {bowl}',
    '{bowl} dismisses {bat}',
    '{bat} departs',
  ],
  B: ['One bye', 'A bye', 'One extra from a bye', 'A single bye', 'One run in byes'],
  Nb: [
    'No-ball',
    'One extra from a no-ball',
    'A no-ball',
    'One no-ball',
    '{bowl} delivers a no-ball',
  ],
  Wd: ['Wide', 'One wide', 'One extra from a wide', 'A wide', '{bowl} sends down a wide'],
};

export function linePrompt(b: Ball) {
  const options = clauses[b.outcome];
  // Rotate the examples across deliveries, never select a sentence to display.
  const named = options.filter((p) => p.includes('{'));
  const plain = options.filter((p) => !p.includes('{'));
  const first = named.length ? named : plain;
  return [
    'Write one short cricket commentary line. Recorded outcome: ' + options[0] + '.',
    'Use one clause below. Optionally start with "{bowl} to {bat} — " or "{bat} faces {bowl} — ".',
    'Use each placeholder at most once, literally. End with . or ! No names, digits, extra facts, labels or quotes.',
    'Clauses: ' + JSON.stringify(options),
    'Example: ' + first[(b.seq - 1) % first.length] + '!',
    'Example: {bowl} to {bat} — ' + plain[b.seq % plain.length] + '.',
    'Return only your line.',
  ].join('\n');
}

type Checked =
  | { ok: true; line: string }
  | {
      ok: false;
      reason:
        | 'excessive_length'
        | 'unexpected_format'
        | 'outcome_mismatch'
        | 'unsupported_claim'
        | 'unsupported_phrase';
    };

const licensed = new Map(
  Object.entries(clauses).flatMap(([key, phrases]) =>
    phrases.map((p) => [p.toLowerCase(), key] as const),
  ),
);

export function checkLine(b: Ball, raw: string): Checked {
  if (raw.length > 120) return { ok: false, reason: 'excessive_length' };
  const text = raw
    .trim()
    .replace(/[ \t\u00a0]+/g, ' ')
    .toLowerCase();
  if (!text || /[^\x20-\x7e–—]/.test(text)) return { ok: false, reason: 'unexpected_format' };
  const prefix = /^(\{bowl\} to \{bat\}|\{bat\} faces \{bowl\}) ?[-–—:] ?/.exec(text);
  const phrase = text
    .slice(prefix?.[0].length ?? 0)
    .replace(/ ?[.!]$/, '')
    .replace(/\bno ball\b/g, 'no-ball');
  const outcome = licensed.get(phrase);
  if (!outcome) {
    // These hints only classify rejections. No keyword can authorize a line.
    if (
      /\d|\b(caught|bowled|lbw|stumped|run out|mph|kmh|kph|fifty|century|crowd|record|cover|midwicket|free hit)\b/.test(
        phrase,
      )
    )
      return { ok: false, reason: 'unsupported_claim' };
    if (!phrase || /[^a-z {}-]/.test(phrase)) return { ok: false, reason: 'unexpected_format' };
    return { ok: false, reason: 'unsupported_phrase' };
  }
  if (outcome !== String(b.outcome)) return { ok: false, reason: 'outcome_mismatch' };

  const opening = prefix ? prefix[1] + ' — ' : '';
  const sentence = opening + phrase + (text.endsWith('!') ? '!' : '.');
  const line = sentence
    .replace(/^[a-z]/, (c) => c.toUpperCase())
    .replace(/\{bat\}|\{bowl\}/g, (slot) => (slot === '{bat}' ? b.batter : b.bowler));
  return { ok: true, line };
}
