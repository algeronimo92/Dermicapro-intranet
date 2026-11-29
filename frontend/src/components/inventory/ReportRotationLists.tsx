import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, LineChart } from 'lucide-react';
import { formatDateTime } from '../../utils/dateUtils';
import {
  arrivedDuringPeriod,
  frequentStockoutRows,
  idleRows,
  lossBreakdown,
  lossRows,
  topUsage,
  type RotationReportExtra,
  type RotationRowExtra,
} from './ReportRules';

export type RotationView = 'usage' | 'idle' | 'stockouts' | 'losses';

const PAGE = 20;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// «24 de noviembre»: el formato corto termina en punto («24-nov.») y choca con el de la frase.
const shortDate = (iso: string) => formatDateTime(iso, { day: 'numeric', month: 'long' });

interface Props {
  view: RotationView;
  report: RotationReportExtra | null;
  loading: boolean;
  onSelectProduct: (productId: string) => void;
  /** Producto cuyo gráfico se ve arriba (se marca en la lista). */
  selectedId: string;
}

interface Item {
  row: RotationRowExtra;
  /** El número que manda en esta lista. */
  value: string;
  details: ReactNode[];
}

/**
 * Listas del periodo: más salida, parados, se agotan seguido y bajas con
 * motivo. Tocar un producto muestra su gráfico arriba; la flecha abre su ficha.
 * Todo sale de lo que registraron compras, devoluciones y conteos: no son
 * ventas, y sin conteos no se sabe qué salió.
 */
export function ReportRotationLists({ view, report, loading, onSelectProduct, selectedId }: Props) {
  // La página vuelve a 20 al cambiar de lista o de periodo: el padre cambia la key.
  const [shown, setShown] = useState(PAGE);

  if (!report) return loading ? <p className="report-hint">Cargando…</p> : null;

  const noCounts = report.countsInPeriod === 0;
  const lastCount = report.lastCountAt ? `Último conteo del periodo: ${shortDate(report.lastCountAt)}.` : null;
  let intro: ReactNode;
  let empty: string;
  let items: Item[];

  switch (view) {
    case 'usage':
      intro = 'Lo que los conteos encontraron de menos en el periodo (sin las bajas con motivo). No son ventas: el inventario no las registra.';
      empty = noCounts ? 'No hubo conteos en el periodo: no se sabe qué salió.' : 'Los conteos del periodo no encontraron faltantes.';
      items = topUsage(report.rows).map(row => ({
        row,
        value: `${row.usedUnits} und.`,
        details: [
          `Stock ${row.stock}`,
          row.lossUnits > 0 && `+${row.lossUnits} de baja`,
          row.purchasedUnits > 0 && `entraron ${row.purchasedUnits}`,
        ],
      }));
      break;
    case 'idle':
      intro = 'Con stock y sin ninguna salida en el periodo, según los conteos.';
      empty = noCounts
        ? 'No hubo conteos en el periodo: sin conteos no se sabe si salió algo.'
        : 'Todos los productos con stock tuvieron alguna salida.';
      items = idleRows(report).map(row => ({
        row,
        value: `Stock ${row.stock}`,
        details: [
          arrivedDuringPeriod(row, report.from) && row.firstMovementAt
            ? `desde su primera compra (${shortDate(row.firstMovementAt)})`
            : 'todo el periodo',
          row.lastMovementAt && `último movimiento ${shortDate(row.lastMovementAt)}`,
        ],
      }));
      break;
    case 'stockouts':
      intro = 'Se agotaron 2 o más veces, o pasaron 3 o más días en 0 según el sistema (depende de cuándo se registró cada compra).';
      empty = 'Ningún producto se agotó seguido en el periodo.';
      items = frequentStockoutRows(report.rows).map(row => ({
        row,
        value: plural(row.stockoutDays, 'día en 0', 'días en 0'),
        details: [
          `se agotó ${plural(row.stockoutEvents, 'vez', 'veces')}`,
          row.stock === 0 ? 'hoy agotado' : `stock ${row.stock}`,
          `mínimo ${row.minStock}`,
        ],
      }));
      break;
    case 'losses':
      intro = 'Unidades que quien contó marcó como baja (roto, vencido, regalo…), aparte del uso normal.';
      empty = noCounts ? 'No hubo conteos en el periodo.' : 'No se marcaron bajas con motivo en el periodo.';
      items = lossRows(report.rows).map(row => ({
        row,
        value: `${row.lossUnits} und.`,
        details: [lossBreakdown(row), `stock ${row.stock}`],
      }));
      break;
  }

  return (
    <div className="report-list" aria-busy={loading}>
      <p className="report-hint">{intro} {view !== 'stockouts' && lastCount}</p>
      {items.length === 0 ? (
        <div className={`inventory-empty report-empty${noCounts && view !== 'stockouts' ? ' is-warning' : ''}`} role="status">{empty}</div>
      ) : (
        <>
          <ol className="report-cards">
            {items.slice(0, shown).map(({ row, value, details }) => (
              <li key={row.productId} className={`report-card${row.productId === selectedId ? ' is-selected' : ''}`}>
                <button
                  type="button" className="report-card__main"
                  onClick={() => onSelectProduct(row.productId)}
                  aria-label={`Ver el gráfico de ${row.name}`}
                >
                  <span className="report-card__text">
                    <span className="report-card__name">{row.name}</span>
                    <span className="report-card__meta">
                      {[row.brand, row.presentation].filter(Boolean).join(' · ')}
                    </span>
                    <span className="report-card__meta">{details.filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="report-card__value">{value}</span>
                  <LineChart size={16} aria-hidden className="report-card__chart-icon" />
                </button>
                <Link to={`/inventory/${row.productId}`} className="report-card__open" aria-label={`Abrir la ficha de ${row.name}`}>
                  <ChevronRight size={18} aria-hidden />
                </Link>
              </li>
            ))}
          </ol>
          {items.length > shown && (
            <button type="button" className="action-btn secondary report-more" onClick={() => setShown(n => n + PAGE)}>
              Ver {Math.min(PAGE, items.length - shown)} más (de {items.length})
            </button>
          )}
        </>
      )}
    </div>
  );
}
