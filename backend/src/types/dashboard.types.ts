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
    // week*: semana en curso, del lunes a hoy (no depende del período elegido)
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
 * La caja de hoy: cobrado, retiros de saldo y neto, cada retiro con su autor y
 * los pagos anulados hoy.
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
    createdAt: Date;
    amount: number;
    method: string;
    note: string;
    voided: boolean;
    patientId: string;
    patientName: string;
    createdByName: string;
  }>;
  /**
   * Pagos anulados hoy (no los hechos con saldo a favor). Sólo informa: no
   * cambia cobrado, retiros ni neto. fromEarlierDay = el pago era de un día
   * anterior: lo cobrado de aquel día cambió. isCorrection = se anuló al
   * corregirlo, así que en su lugar hay otro pago con la misma fecha (lo que
   * cambió en caja es sólo la diferencia entre ambos).
   */
  voidedPayments: Array<{
    id: string;
    voidedAt: Date;
    paymentDate: Date;
    amount: number;
    method: string;
    reason: string | null;
    isCorrection: boolean;
    patientId: string;
    patientName: string;
    voidedByName: string | null;
    fromEarlierDay: boolean;
  }>;
  /**
   * Ventas de productos de hoy, aparte de lo de tratamientos (collected, net y
   * byMethod de arriba no las incluyen). Las anuladas no suman; las anuladas
   * hoy se listan, sean de hoy o de otro día.
   */
  productSales: {
    collected: number;
    sales: number;
    units: number;
    byMethod: Array<{ method: string; collected: number }>;
    voided: Array<{
      id: string;
      number: string;
      total: number;
      createdAt: Date;
      voidedAt: Date;
      reason: string | null;
      voidedByName: string | null;
      fromEarlierDay: boolean;
    }>;
  };
  /** Todo lo que entró a la caja hoy: neto de tratamientos + ventas de productos. */
  totalNet: number;
}

// ============================================
// Admin Dashboard — visión global del negocio
// ============================================
export interface AdminDashboardData {
  financials: {
    /**
     * El dinero del período, igual que la pantalla Pagos: cobrado por
     * tratamientos (pagos no anulados ni hechos con saldo, por fecha de pago),
     * ventas de productos, dinero devuelto a pacientes y neto = cobrado +
     * productos − devuelto.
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
    /** Cobrado por tratamientos por mes de la clínica. */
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
// Medical Staff Dashboard — médico, vista clínica personal
// ============================================
export interface MedicalDashboardData {
  today: {
    scheduledForClinic: number;   // total citas del día en la clínica
    attendedByMe: number;         // que yo personalmente atendí hoy
    pendingToday: any[];          // citas pendientes de atención hoy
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
  upcoming: any[];                // próximas citas de la clínica
}

// Alias para compatibilidad (el frontend aún importa NurseDashboardData en algunos lugares)
export type NurseDashboardData = MedicalDashboardData;

// ============================================
// Assistant Dashboard — asistente/enfermera, cola clínica operacional
// ============================================
export interface AssistantDashboardData {
  today: {
    total: number;
    waiting: number;        // reserved: aún no empiezan
    inProgress: number;     // in_progress: en atención ahora
    attended: number;       // attended: ya terminaron
    noShow: number;         // no_show: no llegaron
    attendanceRate: number; // attended / (attended + noShow) * 100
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
  nextUp: Array<{           // próximas 2 horas, aún en espera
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
// Sales Dashboard — vendedora, ventas + seguimiento de asistencia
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
  todayAttendance: {          // ¿llegaron mis pacientes de hoy?
    total: number;
    arrived: number;          // attended + in_progress
    waiting: number;          // reserved (aún esperamos)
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
