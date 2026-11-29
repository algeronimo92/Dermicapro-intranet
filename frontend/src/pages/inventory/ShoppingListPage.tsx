import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Printer, Share2 } from 'lucide-react';
import { PageDetailLayout } from '../../components/templates';
import { Select } from '../../components/Select';
import {
  apiErrorMessage,
  inventoryService,
  KIND_FILTER_OPTIONS,
  type ProductKind,
  type ShoppingListRow,
} from '../../services/inventory.service';

// Agotados primero; luego los que están más por debajo de su mínimo.
const byUrgency = (a: ShoppingListRow, b: ShoppingListRow) =>
  Number(b.stock === 0) - Number(a.stock === 0)
  || (a.stock - a.minStock) - (b.stock - b.minStock)
  || a.name.localeCompare(b.name);

const number = (n: number) => n.toLocaleString('es-PE', { maximumFractionDigits: 1 });

/**
 * Ritmo semanal: el de los últimos 7 días o, si en esa semana no hubo consumo,
 * el promedio de las últimas 4. Es un ritmo («por semana»), no lo que salió en
 * 7 días: el faltante de cada conteo se reparte entre los días desde el conteo
 * anterior de ese producto.
 */
function usageText(row: ShoppingListRow): string | null {
  if (row.usageLast7Days > 0) return `~${number(row.usageLast7Days)} por semana`;
  if (row.usageWeeklyAverage > 0) return `~${number(row.usageWeeklyAverage)} por semana (promedio del mes)`;
  return null;
}

function daysLeftText(row: ShoppingListRow): string | null {
  if (row.stock === 0 || row.daysLeft === null) return null;
  return row.daysLeft === 0 ? 'se acaba hoy' : `alcanza ~${row.daysLeft} día${row.daysLeft === 1 ? '' : 's'}`;
}

/** La lista como texto, para pegarla en WhatsApp o en un correo al proveedor. */
function asText(rows: ShoppingListRow[]): string {
  const lines = rows.map(row => {
    const name = [row.name, row.presentation].filter(Boolean).join(' ');
    const stock = row.stock === 0 ? 'AGOTADO' : `quedan ${row.stock}`;
    const extra = [`mínimo ${row.minStock}`, usageText(row) && `se gastan ${usageText(row)}`].filter(Boolean).join(', ');
    return `• ${name}${row.brand ? ` (${row.brand})` : ''}: ${stock} (${extra})`;
  });
  return `Lista de compras — ${new Date().toLocaleDateString('es-PE')}\n${lines.join('\n')}`;
}

/**
 * Lista de compras: los productos que ya emitieron su alerta (stock <= mínimo)
 * y qué tan rápido se gastan, para decidir cuánto pedir. No sugiere cantidad:
 * la compra se registra en su propio apartado (Compras).
 *
 * El consumo sale de la diferencia entre conteos, porque el inventario no
 * registra ventas ni usos: sin conteos recientes no hay ritmo que mostrar.
 */
