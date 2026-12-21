import { newId, type Align, type Block, type Design, type Leaf, type Span } from './design';

const style: Design['style'] = {
  brand: '#4d507f',
  background: '#f1f0ec',
  surface: '#ffffff',
  text: '#25243a',
  font: 'arial',
  width: 600,
};
const heading = (text: string, level: 1 | 2 | 3, align: Align = 'left'): Leaf => ({
  id: newId(),
  type: 'heading',
  text,
  level,
  align,
});
const text = (paragraphs: (string | Span[])[], align: Align = 'left'): Leaf => ({
  id: newId(),
  type: 'text',
  content: paragraphs.map((item) => ({
    type: 'p',
    spans: typeof item === 'string' ? [{ text: item }] : item,
  })),
  align,
});
const button = (label: string, align: Align = 'left'): Leaf => ({
  id: newId(),
  type: 'button',
  label,
  link: '',
  align,
  full: false,
});
const divider = (): Leaf => ({ id: newId(), type: 'divider' });
const spacer = (height: number): Leaf => ({ id: newId(), type: 'spacer', height });
const columns = (left: Leaf[], right: Leaf[]): Block => ({
  id: newId(),
  type: 'columns',
  columns: [left, right],
});
const footer = (): Block => ({
  id: newId(),
  type: 'footer',
  company: '',
  address: '',
  unsubscribe: 'Unsubscribe',
});
const design = (preheader: string, blocks: Block[], change: Partial<Design['style']> = {}) => ({
  version: 1 as const,
  preheader,
  style: { ...style, ...change },
  fallbacks: { first_name: 'there' },
  blocks,
});

export type Starter = {
  id: string;
  name: string;
  description: string;
  subject: string;
  create: () => Design;
};
export const starters: Starter[] = [
  {
    id: 'announcement',
    name: 'Announcement',
    description: 'One piece of news and one button.',
    subject: 'Some news for you, {{first_name}}',
    create: () =>
      design('Here is what is new, and what it means for you.', [
        spacer(12),
        heading('Something new is here', 1, 'center'),
        text(
          [
            'Hi {{first_name}}, say in one or two sentences what is new and why your readers will care.',
          ],
          'center',
        ),
        spacer(8),
        button('See what is new', 'center'),
        spacer(16),
        divider(),
        spacer(8),
        columns(
          [
            heading('The first benefit', 3),
            text(['Describe one thing that gets easier, faster or cheaper.']),
          ],
          [
            heading('The second benefit', 3),
            text(['Add another reason to try it. Keep it short.']),
          ],
        ),
        spacer(8),
        divider(),
        footer(),
      ]),
  },
  {
    id: 'newsletter',
    name: 'Newsletter',
    description: 'A main story and two shorter ones.',
    subject: 'This month: your main story',
    create: () =>
      design(
        'The main story, two short reads and a date for your calendar.',
        [
          text([[{ text: 'Your newsletter', bold: true }]]),
          divider(),
          heading('The main story of the month', 1),
          text([
            'Hi {{first_name}},',
            'Open with the story that matters most. Two or three sentences are enough to make people want to read on.',
          ]),
          button('Read the story'),
          spacer(16),
          divider(),
          spacer(8),
          heading('Also this month', 2),
          columns(
            [
              heading('A shorter story', 3),
              text(['Sum it up in two lines, then link to the full version.']),
            ],
            [
              heading('A date to remember', 3),
              text(['Say what it is, when it happens and how to join.']),
            ],
          ),
          spacer(8),
          divider(),
          footer(),
        ],
        { brand: '#1f6b57', background: '#edf1ee', text: '#1f2a27', font: 'georgia' },
      ),
  },
  {
    id: 'simple',
    name: 'Simple text',
    description: 'A personal note, like an email you write yourself.',
    subject: 'A quick note, {{first_name}}',
    create: () =>
      design(
        '',
        [
          text([
            'Hi {{first_name}},',
            'Start with the reason you are writing.',
            'Share the details that matter, then finish with one clear next step.',
            'Thanks,\nYour name',
          ]),
          spacer(8),
          divider(),
          footer(),
        ],
        { background: '#ffffff' },
      ),
  },
  {
    id: 'blank',
    name: 'Blank',
    description: 'Only the footer. Add your own blocks.',
    subject: 'Your subject',
    create: () => design('', [footer()]),
  },
];
