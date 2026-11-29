import { useState } from 'react';
import { Modal } from '../components/Modal';
import {
  actionName,
  ActionPreview,
  dbPrivilegesService,
  describePair,
  grantDiff,
  missingPairs,
  ModuleActionDefinition,
  ModuleDefinition,
  PrivilegeMatrix,
  RoleGrants,
  RolePrivileges,
} from '../services/dbPrivileges.service';
import { apiErrorMessage } from '../utils/apiError';

interface Props {
  matrix: PrivilegeMatrix;
  role: RolePrivileges;
  draft: RoleGrants;
  disabled: boolean;
  /** Reemplaza el borrador de la matriz (se aplica con «Aplicar en la base de datos»). */
  onDraftChange: (grants: RoleGrants) => void;
}

interface Pending {
  module: ModuleDefinition;
  action: ModuleActionDefinition;
  enabled: boolean;
  preview: ActionPreview;
}

/** Cuántas faltas se nombran antes de resumir el resto («y 4 más»). */
const MISSING_SHOWN = 3;

/**
 * Privilegios por acción: lo que ve la persona (Registrar conteo, Ver
 * compras...) en vez de tablas. El estado se calcula sobre el borrador, así
 * que cambia en cuanto se marca una casilla de la matriz.
 *
 * Los botones no escriben en la base: marcan en el borrador exactamente los
 * privilegios que pide la acción, y el admin los aplica con el botón de
 * siempre, viendo antes las sentencias.
 */
export function DbPrivilegesActions({ matrix, role, draft, disabled, onDraftChange }: Props) {
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const ask = async (module: ModuleDefinition, action: ModuleActionDefinition, enabled: boolean) => {
    const key = `${module.key}.${action.key}`;
    setLoadingKey(key);
    setError(null);
    try {
      const preview = await dbPrivilegesService.previewAction(draft, module.key, action.key, enabled);
      setPending({ module, action, enabled, preview });
    } catch (err) {
      setError({ key, message: apiErrorMessage(err, 'No se pudo calcular qué privilegios cambian') });
    } finally {
      setLoadingKey(null);
    }
  };

  const confirm = () => {
    if (!pending) return;
    onDraftChange(pending.preview.grants);
    setPending(null);
  };

  const diff = pending ? grantDiff(draft, pending.preview.grants, matrix.privileges) : null;

  return (
    <section className="dbp-card dbpa" aria-labelledby="dbpa-title">
      <div>
        <h2 id="dbpa-title">Acciones de Facturas e Inventario</h2>
        <p className="dbp-muted">
          Qué puede hacer <strong>{role.displayName}</strong> en estas pantallas. Si a una acción le falta un privilegio,
          su botón no aparece. «Dar esta acción» marca en la tabla de abajo lo que falta; los cambios se aplican con
          «Aplicar en la base de datos».
        </p>
      </div>

      {matrix.modules.map(module => (
        <div key={module.key} className="dbpa-module">
          <h3>{module.label}</h3>
          <ul className="dbpa-list">
            {module.actions.map(action => {
              const key = `${module.key}.${action.key}`;
              const missing = missingPairs(draft, action);
              const on = missing.length === 0;
              const saved = role.access[module.key]?.[action.key] === true;
              const busy = loadingKey === key;
              return (
                <li key={key} className={`dbpa-row${on ? ' is-on' : ''}`}>
                  <div className="dbpa-row__text">
                    <span className="dbpa-row__name">{action.label}</span>
                    <span className={`dbpa-status${on ? ' is-on' : ''}`}>
                      {on ? 'Activa' : 'No disponible'}
                      {on !== saved && <em> · sin aplicar</em>}
                    </span>
                    {!on && (
                      <span className="dbpa-missing">
                        Le falta: {missing.slice(0, MISSING_SHOWN).map(p => describePair(p, matrix.tables)).join(', ')}
                        {missing.length > MISSING_SHOWN && ` y ${missing.length - MISSING_SHOWN} más`}
                      </span>
                    )}
                    {error?.key === key && <span className="dbpa-error" role="alert">{error.message}</span>}
                  </div>
                  <button
                    type="button"
                    className={`action-btn ${on ? 'secondary' : 'primary'} dbpa-row__btn`}
                    onClick={() => ask(module, action, !on)}
                    disabled={disabled || loadingKey !== null}
                    aria-label={`${on ? 'Quitar' : 'Dar'} «${action.label}» a ${role.displayName}`}
                  >
                    {busy ? 'Calculando...' : on ? 'Quitar esta acción' : 'Dar esta acción'}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      <Modal
        isOpen={pending !== null}
        onClose={() => setPending(null)}
        title={pending ? `${pending.enabled ? 'Dar' : 'Quitar'} «${pending.action.label}»` : ''}
        size="medium"
      >
        {pending && diff && (
          <div className="dbpa-confirm">
            <p>
              {pending.enabled
                ? <>Se marcarán los privilegios que le faltan a <strong>{role.displayName}</strong> para «{pending.action.label}».</>
                : <>Se quitarán los privilegios que sólo usa «{pending.action.label}» en <strong>{role.displayName}</strong>.</>}
            </p>

            {pending.preview.alsoDisabled.length > 0 && (
              <div className="alert alert-error" role="alert">
                <strong>También deja de poder:</strong>
                <ul>{pending.preview.alsoDisabled.map(a => <li key={a}>{actionName(a, matrix.modules)}</li>)}</ul>
                Esas acciones usan los mismos privilegios y no se pueden separar.
              </div>
            )}
            {pending.preview.alsoEnabled.length > 0 && (
              <div className="alert alert-warning">
                <strong>También podrá:</strong>
                <ul>{pending.preview.alsoEnabled.map(a => <li key={a}>{actionName(a, matrix.modules)}</li>)}</ul>
                Comparten privilegios con «{pending.action.label}».
              </div>
            )}

            {diff.added.length + diff.removed.length === 0 ? (
              <p className="dbp-muted">No hay privilegios que cambiar.</p>
            ) : (
              <ul className="dbpa-changes">
                {diff.added.map(p => <li key={`+${p.join(':')}`} className="is-add">+ {describePair(p, matrix.tables)}</li>)}
                {diff.removed.map(p => <li key={`-${p.join(':')}`} className="is-remove">− {describePair(p, matrix.tables)}</li>)}
              </ul>
            )}

            <p className="dbp-muted">Nada cambia en la base hasta que pulses «Aplicar en la base de datos».</p>
            <div className="modal-actions">
              <button type="button" className="action-btn secondary" onClick={() => setPending(null)}>
                Volver
              </button>
              <button type="button" className="action-btn primary" onClick={confirm}>
                Marcar los cambios
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
