// DTOs y tipos para los dashboards específicos por rol

export interface DashboardFilters {
  dateFrom?: string;
  dateTo?: string;
  period?: 'today' | 'week' | 'month' | 'year';
}

// ============================================
// Ritmo del negocio — series diarias/semanales (hora de la clínica, UTC-5)
// ============================================

/** Un día del calendario de la clínica */
export interface DailyActivityPoint {
  date: string;        // YYYY-MM-DD
  sold: number;        // valor de los servicios vendidos ese día
  collected: number;   // pagos efectivamente cobrados (no anulados)
  salesCount: number;  // nº de servicios vendidos
  scheduled: number;   // citas agendadas (excluye canceladas)
  attended: number;    // citas atendidas
  noShow: number;
}

/** Una semana ISO (lunes a domingo) */
export interface WeeklyActivityPoint {
  weekStart: string;   // lunes, YYYY-MM-DD
  weekEnd: string;     // domingo, YYYY-MM-DD
  sold: number;
  collected: number;
  salesCount: number;
  scheduled: number;
  attended: number;
}

/** Patrón acumulado por día de la semana en todo el período */
export interface WeekdayActivityPoint {
  weekday: number;      // 1 = lunes ... 7 = domingo (ISO-8601)
  label: string;        // 'Lun', 'Mar', ...
  sold: number;
  collected: number;
  scheduled: number;
  attended: number;
  occurrences: number;  // nº de veces que ese día cayó dentro del período
  avgSold: number;
  avgScheduled: number;
  avgAttended: number;
}

export interface ActivityMetrics {
  daily: DailyActivityPoint[];
  weekly: WeeklyActivityPoint[];
  byWeekday: WeekdayActivityPoint[];
  summary: {
    todaySold: number;
    todayCollected: number;
    todayScheduled: number;
    todayAttended: number;
    weekSold: number;
    weekCollected: number;
    weekScheduled: number;
    weekAttended: number;
    avgDailySold: number;
    avgDailyAttended: number;
    attendanceRate: number;      // atendidas / agendadas del período, en %
    bestWeekday: string | null;  // día con mayor venta promedio
    periodDays: number;          // días cubiertos por weekly/byWeekday
    dailyRangeDays: number;      // días cubiertos por la serie diaria
  };
}

/**
 * La caja de hoy: cobrado, retiros de saldo y neto, y cada retiro con su autor.
 * Por método, cobrado y retirado van por separado (no se restan).
 */
export interface CashBoxDay {
  date: string; // día de la clínica, YYYY-MM-DD
  collected: number;
  withdrawn: number;
  net: number;
  byMethod: Array<{ method: string; collected: number; withdrawn: number }>;
  withdrawals: Array<{
    id: string;
    createdAt: string;
    amount: number;
    method: string;
    note: string;
    voided: boolean;
    patientId: string;
    patientName: string;
    createdByName: string;
  }>;
  /**
   * Pagos anulados hoy (sin los hechos con saldo a favor), del más reciente al
   * más antiguo. Sólo informa: no cambia cobrado, retirado ni neto. Un backend
   * anterior no lo envía.
   */
  voidedPayments?: Array<{
    id: string;
    voidedAt: string;
    paymentDate: string;
    amount: number;
    method: string;
    reason: string | null;
    patientId: string;
    patientName: string;
    voidedByName: string | null;
    /** Se anuló al corregirlo: en su lugar quedó otro pago con la misma fecha. */
    isCorrection?: boolean;
    /** El pago se cobró un día anterior al de hoy. */
    fromEarlierDay: boolean;
  }>;
  /**
   * Ventas de productos de hoy, aparte de los tratamientos (collected, net y
   * byMethod de arriba no las incluyen). Las anuladas no suman; las anuladas
   * hoy se listan, sean de hoy o de otro día. Un backend anterior no lo envía.
   */
  productSales?: CashBoxProductSales;
  /** Todo lo que entró a la caja hoy: neto de tratamientos + ventas de productos. */
  totalNet?: number;
}

