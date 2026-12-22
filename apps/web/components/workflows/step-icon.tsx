import {
  Bell,
  Braces,
  Clock,
  Gauge,
  Globe,
  Layers,
  ListPlus,
  Mail,
  MessageSquare,
  MessagesSquare,
  Radio,
  Smartphone,
  Split,
  Tag,
  Trash2,
  UserPen,
  type LucideIcon,
} from 'lucide-react';
import { isMessage } from './steps';
import styles from './step-icon.module.css';

const icons: Record<string, LucideIcon> = {
  email: Mail,
  send_email: Mail,
  in_app: Bell,
  sms: MessageSquare,
  push: Smartphone,
  chat: MessagesSquare,
  delay: Clock,
  wait: Clock,
  digest: Layers,
  throttle: Gauge,
  http_request: Globe,
  webhook: Globe,
  condition: Split,
  wait_for_event: Radio,
  add_to_segment: ListPlus,
  contact_update: UserPen,
  contact_delete: Trash2,
  topic_update: Tag,
};

export function StepIcon({ type }: { type: string }) {
  const Icon = icons[type] ?? Braces;
  return (
    <span
      aria-hidden="true"
      data-message={isMessage(type) || type === 'send_email' || undefined}
      className={styles.icon}
    >
      <Icon size={16} />
    </span>
  );
}
