import { Modal } from '../Modal';
import { CountLossEditor } from './CountLossEditor';
import { looksUnusual, type LossDraft } from './CountRules';

const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);

export interface ConfirmRow {
  productId: string;
  name: string;
  /** El stock que se veía al contarlo (contra el que se guarda). */
  expected: number;
  counted: number;
}

interface CountConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  saving: boolean;
  /** Productos contados en total. */
  countedCount: number;
  /** Los que tienen faltante. */
  shortages: ConfirmRow[];
  losses: Record<string, LossDraft>;
  onLossChange: (productId: string, value: LossDraft | undefined) => void;
  /** Alguna baja anotada está incompleta: no se puede guardar todavía. */
  lossesInvalid: boolean;
  note: string;
  onNoteChange: (value: string) => void;
  error: string | null;
}

/**
 * «Guardar conteo»: lo que se va a ajustar, la opción de anotar bajas con
 * motivo en cada faltante y un aviso en los que bajaron mucho (un error de
 * tipeo hacia abajo no tiene corrección después: el conteo no sube stock).
 */
export function CountConfirmModal(props: CountConfirmModalProps) {
  const { isOpen, onClose, onConfirm, saving, countedCount, shortages, losses, onLossChange, lossesInvalid, note, onNoteChange, error } = props;
  const lossUnits = shortages.reduce((sum, r) => sum + (Number(losses[r.productId]?.quantity) || 0), 0);
  return (
    <Modal isOpen={isOpen} onClose={() => { if (!saving) onClose(); }} title="Guardar conteo" size="medium">
      <p>
        Se registran los <strong>{countedCount}</strong> productos contados.{' '}
        {shortages.length === 0
          ? 'Todos cuadran con el sistema: el stock no cambia.'
          : shortages.length === 1
            ? 'Se actualiza el stock de 1 producto: queda igual a lo que contaste.'
            : `Se actualiza el stock de ${shortages.length} productos: quedan igual a lo que contaste.`}
      </p>
      {shortages.length > 0 && (
        <>
          <p className="count-confirm__hint">
            Todo faltante cuenta como uso normal. Si sabes que algunas unidades se rompieron, vencieron o se regalaron,
            toca «Anotar una baja» en ese producto (es opcional).
          </p>
          <ul className="count-confirm">
            {shortages.map(r => {
              const shortage = r.expected - r.counted;
              const loss = losses[r.productId];
              const unusual = looksUnusual(r.expected, r.counted, Number(loss?.quantity) || 0);
              return (
                <li key={r.productId} className={`count-confirm__item${unusual ? ' is-unusual' : ''}`}>
                  <div className="count-confirm__row">
                    <span>{r.name}</span>
                    <span>
                      {r.expected} → <strong>{r.counted}</strong>{' '}
                      <span className="count-diff is-shortage">({signed(r.counted - r.expected)})</span>
                    </span>
                  </div>
                  {unusual && (
                    <span className="count-confirm__warn">
                      ¿Seguro? Había {r.expected} y contaste {r.counted}. Revisa que esté bien escrito: después no se puede corregir.
                    </span>
                  )}
                  <CountLossEditor
                    productName={r.name}
                    shortage={shortage}
                    value={loss}
                    onChange={(value) => onLossChange(r.productId, value)}
                    disabled={saving}
                  />
                </li>
              );
            })}
          </ul>
          {lossUnits > 0 && (
            <p className="count-confirm__hint">
              {lossUnits} unidad(es) quedan anotadas como baja con motivo; el resto del faltante, como uso normal.
            </p>
          )}
        </>
      )}
      <label className="count-confirm__note" htmlFor="count-note">
        <span className="field-label">Nota del conteo (opcional)</span>
        <input
          id="count-note" type="text" value={note} maxLength={300} onChange={(e) => onNoteChange(e.target.value)}
          placeholder="Ej: conteo de cierre" className="filter-select-modern" disabled={saving}
        />
      </label>
      {error && <div className="alert alert-error count-confirm__error" role="alert">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="action-btn secondary" onClick={onClose} disabled={saving}>
          Volver
        </button>
        <button type="button" className="action-btn primary" onClick={onConfirm} disabled={saving || lossesInvalid}>
          {saving ? 'Guardando...' : 'Guardar conteo'}
        </button>
      </div>
      {lossesInvalid && !saving && (
        <p className="count-confirm__blocked">Completa o quita la baja anotada para poder guardar.</p>
      )}
    </Modal>
  );
}
