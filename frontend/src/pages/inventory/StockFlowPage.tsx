import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PageDetailLayout } from '../../components/templates';
import { Select } from '../../components/Select';
import { LowStockIcon } from '../../components/inventory/LowStockIcon';
import { ReportProductSearch } from '../../components/inventory/ReportProductSearch';
import { ReportRotationLists, type RotationView } from '../../components/inventory/ReportRotationLists';
import { ReportCountCalendar } from '../../components/inventory/ReportCountCalendar';
import { ReportMovements } from '../../components/inventory/ReportMovements';
import { ReportDownloadButton } from '../../components/inventory/ReportDownloadButton';
import { addDays, type RotationReportExtra } from '../../components/inventory/ReportRules';
import { useChartTheme } from '../../components/dashboard/widgets/chartTheme';
import { useAuth } from '../../contexts/AuthContext';
import '../../components/dashboard/widgets/RevenueChart.css';
import '../../styles/inventory-reports.css';
import {
  apiErrorMessage,
  inventoryService,
  KIND_FILTER_OPTIONS,
  todayKey,
  type DailyStock,
  type Product,
  type ProductKind,
} from '../../services/inventory.service';

const PRESETS = [7, 30, 90] as const;

const shortDay = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', day: '2-digit', month: 'short' });
const longDay = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'long', year: 'numeric' });
const fmtShort = (day: string) => shortDay.format(new Date(`${day}T12:00:00Z`));
const fmtLong = (day: string) => longDay.format(new Date(`${day}T12:00:00Z`));
const weekdayDay = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', weekday: 'short', day: 'numeric' });
const fmtWeekday = (day: string) => weekdayDay.format(new Date(`${day}T12:00:00Z`));

type View = RotationView | 'counts' | 'movements';
const ROTATION_VIEWS: readonly View[] = ['usage', 'idle', 'stockouts', 'losses'];

/**
 * Resumen: cómo va el stock de un producto día a día y, para el mismo
 * periodo, qué productos salieron más, cuáles están parados, cuáles se agotan
 * seguido, las bajas con motivo, qué días hubo conteo y todos los movimientos.
 * Es sólo lectura: nada aquí cambia el stock.
 */
