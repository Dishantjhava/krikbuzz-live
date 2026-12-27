// Keep the request vocabulary and the server-side allowlist in sync.
export const tools = [
  'leader',
  'player',
  'score',
  'wicketsTaken',
  'wicketsLost',
  'boundaries',
  'sixes',
  'fours',
  'highestOver',
  'lastOver',
  'lastFour',
  'target',
] as const;
export const styles = ['full', 'short'] as const;

export function responseFormat(task: 'ask' | 'summary' | 'commentary', factIds?: string[]) {
  if (task === 'commentary') return;
  if (task === 'summary' && (!factIds || new Set(factIds).size < 3))
    throw Error('Missing recap facts');
  const ask = task === 'ask';
  return {
    type: 'json_schema',
    json_schema: {
      name: ask ? 'match_plan_v1' : 'innings_recap_v1',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ask ? ['tool', 'innings'] : ['ids', 'style'],
        properties: ask
          ? {
              tool: { type: 'string', enum: tools },
              innings: { type: 'integer', enum: [1, 2] },
              player: { type: 'string' },
            }
          : {
              ids: {
                type: 'array',
                items: { type: 'string', enum: factIds },
                minItems: 3,
                maxItems: 3,
                uniqueItems: true,
              },
              style: { type: 'string', enum: styles },
            },
      },
    },
  };
}
