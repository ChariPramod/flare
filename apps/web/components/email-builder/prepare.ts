import { parseDesign, type SavedDesign } from './design';
import { limitProblem } from './limits';
import { renderDesign, usedFallbacks } from './render';
import { starters } from './starters';

export function renderSaved(saved: SavedDesign, subject: string) {
  const design = parseDesign(saved);
  if (!design)
    throw new Error(
      limitProblem(saved) ?? 'This design cannot be opened here. It may come from a newer version.',
    );
  return renderDesign(design, subject);
}

export function changeSubject(saved: SavedDesign, subject: string) {
  const design = parseDesign(saved);
  return { subject, ...(design && { variables: usedFallbacks(design, subject) }) };
}

export function startFrom(id: string, ownSubject = '') {
  const starter = starters.find((item) => item.id === id) ?? starters[0]!;
  const design = starter.create();
  const subject = ownSubject || starter.subject;
  return { subject, design, ...renderDesign(design, subject) };
}
