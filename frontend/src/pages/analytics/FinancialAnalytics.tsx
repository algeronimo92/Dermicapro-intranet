import React from 'react';
import { DashboardSkeleton } from '../../components/ui/Skeleton';
import { useAnalytics } from '../../hooks/useAnalytics';
import { analyticsService } from '../../services/analytics.service';
import { FinancialAnalyticsData, AnalyticsFilters } from '../../types/analytics.types';
import { KPICard } from '../../components/analytics/KPICard';
import { TrendChart } from '../../components/analytics/TrendChart';
import { BarChart } from '../../components/analytics/BarChart';
import { MetricCard } from '../../components/analytics/MetricCard';
import { RankingTable } from '../../components/analytics/RankingTable';
import { PieChart } from '../../components/analytics/PieChart';
import { formatPEN } from '../../components/analytics/chartUtils';
import { paymentMethodLabel } from '../../utils/paymentMethods';

interface FinancialAnalyticsProps {
  filters: AnalyticsFilters;
}

export const FinancialAnalytics: React.FC<FinancialAnalyticsProps> = ({ filters }) => {
  const { data, isLoading, error } = useAnalytics<FinancialAnalyticsData>(
    (f) => analyticsService.getFinancialAnalytics(f),
    filters
  );

  if (isLoading && !data) return <DashboardSkeleton />;
  if (error)     return <div className="anlx-error">Error: {error}</div>;
  if (!data)     return <div className="anlx-empty">No hay datos disponibles</div>;

  const formatCurrency = formatPEN;

  // Los días que cubre el periodo, tal como los aplicó el servidor (días de la clínica).
  const day = (key: string) => key.split('-').reverse().join('/');
  const rangeText = data.range.dateFrom === data.range.dateTo
    ? `El ${day(data.range.dateFrom)}`
    : `Del ${day(data.range.dateFrom)} al ${day(data.range.dateTo)}`;
  const futureCount = data.cashFlow.futureAppointmentsTreatments;

  const paymentMethodData = data.revenue.byPaymentMethod.map((pm) => ({
    name: paymentMethodLabel(pm.method),
    value: pm.amount,
  }));

  const agingMetrics = data.accountsReceivable.aging.map((a) => ({
    label: a.range,
    value: `${formatCurrency(a.amount)} (${a.count})`,
    color: a.range.includes('90+') ? 'var(--color-error)' : a.range.includes('61-90') ? 'var(--color-warning)' : 'var(--color-primary)'
  }));

  return (
    <div className="anlx-section">
      {/* Cuadre del periodo: las mismas cuatro cifras que la pantalla Pagos */}
      <div className="anlx-block-head">
        <h3 className="anlx-block-title">Dinero del periodo</h3>
        <p className="anlx-block-note" data-testid="analytics-financial-range">
          {rangeText}. Son las mismas cifras que muestra Pagos para esos días.
        </p>
      </div>
      <div className="anlx-kpi-grid">
        <KPICard
          title="Cobrado por tratamientos"
          value={formatCurrency(data.periodCash.collected)}
          subtitle="Sin pagos con saldo a favor"
          color="success"
        />
        <KPICard
          title="Ventas de productos"
          value={formatCurrency(data.periodCash.productSales)}
          color="info"
        />
        <KPICard
          title="Dinero devuelto"
          value={formatCurrency(data.periodCash.withdrawn)}
          subtitle="Entregado a pacientes"
          color="warning"
        />
        <KPICard
          title="Neto que quedó"
          value={formatCurrency(data.periodCash.net)}
          subtitle="Cobrado + productos − devuelto"
          color="primary"
        />
      </div>

      <div className="anlx-kpi-grid anlx-kpi-grid--3">
        <KPICard
          title="Precio promedio por tratamiento vendido"
          value={formatCurrency(data.revenue.averageTicket)}
          subtitle="De lo vendido en el periodo"
          color="info"
        />
        <KPICard
          title="Cuentas por cobrar"
          value={formatCurrency(data.accountsReceivable.total)}
          subtitle="Toda la deuda a hoy"
          color="warning"
        />
        <KPICard
          title="Valor de los tratamientos con cita futura"
          value={formatCurrency(data.cashFlow.futureAppointmentsValue)}
          subtitle={`${futureCount} ${futureCount === 1 ? 'tratamiento' : 'tratamientos'} con cita agendada. No es dinero por cobrar`}
          color="primary"
        />
      </div>

      {/* Charts Row */}
      <div className="anlx-chart-grid anlx-chart-grid--wide">
        <TrendChart
          data={data.revenue.trend}
          title="Cobrado por tratamientos, por mes"
          subtitle="Pagos por su fecha de pago"
        />
        <PieChart
          data={paymentMethodData}
          title="Cobrado por método de pago"
          totalLabel="Cobrado"
          formatter={formatCurrency}
        />
      </div>

      {/* Cash Flow and Aging */}
      <div className="anlx-chart-grid">
        <BarChart
          data={data.cashFlow.daily.slice(-30)}
          title="Cobrado por tratamientos, por día"
          subtitle="Hasta los últimos 30 días del periodo"
          xKey="date"
          yKey="amount"
          label="Cobrado"
        />
        <MetricCard
          title="Antigüedad de cuentas por cobrar"
          metrics={agingMetrics}
        />
      </div>

      {/* Top Debtors */}
      <RankingTable
        title="Top 10 Deudores"
        data={data.accountsReceivable.topDebtors.map((d) => ({
          id: d.patientId,
          name: d.patientName,
          value: d.amount
        }))}
        valueLabel="Deuda"
      />
    </div>
  );
};