export function StockFlowPage() {
  const theme = useChartTheme();
  const { modules } = useAuth();
  const canSeeCounts = modules.inventory.counts;
  const [params, setParams] = useSearchParams();
  const today = todayKey();
  const to = params.get('to') ?? today;
  const from = params.get('from') ?? addDays(to, -6);
  const kind = (params.get('kind') ?? '') as ProductKind | '';

  const tabs: { id: View; label: string; show: boolean }[] = [
    { id: 'usage', label: 'Más salida', show: true },
    { id: 'idle', label: 'Parados', show: true },
    { id: 'stockouts', label: 'Se agotan seguido', show: true },
    { id: 'losses', label: 'Bajas con motivo', show: canSeeCounts },
    { id: 'counts', label: 'Días con conteo', show: canSeeCounts },
    { id: 'movements', label: 'Movimientos', show: true },
  ];
  const visibleTabs = tabs.filter(t => t.show);
  const requested = params.get('view') as View | null;
  const view: View = visibleTabs.find(t => t.id === requested)?.id ?? 'usage';
  const isRotationView = ROTATION_VIEWS.includes(view);

  const [products, setProducts] = useState<Product[]>([]);
  const [data, setData] = useState<DailyStock | null>(null);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rotation, setRotation] = useState<{ key: string; report: RotationReportExtra } | null>(null);
  const [rotationError, setRotationError] = useState<{ key: string; message: string } | null>(null);
  const chartRef = useRef<HTMLElement>(null);

  useEffect(() => {
    inventoryService.getAllActiveProducts()
      .then(list => setProducts([...list].sort((a, b) => a.name.localeCompare(b.name, 'es'))))
      .catch(err => setError(apiErrorMessage(err, 'No se pudieron cargar los productos')))
      .finally(() => setLoadingProducts(false));
  }, []);

  // Sin producto elegido se muestra el primero de la lista.
  const productId = params.get('product') || products[0]?.id || '';
  const product = products.find(p => p.id === productId);

  useEffect(() => {
    if (!productId) return;
    let cancelled = false;
    inventoryService.getDailyStock({ productId, from, to })
      .then(res => { if (!cancelled) { setData(res); setError(null); } })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar el stock diario')); });
    return () => { cancelled = true; };
  }, [productId, from, to]);

  // Las listas comparten una sola consulta por periodo y tipo; sólo se pide al verlas.
  useEffect(() => {
    if (!isRotationView) return;
    let cancelled = false;
    const key = `${from}|${to}|${kind}`;
    inventoryService.getRotation({ from, to, kind })
      .then(res => { if (!cancelled) setRotation({ key, report: res as RotationReportExtra }); })
      .catch(err => { if (!cancelled) setRotationError({ key, message: apiErrorMessage(err, 'No se pudieron cargar las listas del periodo') }); });
    return () => { cancelled = true; };
  }, [isRotationView, from, to, kind]);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };

  // Tocar un producto de una lista muestra su gráfico arriba.
  const showProduct = (id: string) => {
    update({ product: id });
    chartRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const activePreset = PRESETS.find(n => to === today && from === addDays(to, -(n - 1)));
  const lineColor = theme.series.brand;
  const days = data?.productId === productId ? data.days : [];
  const lastDay = days[days.length - 1];
  // Aire arriba de la línea, contando también el mínimo para que siempre se vea.
  const yMax = Math.max(4, Math.ceil(Math.max(product?.minStock ?? 0, ...days.map(d => d.stock)) * 1.2));
  const surface = String(theme.tooltip.contentStyle.backgroundColor ?? '#fff');
  const rotationKey = `${from}|${to}|${kind}`;
  const rotationForView = rotation?.key === rotationKey ? rotation.report : null;
  const rotationErrorText = rotationError?.key === rotationKey ? rotationError.message : null;
  const rotationLoading = !rotationForView && !rotationErrorText;

  return (
    <PageDetailLayout
      title="Resumen de inventario"
      subtitle="El stock de cada producto día a día y lo que pasó en el periodo"
      isLoading={loadingProducts}
      error={products.length === 0 ? error : null}
    >
      {products.length === 0 ? (
        <div className="inventory-empty">Todavía no hay productos activos.</div>
      ) : (
        <>
          <div className="flow-filters report-period">
            <div className="flow-filters__presets" role="group" aria-label="Periodo">
              {PRESETS.map(n => (
                <button
                  key={n} type="button" aria-pressed={activePreset === n}
                  className={`flow-chip${activePreset === n ? ' is-active' : ''}`}
                  onClick={() => update({ from: addDays(today, -(n - 1)), to: '' })}
                >
                  {n} días
                </button>
              ))}
            </div>
            <div className="flow-filters__dates">
              <label className="flow-filters__date">
                <span className="field-label">Desde</span>
                <input type="date" value={from} max={to} onChange={(e) => e.target.value && update({ from: e.target.value })} className="filter-select-modern" />
              </label>
              <label className="flow-filters__date">
                <span className="field-label">Hasta</span>
                <input type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && update({ to: e.target.value })} className="filter-select-modern" />
              </label>
            </div>
          </div>

          <section ref={chartRef} className="revenue-chart flow-chart report-chart" aria-labelledby="flow-title">
            <ReportProductSearch
              className="report-chart__search" products={products} value={productId}
              onChange={(id) => id && update({ product: id })} label="Producto del gráfico"
            />
            {error && <div className="alert alert-error" role="alert">{error}</div>}
            <div className="chart-card__header">
              <div>
                <h3 id="flow-title" className="revenue-chart__title flow-title">
                  {product?.name} {product && <LowStockIcon product={product} />}
                </h3>
                <p className="revenue-chart__subtitle">
                  Stock al cierre de cada día · {fmtShort(from)} – {fmtShort(to)}
                </p>
              </div>
              {lastDay && (
                <div className="flow-chart__now">
                  <strong>{lastDay.stock}</strong>
                  <span>und. al {fmtShort(lastDay.date)}</span>
                </div>
              )}
            </div>
            <ResponsiveContainer width="100%" height={260}>
              <AreaChart data={days} margin={{ top: 16, right: 16, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="flow-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={lineColor} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={lineColor} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={theme.grid} vertical={false} />
                <XAxis
                  dataKey="date" tickFormatter={days.length <= 14 ? fmtWeekday : fmtShort} tick={theme.tick}
                  tickLine={false} axisLine={{ stroke: theme.grid }} tickMargin={10} padding={{ left: 16, right: 16 }}
                  interval={days.length <= 14 ? 0 : 'preserveStartEnd'} minTickGap={20}
                />
                <YAxis allowDecimals={false} width={40} tick={theme.tick} tickLine={false} axisLine={false} domain={[0, yMax]} />
                {product && product.minStock > 0 && (
                  <ReferenceLine
                    y={product.minStock} stroke={theme.axis} strokeDasharray="6 4" strokeWidth={1.25}
                    label={{ value: `Mínimo ${product.minStock}`, position: 'insideTopRight', fill: theme.axis, fontSize: 11 }}
                  />
                )}
                <Tooltip
                  cursor={{ stroke: theme.axis, strokeDasharray: '3 3' }}
                  {...theme.tooltip}
                  labelFormatter={(label: unknown) => fmtLong(String(label))}
                  formatter={(value: unknown) => [`${Number(value)} und.`, 'Stock al cierre']}
                />
                <Area
                  type="linear" dataKey="stock" name="Stock al cierre"
                  stroke={lineColor} strokeWidth={2} fill="url(#flow-fill)"
                  dot={days.length <= 31 ? { r: 4, fill: lineColor, stroke: surface, strokeWidth: 2 } : false}
                  activeDot={{ r: 6, fill: lineColor, stroke: surface, strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </section>

          <section className="report-section" aria-label="Listas del periodo">
            <div className="report-tabs" role="tablist" aria-label="Qué ver del periodo">
              {visibleTabs.map(t => (
                <button
                  key={t.id} type="button" role="tab" id={`report-tab-${t.id}`}
                  aria-selected={view === t.id} aria-controls="report-panel"
                  className={`report-tab${view === t.id ? ' is-active' : ''}`}
                  onClick={() => update({ view: t.id === 'usage' ? '' : t.id })}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div id="report-panel" role="tabpanel" aria-labelledby={`report-tab-${view}`} className="report-panel">
              {isRotationView && (
                <>
                  <div className="report-toolbar">
                    <Select
                      value={kind} onChange={(e) => update({ kind: e.target.value })}
                      options={KIND_FILTER_OPTIONS} aria-label="Tipo de producto" size="sm"
                    />
                    <span className="report-toolbar__downloads">
                      <ReportDownloadButton label="Listas (Excel)" download={() => inventoryService.downloadRotationExcel({ from, to, kind })} />
                      <ReportDownloadButton label="Stock actual (Excel)" download={() => inventoryService.downloadProductsExcel({ kind })} />
                    </span>
                  </div>
                  {rotationErrorText && <div className="alert alert-error" role="alert">{rotationErrorText}</div>}
                  <ReportRotationLists
                    key={`${view}|${rotationKey}`}
                    view={view as RotationView}
                    report={rotationForView}
                    loading={rotationLoading}
                    onSelectProduct={showProduct}
                    selectedId={productId}
                  />
                </>
              )}
              {view === 'counts' && <ReportCountCalendar from={from} to={to} />}
              {view === 'movements' && <ReportMovements from={from} to={to} products={products} />}
            </div>
          </section>
        </>
      )}
    </PageDetailLayout>
  );
}
