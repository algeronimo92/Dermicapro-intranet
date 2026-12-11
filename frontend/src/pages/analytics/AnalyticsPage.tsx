import React, { useState, useMemo, useEffect } from 'react';
import { Role } from '../../types';
import { DatePicker } from '../../components/DatePicker';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { ExecutiveSummary } from './ExecutiveSummary';
import { FinancialAnalytics } from './FinancialAnalytics';
import { OperationsAnalytics } from './OperationsAnalytics';
import { SalesAnalytics } from './SalesAnalytics';
import { CustomerAnalytics } from './CustomerAnalytics';
import { ServiceAnalytics } from './ServiceAnalytics';
import './AnalyticsPage.css';

type TabType = 'executive' | 'financial' | 'operations' | 'sales' | 'customers' | 'services';
type PeriodType = 'today' | 'week' | 'month' | 'year' | 'custom';

export const AnalyticsPage: React.FC = () => {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  // Leer valores iniciales de la URL
  const tabFromUrl = (searchParams.get('tab') as TabType) || 'executive';
  const periodFromUrl = (searchParams.get('period') as PeriodType) || 'month';
  const startDateFromUrl = searchParams.get('startDate') || '';
  const endDateFromUrl = searchParams.get('endDate') || '';

  const [activeTab, setActiveTab] = useState<TabType>(tabFromUrl);
  const [period, setPeriod] = useState<PeriodType>(periodFromUrl);
  const [startDate, setStartDate] = useState<string>(startDateFromUrl);
  const [endDate, setEndDate] = useState<string>(endDateFromUrl);

  // Actualizar URL cuando cambian los estados
  useEffect(() => {
    const params: Record<string, string> = {
      tab: activeTab,
      period: period,
    };

    if (period === 'custom' && startDate && endDate) {
      params.startDate = startDate;
      params.endDate = endDate;
    }

    setSearchParams(params, { replace: true });
  }, [activeTab, period, startDate, endDate, setSearchParams]);

  const filters = useMemo(() => ({
    period,
    // Los dos días tal como se eligieron (AAAA-MM-DD); el servidor los toma completos.
    ...(period === 'custom' && startDate && endDate && { startDate, endDate })
  }), [period, startDate, endDate]);

  // En «Personalizado» no se consulta nada hasta tener un rango que se pueda pedir.
  const customHint = period !== 'custom' ? null
    : !startDate || !endDate ? 'Elija la fecha de inicio y la fecha de fin para ver las cifras.'
      : startDate > endDate ? 'La fecha de inicio no puede ser posterior a la fecha de fin.'
        : null;

  const isAdmin = user?.role
    ? (typeof user.role === 'string' ? user.role === Role.admin : user.role.name === Role.admin)
    : false;

  if (!isAdmin) {
    return (
      <div className="page-container">
        <div className="access-denied">
          <h2>Acceso Denegado</h2>
          <p>Solo los administradores pueden acceder a Analytics.</p>
        </div>
      </div>
    );
  }

  const tabs = [
    { id: 'executive' as TabType, label: 'Resumen Ejecutivo' },
    { id: 'financial' as TabType, label: 'Finanzas' },
    { id: 'operations' as TabType, label: 'Operaciones' },
    { id: 'sales' as TabType, label: 'Ventas' },
    { id: 'customers' as TabType, label: 'Clientes' },
    { id: 'services' as TabType, label: 'Servicios' },
  ];

  return (
    <div className="page-container analytics-page">
      <div className="page-header">
        <h1>Analíticas</h1>
        <div className="period-selector">
          {(['today', 'week', 'month', 'year', 'custom'] as const).map((p) => (
            <button
              key={p}
              onClick={() => setPeriod(p)}
              className={`period-button ${period === p ? 'active' : ''}`}
            >
              {p === 'today' ? 'Hoy' : p === 'week' ? 'Semana' : p === 'month' ? 'Mes' : p === 'year' ? 'Año' : 'Personalizado'}
            </button>
          ))}
        </div>
      </div>

      {period === 'custom' && (
        <div className="custom-date-range">
          <div className="date-input-group">
            <label>Fecha Inicio:</label>
            <DatePicker
              value={startDate}
              onChange={setStartDate}
              maxDate={new Date()}
              placeholder="Fecha inicio"
            />
          </div>
          <div className="date-input-group">
            <label>Fecha Fin:</label>
            <DatePicker
              value={endDate}
              onChange={setEndDate}
              maxDate={new Date()}
              minDate={startDate ? new Date(startDate + 'T12:00:00') : undefined}
              placeholder="Fecha fin"
            />
          </div>
        </div>
      )}

      <div className="analytics-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`tab-button ${activeTab === tab.id ? 'active' : ''}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="analytics-content">
        {customHint && <div className="anlx-empty" role="status">{customHint}</div>}
        {!customHint && <>
        {activeTab === 'executive' && <ExecutiveSummary filters={filters} />}
        {activeTab === 'financial' && <FinancialAnalytics filters={filters} />}
        {activeTab === 'operations' && <OperationsAnalytics filters={filters} />}
        {activeTab === 'sales' && <SalesAnalytics filters={filters} />}
        {activeTab === 'customers' && <CustomerAnalytics filters={filters} />}
        {activeTab === 'services' && <ServiceAnalytics filters={filters} />}
        </>}
      </div>
    </div>
  );
};
