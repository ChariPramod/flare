import {
  Columns2,
  Heading,
  ImageIcon,
  Minus,
  MousePointerClick,
  MoveVertical,
  PanelBottom,
  Type,
} from 'lucide-react';
import type { BlockType } from './design';

export const palette: { type: BlockType; icon: typeof Type }[] = [
  { type: 'heading', icon: Heading },
  { type: 'text', icon: Type },
  { type: 'image', icon: ImageIcon },
  { type: 'button', icon: MousePointerClick },
  { type: 'columns', icon: Columns2 },
  { type: 'divider', icon: Minus },
  { type: 'spacer', icon: MoveVertical },
  { type: 'footer', icon: PanelBottom },
];
