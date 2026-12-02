import { Ban, CalendarClock, CalendarX, CheckCircle2, Clock, HandCoins, XCircle, type LucideIcon } from 'lucide-react';
import type { DebtSignalKind, DebtVisitTone } from '../../utils/debtTexts';

const VISIT_ICONS: Record<DebtVisitTone, LucideIcon> = {
  attended: CheckCircle2,
  missed: XCircle,
  cancelled: Ban,
  unmarked: Clock,
  neutral: CalendarClock,
};

/** El estado de una cita: icono y palabra, nunca sólo color. */
export function DebtStatusLabel({ tone, text }: { tone: DebtVisitTone; text: string }) {
  const Icon = VISIT_ICONS[tone];
  return (
    <span className={`debts-status debts-status--${tone}`}>
      <Icon size={14} strokeWidth={2} aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
}

const SIGNAL_ICONS: Record<DebtSignalKind, LucideIcon> = {
  unmarked: Clock,
  missed: CalendarX,
  withoutNewDate: CalendarX,
  attendedUnpaid: HandCoins,
};

/** La señal del paciente bajo su nombre: una sola etiqueta con icono. */
export function DebtSignalTag({ kind, label, title }: { kind: DebtSignalKind; label: string; title?: string }) {
  const Icon = SIGNAL_ICONS[kind];
  return (
    <span className={`debts-tag debts-tag--${kind}`} title={title}>
      <Icon size={13} strokeWidth={2} aria-hidden="true" />
      {label}
    </span>
  );
}
