import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { PageDetailLayout } from '../../components/templates';
import {
  apiErrorMessage,
  inventoryService,
  LOSS_REASON_LABELS,
  type StockCountDetail,
} from '../../services/inventory.service';
import { formatDateTime } from '../../utils/dateUtils';
import '../../styles/inventory-counts.css';

const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);
const dateTime = (value: string) =>
  formatDateTime(value, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

type Item = StockCountDetail['items'][number];

/** Lo que merece mirarse primero: las bajas fuera de lo normal, luego las bajas con motivo, luego el resto con diferencia. */
const weight = (item: Item) =>
  (item.unusual ? 4 : 0) + (item.lossQuantity ? 2 : 0) + (item.countedStock !== item.expectedStock ? 1 : 0);

function CountItemRow({ item }: { item: Item }) {
  const diff = item.countedStock - item.expectedStock;
  return (
    <tr className={item.unusual ? 'count-detail__unusual' : undefined}>
      <td>
        <Link to={`/inventory/${item.product.id}`} className="bulk-table__name">{item.product.name}</Link>
        <span className="bulk-table__meta">{[item.product.brand, item.product.presentation].filter(Boolean).join(' · ')}</span>
        {item.unusual && (
          <span className="count-badge count-badge--unusual">
            Baja fuera de lo normal: había {item.expectedStock}, quedaron {item.countedStock}
          </span>
        )}
        {item.lossQuantity && item.lossReason && (
          <span className="bulk-table__meta count-detail__loss">
            {item.lossQuantity} de baja: {LOSS_REASON_LABELS[item.lossReason]}
            {item.lossNote && ` — ${item.lossNote}`}
            {-diff > item.lossQuantity && ` · ${-diff - item.lossQuantity} de uso normal`}
          </span>
        )}
      </td>
      <td style={{ textAlign: 'right' }}>{item.expectedStock}</td>
      <td style={{ textAlign: 'right', fontWeight: 600 }}>{item.countedStock}</td>
      <td style={{ textAlign: 'right' }} className={`count-diff${diff ? (diff > 0 ? ' is-surplus' : ' is-shortage') : ''}`}>
        {diff === 0 ? <span className="text-secondary">Cuadra</span> : signed(diff)}
      </td>
    </tr>
  );
}

/** Un conteo: lo que decía el sistema, lo contado y el ajuste de cada producto. */
export function StockCountDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { registered?: boolean } | null };
  const [stockCount, setStockCount] = useState<StockCountDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Recién guardado: cuántos productos quedaron en su mínimo (lo que hay que comprar).
  const [lowStock, setLowStock] = useState<number | null>(null);
  const [showMatching, setShowMatching] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    if (!state?.registered) return;
    let cancelled = false;
    inventoryService.getProducts({ lowStock: true, limit: 1 })
      .then(res => { if (!cancelled) setLowStock(res.lowStockCount); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [state?.registered]);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getStockCount(id)
      .then(c => { if (!cancelled) setStockCount(c); })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar el conteo')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const download = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      await inventoryService.downloadCountExcel(id);
    } catch (err) {
      setDownloadError(apiErrorMessage(err, 'No se pudo descargar el Excel del conteo. Inténtalo de nuevo.'));
    } finally {
      setDownloading(false);
    }
  };

  const items = [...(stockCount?.items ?? [])].sort((a, b) => weight(b) - weight(a));
  const notable = items.filter(i => weight(i) > 0);
  const matching = items.filter(i => weight(i) === 0);

  return (
    <PageDetailLayout
      title={stockCount ? `Conteo del ${dateTime(stockCount.createdAt)}` : 'Conteo'}
      subtitle={stockCount
        ? `${stockCount.productCount} contado(s) · ${stockCount.differenceCount} con diferencia · por ${stockCount.createdBy.firstName} ${stockCount.createdBy.lastName}`
        : undefined}
      onBack={() => navigate('/inventory/counts')}
      backLabel="Conteos"
      isLoading={loading}
      error={error}
    >
      {stockCount && (
        <>
          {state?.registered && (
            <div className="alert alert-success" role="status">
              Conteo registrado{stockCount.differenceCount
                ? `: se actualizó el stock de ${stockCount.differenceCount === 1 ? '1 producto' : `${stockCount.differenceCount} productos`} a lo contado.`
                : '. Todo cuadraba con el sistema: el stock no cambió.'}
            </div>
          )}
          {lowStock !== null && lowStock > 0 && (
            <div className="alert alert-warning count-low" role="status">
              <span>
                Con este conteo, <strong>{lowStock} producto(s)</strong> {lowStock === 1 ? 'está' : 'están'} en su stock mínimo o por debajo.
              </span>
              <Link to="/inventory/shopping-list" className="action-btn secondary">Ver lista de compras</Link>
            </div>
          )}
          {stockCount.unusualCount > 0 && (
            <div className="alert alert-warning" role="status">
              {stockCount.unusualCount === 1
                ? '1 producto bajó mucho más de lo habitual: conviene revisarlo.'
                : `${stockCount.unusualCount} productos bajaron mucho más de lo habitual: conviene revisarlos.`}
            </div>
          )}

          <div className="count-detail__bar">
            <span className="text-secondary">
              {stockCount.shortage > 0 ? `Faltante total: ${stockCount.shortage} unidad(es)` : 'Sin faltantes'}
              {stockCount.lossUnits > 0 && ` · ${stockCount.lossUnits} anotada(s) como baja con motivo`}
            </span>
            <button type="button" className="action-btn secondary" onClick={() => { void download(); }} disabled={downloading}>
              <Download size={16} aria-hidden /> {downloading ? 'Descargando…' : 'Descargar Excel'}
            </button>
          </div>
          {downloadError && <div className="alert alert-error" role="alert">{downloadError}</div>}
          {stockCount.note && <p className="text-secondary">Nota: {stockCount.note}</p>}

          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th style={{ textAlign: 'right' }}>En sistema</th>
                  <th style={{ textAlign: 'right' }}>Contado</th>
                  <th style={{ textAlign: 'right' }}>Ajuste</th>
                </tr>
              </thead>
              <tbody>
                {notable.length === 0 && (
                  <tr><td colSpan={4} className="table-empty">Todos los productos cuadraron con el sistema.</td></tr>
                )}
                {notable.map(item => <CountItemRow key={item.id} item={item} />)}
                {showMatching && matching.map(item => <CountItemRow key={item.id} item={item} />)}
              </tbody>
            </table>
          </div>
          {matching.length > 0 && (
            <button type="button" className="link-btn count-detail__toggle" onClick={() => setShowMatching(v => !v)} aria-expanded={showMatching}>
              {showMatching
                ? 'Ocultar los que cuadraron'
                : matching.length === 1 ? 'Ver el que cuadró' : `Ver los ${matching.length} que cuadraron`}
            </button>
          )}
        </>
      )}
    </PageDetailLayout>
  );
}
