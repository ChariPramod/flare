import { describe, expect, it } from 'vitest';
import { jsonProblem, objectProblem } from './json-problem';

describe('what is wrong with a JSON text', () => {
  it('accepts valid JSON', () => {
    expect(jsonProblem('{"a": [1, 2]}')).toBeUndefined();
    expect(objectProblem('{}')).toBe('');
  });

  it.each([
    ['{\n  "a": 1\n  "b": 2\n}', 3, 'A comma or a closing bracket is missing.'],
    ['{\n  a: 1\n}', 2, 'Put the name in double quotes.'],
    ['{\n  "a" 1\n}', 2, 'A colon is missing after the name.'],
    ['{\n  "a": 1', 2, undefined],
    ['{\n  "a": nope\n}', 2, 'This is not valid JSON.'],
  ])('names the line of %j', (text, line, message) => {
    const problem = jsonProblem(text);
    expect(problem?.line).toBe(line);
    if (message) expect(problem?.message).toBe(message);
  });

  it('asks for an object where one is needed', () => {
    expect(objectProblem('[1]')).toBe('Use a JSON object, in { }.');
    expect(objectProblem('')).not.toBe('');
  });
});
