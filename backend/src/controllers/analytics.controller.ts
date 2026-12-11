import { Request, Response } from 'express';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { analyticsService } from '../services/analytics/analytics.service';
import { AnalyticsFilters } from '../types/analytics.types';
import { isValidDateString, shiftDateKey } from '../utils/dateUtils';

const PERIODS = ['today', 'week', 'month', 'year', 'custom'] as const;
type Period = typeof PERIODS[number];

/**
 * Una fecha del rango personalizado: un día de la clínica (AAAA-MM-DD).
 * También se acepta la medianoche UTC de ese día (`AAAA-MM-DDT00:00:00.000Z`),
 * que es lo que mandaba la pantalla anterior queriendo decir ese mismo día.
 * Cualquier otra fecha con hora se rechaza: no dice a qué día se refiere.
 */
function parseDay(value: unknown, name: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  const match = typeof value === 'string'
    ? /^(\d{4}-\d{2}-\d{2})(T00:00:00(\.0+)?Z)?$/.exec(value.trim())
    : null;
  // `shiftDateKey(día, 0)` devuelve otro día cuando el del texto no existe (31 de febrero).
  if (!match || !isValidDateString(match[1]) || shiftDateKey(match[1], 0) !== match[1]) {
    throw new AppError(`La ${name} no es válida (use AAAA-MM-DD)`, 400);
  }
  return match[1];
}

/** Lee el periodo de la consulta. Lo que no se entiende es 400, nunca un rango inventado. */
export function parseAnalyticsFilters(query: Request['query']): AnalyticsFilters {
  const rawPeriod = query.period;
  if (rawPeriod !== undefined && rawPeriod !== '' && !PERIODS.includes(rawPeriod as Period)) {
    throw new AppError('Periodo no válido', 400);
  }
  const period = (rawPeriod || 'month') as Period;
  if (period !== 'custom') return { period };

  const startDate = parseDay(query.startDate, 'fecha de inicio');
  const endDate = parseDay(query.endDate, 'fecha de fin');
  if (!startDate || !endDate) {
    throw new AppError('Elija la fecha de inicio y la fecha de fin', 400);
  }
  if (startDate > endDate) {
    throw new AppError('La fecha de inicio no puede ser posterior a la fecha de fin', 400);
  }
  return { period, startDate, endDate };
}

const optionalId = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

function handler(
  label: string,
  fallbackMessage: string,
  run: (filters: AnalyticsFilters, req: Request) => Promise<unknown>,
) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const filters = parseAnalyticsFilters(req.query);
      res.json(await run(filters, req));
    } catch (error: any) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      logUnexpectedError(req, error);
      console.error(`${label} error:`, error);
      res.status(500).json({ error: error.message || fallbackMessage });
    }
  };
}

export const getExecutiveSummary = handler(
  'Executive summary', 'Error al obtener resumen ejecutivo',
  (filters) => analyticsService.getExecutiveSummary(filters),
);

export const getFinancialAnalytics = handler(
  'Financial analytics', 'Error al obtener analíticas financieras',
  (filters) => analyticsService.getFinancialAnalytics(filters),
);

export const getOperationsAnalytics = handler(
  'Operations analytics', 'Error al obtener analíticas de operaciones',
  (filters) => analyticsService.getOperationsAnalytics(filters),
);

export const getSalesAnalytics = handler(
  'Sales analytics', 'Error al obtener analíticas de ventas',
  (filters, req) => analyticsService.getSalesAnalytics({ ...filters, salesPersonId: optionalId(req.query.salesPersonId) }),
);

export const getCustomerAnalytics = handler(
  'Customer analytics', 'Error al obtener analíticas de clientes',
  (filters) => analyticsService.getCustomerAnalytics(filters),
);

export const getServiceAnalytics = handler(
  'Service analytics', 'Error al obtener analíticas de servicios',
  (filters, req) => analyticsService.getServiceAnalytics({ ...filters, serviceId: optionalId(req.query.serviceId) }),
);
