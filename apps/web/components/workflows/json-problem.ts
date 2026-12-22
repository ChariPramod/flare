export type JsonProblem = { message: string; line?: number; column?: number };

function placeAt(text: string, position: number) {
  const before = text.slice(0, position).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1 };
}

const endings: [RegExp, string][] = [
  [/unterminated string|bad control character/i, 'A text is not closed with a quote.'],
  [/double-quoted property name|expected property name/i, 'Put the name in double quotes.'],
  [/expected ','/i, 'A comma or a closing bracket is missing.'],
  [/expected ':'/i, 'A colon is missing after the name.'],
  [/unexpected end|end of json|end of data/i, 'The JSON stops too early. Close every bracket.'],
  [/after json|non-whitespace/i, 'There is text after the end of the JSON.'],
];

function findPlace(text: string, message: string) {
  const named = message.match(/line (\d+) column (\d+)/i);
  if (named) return { line: Number(named[1]), column: Number(named[2]) };
  const position = message.match(/position (\d+)/i);
  if (position) return placeAt(text, Number(position[1]));
  if (/unexpected end|end of/i.test(message)) return placeAt(text, text.trimEnd().length);
  const token = message.match(
    /unexpected token '?(.)'?, (?:\.\.\.)?"([\s\S]*)"(?:\.\.\.)? is not/i,
  );
  if (token) {
    const start = text.indexOf(token[2]!);
    const inside = token[2]!.indexOf(token[1]!);
    if (start >= 0 && inside >= 0) return placeAt(text, start + inside);
  }
  return {};
}

export function jsonProblem(text: string): JsonProblem | undefined {
  if (!text.trim()) return { message: 'Write some JSON, for example {}.', line: 1, column: 1 };
  try {
    JSON.parse(text);
    return undefined;
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const message =
      endings.find(([pattern]) => pattern.test(raw))?.[1] ?? 'This is not valid JSON.';
    return { message, ...findPlace(text, raw) };
  }
}

export function objectProblem(text: string) {
  const problem = jsonProblem(text);
  if (problem) return problem.message;
  const value: unknown = JSON.parse(text);
  return value && typeof value === 'object' && !Array.isArray(value)
    ? ''
    : 'Use a JSON object, in { }.';
}