export function ShoppingListPage() {
  const [rows, setRows] = useState<ShoppingListRow[]>([]);
  const [countsLast7Days, setCountsLast7Days] = useState(0);
  const [kind, setKind] = useState<ProductKind | ''>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getShoppingList()
      .then(list => {
        if (cancelled) return;
        setRows([...list.data].sort(byUrgency));
        setCountsLast7Days(list.countsLast7Days);
      })
      .catch(err => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudo cargar la lista de compras')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const visible = useMemo(() => (kind ? rows.filter(r => r.kind === kind) : rows), [rows, kind]);
  const outOfStock = visible.filter(p => p.stock === 0).length;
  const hasBothKinds = new Set(rows.map(r => r.kind)).size > 1;

  const copy = async () => {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(asText(visible));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  const share = () => {
    navigator.share({ title: 'Lista de compras', text: asText(visible) }).catch(() => undefined);
  };

  return (
    <PageDetailLayout
      title="Lista de compras"
      subtitle="Productos que llegaron a su stock mínimo y qué tan rápido se gastan"
      isLoading={loading}
      error={loadError}
    >
      {rows.length === 0 ? (
        <div className="inventory-empty">Ningún producto está en alerta: no hay nada por comprar.</div>
      ) : (
        <>
          <div className="bulk-toolbar shopping-toolbar">
            {hasBothKinds && (
              <Select
                value={kind}
                onChange={(e) => setKind(e.target.value as ProductKind | '')}
                options={KIND_FILTER_OPTIONS}
                aria-label="Tipo de producto"
              />
            )}
            <span className="shopping-toolbar__actions">
              <button type="button" className="action-btn secondary" onClick={copy} disabled={visible.length === 0}>
                <Copy size={16} aria-hidden /> {copied ? 'Copiada' : 'Copiar lista'}
              </button>
              {typeof navigator.share === 'function' && (
                <button type="button" className="action-btn secondary" onClick={share} disabled={visible.length === 0}>
                  <Share2 size={16} aria-hidden /> Compartir
                </button>
              )}
              <button type="button" className="action-btn secondary shopping-toolbar__print" onClick={() => window.print()}>
                <Printer size={16} aria-hidden /> Imprimir
              </button>
            </span>
          </div>
          {copyFailed && (
            <p className="alert alert-error" role="alert">
              No se pudo copiar la lista.{typeof navigator.share === 'function' ? ' Prueba con «Compartir» o «Imprimir».' : ' Prueba con «Imprimir».'}
            </p>
          )}

          {countsLast7Days === 0 && (
            <p className="shopping-hint" role="note">
              No hay conteos en los últimos 7 días, así que no se sabe cuánto se gastó esta semana.
              El ritmo aparece cuando se registra el conteo de inventario.
            </p>
          )}

          <div className="bulk-sheet shopping-sheet">
            <table className="bulk-table shopping-table">
              <thead>
                <tr>
                  <th className="bulk-table__product">Producto</th>
                  <th className="bulk-table__num">Stock</th>
                  <th className="bulk-table__num shopping-table__extra">Mínimo</th>
                  <th className="bulk-table__num shopping-table__extra">Objetivo</th>
                  <th className="bulk-table__num shopping-table__extra">Se gastan</th>
                  <th className="bulk-table__num shopping-table__extra">Alcanza para</th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr><td colSpan={6} className="table-empty">Ningún producto de ese tipo está en alerta.</td></tr>
                ) : visible.map(p => {
                  const usage = usageText(p);
                  const left = daysLeftText(p);
                  return (
                    <tr key={p.id}>
                      <td className="bulk-table__product">
                        <Link to={`/inventory/${p.id}`} className="bulk-table__name">{p.name}</Link>
                        <span className="bulk-table__meta">{[p.brand, p.presentation].filter(Boolean).join(' · ')}</span>
                        <span className="bulk-table__meta shopping-table__levels">
                          Mín. {p.minStock}{p.targetStock !== null && ` · Obj. ${p.targetStock}`}
                        </span>
                        {usage && (
                          <span className="bulk-table__meta shopping-table__levels shopping-usage">
                            Se gastan {usage}{left && ` · ${left}`}
                          </span>
                        )}
                      </td>
                      <td className="bulk-table__num">
                        {p.stock === 0 ? <span className="alert-state alert-state--error">Agotado</span> : p.stock}
                      </td>
                      <td className="bulk-table__num shopping-table__extra">{p.minStock}</td>
                      <td className="bulk-table__num shopping-table__extra">{p.targetStock ?? '—'}</td>
                      <td className="bulk-table__num shopping-table__extra">{usage ?? <span className="text-secondary">sin dato</span>}</td>
                      <td className="bulk-table__num shopping-table__extra">{left ?? <span className="text-secondary">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="shopping-summary">
            {visible.length} producto(s) en alerta{outOfStock > 0 && ` · ${outOfStock} agotado(s)`}.
            {' '}«Se gastan» sale de lo que los conteos encontraron de menos, repartido entre los días desde el
            conteo anterior de cada producto: es el ritmo de los últimos 7 días (o el promedio del último mes,
            si esta semana no hubo consumo). Las bajas anotadas con motivo (roto, vencido, regalo…) no cuentan.
          </p>
        </>
      )}
    </PageDetailLayout>
  );
}
