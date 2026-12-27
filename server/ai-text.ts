type Fields = Record<string, unknown>;
export type TextShape = 'response' | 'choices' | 'both' | 'other' | 'none';
type Failure =
  'missing_text' | 'empty_text' | 'text_limit' | 'invalid_choice' | 'non_text' | 'conflicting_text';
type Extraction = { shape: TextShape } & ({ text: string } | { reason: Failure });

function object(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonText(value: Fields) {
  return (
    value.refusal != null ||
    value.function_call != null ||
    (value.tool_calls != null &&
      (!Array.isArray(value.tool_calls) || value.tool_calls.length > 0)) ||
    (value.finish_reason !== undefined && value.finish_reason !== 'stop')
  );
}

function readText(shape: TextShape, text: unknown): Extraction {
  if (typeof text !== 'string') return { shape, reason: 'missing_text' };
  if (text.length > 1800) return { shape, reason: 'text_limit' };
  if (!text.trim()) return { shape, reason: 'empty_text' };
  return { shape, text: text.trim() };
}

// Called only after validating the REST envelope. Never search nested metadata for text.
export function extractText(value: unknown, allowDirect: boolean): Extraction {
  if (!object(value)) return { shape: value == null ? 'none' : 'other', reason: 'missing_text' };
  const direct = Object.hasOwn(value, 'response');
  const chat = Object.hasOwn(value, 'choices');
  const shape = chat ? (direct ? 'both' : 'choices') : direct ? 'response' : 'other';
  if (nonText(value)) return { shape, reason: 'non_text' };
  if (!chat)
    return allowDirect ? readText(shape, value.response) : { shape, reason: 'missing_text' };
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
  if (nonText(choice) || nonText(message)) return { shape, reason: 'non_text' };
  const content = readText(shape, message.content);
  if (!direct || 'reason' in content) return content;
  const other = readText(shape, value.response);
  if ('reason' in other) return other;
  return other.text === content.text ? content : { shape, reason: 'conflicting_text' };
}
