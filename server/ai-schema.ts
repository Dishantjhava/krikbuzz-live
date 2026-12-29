// One vocabulary drives the prompt, JSON schema and strict server validator.
const operations = {
  leader:
    'Find the top run scorer, e.g. "Who made the most runs?" The batter is unknown. Omit player.',
  player:
    'One named batter, e.g. "Gill runs and balls faced". Both stats use one plan. Include the exact full roster name.',
  score: 'Team total and wickets, e.g. "What is the current score?"',
  wicketsTaken: 'Bowling team, e.g. "How many wickets did India take?"',
  wicketsLost: 'Batting team, e.g. "How many wickets did India lose?" Also bare "wickets".',
  boundaries: 'Count fours and sixes together.',
  sixes: 'Count sixes only.',
  fours: 'Count fours only.',
  highestOver: 'Completed over with most runs. Cost to a named team means it bowled.',
  lastOver: 'Most recently completed over.',
  lastFour: 'Combined runs in four most recent completed overs.',
  target: 'Chase target or runs needed to win.',
};
export const tools = Object.keys(operations) as (keyof typeof operations)[];
export const operationGuide = tools.map((key) => key + ': ' + operations[key]).join('\n');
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
                // Keep uniqueness in summaryTask. Provider keyword support can vary.
                minItems: 3,
                maxItems: 3,
              },
              style: { type: 'string', enum: styles },
            },
      },
    },
  };
}
