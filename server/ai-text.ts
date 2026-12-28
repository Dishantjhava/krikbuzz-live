type Fields = Record<string, unknown>;

// JSON.parse silently keeps the last duplicate. Count members after parsing valid JSON:
// an escaped spelling of the same key still collapses to one member in the reviver.
export function parseUnambiguous(raw: string): unknown {
  let members = 0;
  const parsed = JSON.parse(raw, function (key, value) {
    if (!Array.isArray(this)) members++;
    return value;
  });
  // The reviver also visits the synthetic root. Match whole strings so embedded
  // JSON in a message is counted only when we parse the message itself.
  let keys = 0;
  for (const token of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?/g)) if (token[0].endsWith(':')) keys++;
  if (keys + 1 !== members) throw new SyntaxError('Ambiguous JSON');
  return parsed;
}
export type TextShape = 'response' | 'choices' | 'both' | 'other' | 'none';
type Failure =
  | 'missing_text'
  | 'empty_text'
  | 'text_limit'
  | 'invalid_choice'
  | 'non_text'
  | 'conflicting_text'
  | 'truncated'
  | 'filtered'
  | 'tool_call'
  | 'refusal';
const finishes = ['stop', 'length', 'content_filter', 'tool_calls', 'function_call'] as const;
export type Completion = {
  finishReason?: (typeof finishes)[number] | 'unknown';
  hasFinalText: boolean;
  refusalPresent: boolean;
  toolCallPresent: boolean;
};
type Extraction = { shape: TextShape } & ({ text: string } | { reason: Failure });

function object(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function inspect(
  parts: Fields[],
  text: unknown,
  trace?: { completion?: Completion },
): Failure | undefined {
  const reasons = parts.map((p) => p.finish_reason).filter((r) => r !== undefined);
  const unsafe = reasons.find((r) => r !== 'stop');
  const reason = unsafe === undefined ? reasons[0] : unsafe;
  const finishReason = reasons.length
    ? (finishes.find((r) => r === reason) ?? 'unknown')
    : undefined;
  const refusalPresent = parts.some((p) => p.refusal != null);
  const toolCallPresent =
    parts.some(
      (p) =>
        p.function_call != null ||
        (p.tool_calls != null && (!Array.isArray(p.tool_calls) || p.tool_calls.length > 0)),
    ) ||
    finishReason === 'tool_calls' ||
    finishReason === 'function_call';
  if (trace)
    trace.completion = {
      finishReason,
      hasFinalText: typeof text === 'string' && !!text.trim(),
      refusalPresent,
      toolCallPresent,
    };
  if (refusalPresent) return 'refusal';
  if (toolCallPresent) return 'tool_call';
  if (finishReason === 'length') return 'truncated';
  if (finishReason === 'content_filter') return 'filtered';
  if (finishReason === 'unknown') return 'non_text';
}

function readText(shape: TextShape, text: unknown): Extraction {
  if (typeof text !== 'string') return { shape, reason: 'missing_text' };
  if (text.length > 1800) return { shape, reason: 'text_limit' };
  if (!text.trim()) return { shape, reason: 'empty_text' };
  return { shape, text: text.trim() };
}

// Called only after validating the REST envelope. Never search nested metadata for text.
export function extractText(
  value: unknown,
  allowDirect: boolean,
  trace?: { completion?: Completion },
): Extraction {
  if (!object(value)) return { shape: value == null ? 'none' : 'other', reason: 'missing_text' };
  const direct = Object.hasOwn(value, 'response');
  const chat = Object.hasOwn(value, 'choices');
  const shape = chat ? (direct ? 'both' : 'choices') : direct ? 'response' : 'other';
  if (!chat) {
    const reason = inspect([value], value.response, trace);
    if (reason) return { shape, reason };
    return allowDirect ? readText(shape, value.response) : { shape, reason: 'missing_text' };
  }
  // We request one completion. Do not skip a bad first choice or pick among alternatives.
  const choices = value.choices;
  if (!Array.isArray(choices) || choices.length !== 1 || !object(choices[0]))
    return { shape, reason: 'invalid_choice' };
  const choice = choices[0],
    message = choice.message;
  if (
    !object(message) ||
    (choice.index !== undefined && choice.index !== 0) ||
    (message.role !== undefined && message.role !== 'assistant')
  )
    return { shape, reason: 'invalid_choice' };
  const reason = inspect([value, choice, message], message.content, trace);
  if (reason) return { shape, reason };
  const content = readText(shape, message.content);
  if (!direct || 'reason' in content) return content;
  const other = readText(shape, value.response);
  if ('reason' in other) return other;
  return other.text === content.text ? content : { shape, reason: 'conflicting_text' };
}
