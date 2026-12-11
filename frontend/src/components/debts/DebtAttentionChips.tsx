import type { DebtAttention, DebtSummary } from '../../services/debts.service';
import { ATTENTION_LABELS, ATTENTION_ORDER, attentionChips, nothingToResolve, plural, type AttentionChip } from '../../utils/debtTexts';

const UNMARKED_CHIP_HELP = 'Pacientes con una cita que ya pasó y en la que nadie registró si asistieron.';

interface Props {
  /** Sin resumen todavía (primera carga): los avisos salen sin número y no se pueden pulsar. */
  summary: DebtSummary | undefined;
  active: DebtAttention | '';
  onSelect: (value: DebtAttention | '') => void;
}

/**
 * «Por resolver»: cada aviso es un botón que filtra la lista. Los que
 * están en cero se muestran apagados, no se ocultan, para que el lugar de cada
 * uno no cambie de un día a otro.
 */
export function DebtAttentionChips({ summary, active, onSelect }: Props) {
  const chips: (AttentionChip | { value: DebtAttention | ''; label: string; count: null })[] = summary
    ? attentionChips(summary)
    : [...ATTENTION_ORDER.map((value) => ({ value, label: ATTENTION_LABELS[value], count: null })),
      { value: '' as const, label: 'Todos', count: null }];

  return (
    <div className="debts-attention">
      <span className="debts-attention__label" id="debts-attention-label">Por resolver:</span>
      <div className="debts-attention__chips" role="group" aria-labelledby="debts-attention-label">
        {chips.map((chip) => {
          const pressed = active === chip.value;
          const classes = ['debts-chip'];
          if (pressed) classes.push('debts-chip--active');
          if (chip.count === 0 && !pressed) classes.push('debts-chip--zero');
          return (
            <button
              key={chip.value || 'all'}
              type="button"
              className={classes.join(' ')}
              aria-pressed={pressed}
              aria-label={chip.count === null ? chip.label : `${chip.label}: ${plural(chip.count, 'paciente', 'pacientes')}`}
              title={chip.value === 'unmarked' ? UNMARKED_CHIP_HELP : undefined}
              disabled={chip.count === null}
              // Pulsar el aviso activo lo quita y vuelve a «Todos».
              onClick={() => onSelect(pressed ? '' : chip.value)}
            >
              {chip.label}
              <span className="debts-chip__count">{chip.count ?? '—'}</span>
            </button>
          );
        })}
      </div>
      {summary && summary.patients > 0 && nothingToResolve(summary) && (
        <span className="debts-attention__none">Nada por resolver.</span>
      )}
    </div>
  );
}
