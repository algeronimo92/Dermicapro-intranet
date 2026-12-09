import React from 'react';
import { DashboardSkeleton } from '../../components/ui/Skeleton';
import { useAnalytics } from '../../hooks/useAnalytics';
import { analyticsService } from '../../services/analytics.service';
import { ExecutiveSummaryData, AnalyticsFilters } from '../../types/analytics.types';
import { KPICard } from '../../components/analytics/KPICard';
import { TrendChart } from '../../components/analytics/TrendChart';
import { RankingTable } from '../../components/analytics/RankingTable';
import { PieChart } from '../../components/analytics/PieChart';
import { formatPEN, useStatusColors } from '../../components/analytics/chartUtils';

interface ExecutiveSummaryProps {
  filters: AnalyticsFilters;
}

export const ExecutiveSummary: React.FC<ExecutiveSummaryProps> = ({ filters }) => {
  const { data, isLoading, error } = useAnalytics<ExecutiveSummaryData>(
    (f) => analyticsService.getExecutiveSummary(f),
    filters
  );
  const statusColors = useStatusColors();

  if (isLoading && !data) return <DashboardSkeleton />;
  if (error)     return <div className="anlx-error">Error: {error}</div>;
  if (!data)     return <div className="anlx-empty">No hay datos disponibles</div>;

  const formatCurrency = formatPEN;

  const STATUS_LABELS: Record<string, string> = {
    reserved: 'Reservada', in_progress: 'En Atención',
    attended: 'Atendida', cancelled: 'Cancelada', no_show: 'No Asistió',
  };

  const pieData = data.appointmentsByStatus.map((item) => ({
    name: STATUS_LABELS[item.status] ?? item.status,
    value: item.count,
    color: statusColors[item.status],
  }));

  return (
    <div className="anlx-section">
      {/* KPIs Row */}
      <div className="anlx-kpi-grid">
        <KPICard
          title="Cobrado por tratamientos"
          subtitle="Sin ventas de productos ni pagos con saldo a favor"
          value={formatCurrency(data.kpis.totalRevenue)}
          color="success"
        />
        <KPICard
          title="Citas del Período"
          value={data.kpis.totalAppointments}
          color="primary"
        />
        <KPICard
          title="Tasa de Asistencia"
          value={`${data.kpis.attendanceRate}%`}
          color="info"
        />
        <KPICard
          title="Comisiones Pendientes"
          value={formatCurrency(data.kpis.pendingCommissions)}
          color="warning"
        />
      </div>

      {/* Charts Row */}
      <div className="anlx-chart-grid anlx-chart-grid--wide">
        <TrendChart
          data={data.revenueTrend}
          title="Cobrado por tratamientos, por mes"
          subtitle="Pagos por su fecha de pago"
        />
        <PieChart
          data={pieData}
          title="Citas por estado"
          totalLabel="Citas"
        />
      </div>

      {/* Tables Row */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '20px' }}>
        <RankingTable
          title="Top 5 Servicios"
          data={data.topServices.map(s => ({ id: s.id, name: s.name, value: s.revenue, count: s.count }))}
          valueLabel="Vendido"
          countLabel="Ventas"
        />
      </div>
    </div>
  );
};