export interface CashBoxProductSales {
  collected: number;
  sales: number;
  units: number;
  byMethod: Array<{ method: string; collected: number }>;
  voided: Array<{
    id: string;
    number: string;
    total: number;
    createdAt: string;
    voidedAt: string;
    reason: string | null;
    voidedByName: string | null;
    fromEarlierDay: boolean;
  }>;
}

// ============================================
// Admin Dashboard — visión global del negocio
// ============================================
export interface AdminDashboardData {
  financials: {
    /**
     * El dinero del período, igual que la pantalla Pagos: cobrado por
     * tratamientos, ventas de productos, dinero devuelto a pacientes y
     * neto = cobrado + productos − devuelto.
     */
    collected: number;
    productSales: number;
    withdrawn: number;
    net: number;
    /**
     * Cobrado por tratamientos en el período anterior del mismo tamaño (ayer,
     * los 7 días anteriores, el mes anterior o los doce meses anteriores).
     */
    previousCollected: number;
    /** Días de la clínica que se sumaron (YYYY-MM-DD), ambos incluidos. */
    dateFrom: string;
    dateTo: string;
    /** Cobrado por tratamientos por mes. */
    monthlyRevenue: Array<{ month: string; amount: number }>;
    paymentsByMethod: Array<{ method: string; amount: number }>;
  };
  appointments: {
    total: number;
    today: number;
    thisWeek: number;
    byStatus: Array<{ status: string; count: number }>;
  };
  sales: {
    totalOrders: number;
    totalOrdersValue: number;
    topServices: Array<{
      serviceId: string;
      name: string;
      count: number;
      revenue: number;
    }>;
  };
  commissions: {
    pending: number;
    approved: number;
    paid: number;
    totalAmount: number;
  };
  patients: {
    total: number;
    byPeriod: Array<{ period: string; count: number }>;
    granularity: 'day' | 'month';
  };
  activity: ActivityMetrics;
  cashToday: CashBoxDay;
}

// ============================================
// Medical Staff Dashboard — médico, clínica personal
// ============================================
export interface MedicalDashboardData {
  today: {
    scheduledForClinic: number;
    attendedByMe: number;
    pendingToday: any[];
  };
  personal: {
    attendedThisWeek: number;
    attendedThisMonth: number;
    myTopServices: Array<{
      serviceId: string;
      name: string;
      count: number;
    }>;
  };
  upcoming: any[];
}

// Alias de compatibilidad
export type NurseDashboardData = MedicalDashboardData;

// ============================================
// Assistant Dashboard — asistente, cola clínica
// ============================================
export interface AssistantDashboardData {
  today: {
    total: number;
    waiting: number;
    inProgress: number;
    attended: number;
    noShow: number;
    attendanceRate: number;
  };
  queue: Array<{
    id: string;
    scheduledDate: string;
    status: string;
    durationMinutes: number;
    patient: {
      id: string;
      firstName: string;
      lastName: string;
      phone: string;
    };
    services: string[];
  }>;
  nextUp: Array<{
    id: string;
    scheduledDate: string;
    minutesUntil: number;
    patient: { firstName: string; lastName: string };
    services: string[];
  }>;
  week: {
    total: number;
    attended: number;
    noShow: number;
    noShowRate: number;
  };
}

// ============================================
// Sales Dashboard — ventas + asistencia de sus pacientes
// ============================================
export interface SalesDashboardData {
  sales: {
    totalOrders: number;
    /** Vendido: valor de los paquetes vendidos (no dinero cobrado). */
    totalRevenue: number;
    monthlyRevenue: Array<{ month: string; amount: number }>;
  };
  commissions: {
    pending: number;
    approved: number;
    paid: number;
    totalEarned: number;
    history: any[];
  };
  patients: {
    total: number;
    recentAppointments: any[];
  };
  goals: {
    monthly: number;
    achieved: number;
    percentage: number;
  };
  todayAttendance: {
    total: number;
    arrived: number;
    waiting: number;
    noShow: number;
    queue: Array<{
      id: string;
      scheduledDate: string;
      status: string;
      patient: { firstName: string; lastName: string };
      services: string[];
    }>;
  };
}

export type DashboardData =
  | AdminDashboardData
  | MedicalDashboardData
  | AssistantDashboardData
  | SalesDashboardData;
