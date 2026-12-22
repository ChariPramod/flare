export type Author = {
  id: string;
  type: 'person' | 'api_key';
  name: string | null;
} | null;

export function authorName(author: Author) {
  if (!author) return null;
  if (author.type === 'api_key') return author.name ? `API key “${author.name}”` : 'An API key';
  return author.name ?? 'Someone who left';
}
