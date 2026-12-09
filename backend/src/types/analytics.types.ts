// ============================================
// FILTERS
// ============================================
export interface AnalyticsFilters {
  period?: 'today' | 'week' | 'month' | 'year' | 'custom';
  /** Solo con `period: 'custom'`: días de la clínica (AAAA-MM-DD), ambos incluidos. */
  startDate?: string;
  endDate?: string;
  serviceId?: string;
  salesPersonId?: string;
}

// ============================================
// COMMON TYPES
// ============================================
export interface TrendData {
  month: string;
  value: number;
}

export interface RankingItem {
  id: string;
  name: string;
  value: number;
  percentage?: number;
}

// ============================================
// EXECUTIVE SUMMARY
// ============================================
export interface ExecutiveSummaryData {
  kpis: {
    totalRevenue: number;
    totalAppointments: number;
    attendanceRate: number;
    pendingCommissions: number;
  };
  revenueTrend: TrendData[];
  topServices: {
    id: string;
    name: string;
    count: number;
    revenue: number;
  }[];
  appointmentsByStatus: {
    status: string;
    count: number;
    percentage: number;
  }[];
}

// ============================================
// FINANCIAL ANALYTICS
// ============================================
export interface FinancialAnalyticsData {
  revenue: {
    total: number;
    byPaymentMethod: {
      method: string;
      amount: number;
      count: number;
      percentage: number;
    }[];
    trend: TrendData[];
    averageTicket: number;
  };
  cashFlow: {
    daily: { date: string; amount: number }[];
    /**
     * Precio de los tratamientos que tienen al menos una cita agendada de ahora
     * en adelante, cada tratamiento contado una sola vez. No depende del
     * periodo y no es dinero por cobrar (puede estar ya pagado).
     */
    futureAppointmentsValue: number;
    futureAppointmentsTreatments: number;
  };
  /** El mismo cuadre del periodo que la pantalla Pagos (`getPeriodCash`). */
  periodCash: {
    collected: number;
    productSales: number;
    withdrawn: number;
    net: number;
  };
  /** Los días de la clínica que cubre el periodo, ambos incluidos. */
  range: { dateFrom: string; dateTo: string };
  accountsReceivable: {
    total: number;
    aging: {
      range: string;
      amount: number;
      count: number;
    }[];
    topDebtors: {
      patientId: string;
      patientName: string;
      amount: number;
    }[];
  };
}

// ============================================
// OPERATIONS ANALYTICS
// ============================================
export interface OperationsAnalyticsData {
  appointments: {
    total: number;
    completed: number;
    cancelled: number;
    noShows: number;
    attendanceRate: number;
  };
  scheduling: {
    byDayOfWeek: {
      day: string;
      count: number;
    }[];
    byTimeSlot: {
      hour: number;
      count: number;
    }[];
    averageWaitTime: number; // minutos
  };
  utilization: {
    rate: number; // Porcentaje de slots ocupados
    peakHours: string[];
    lowHours: string[];
  };
  upcomingAppointments: {
    id: string;
    scheduledDate: Date;
    patient: {
      firstName: string;
      lastName: string;
    };
    services: string[];
    status: string;
  }[];
}

// ============================================
// SALES ANALYTICS
// ============================================
export interface SalesAnalyticsData {
  overview: {
    totalOrders: number;
    totalRevenue: number;
    averageOrderValue: number;
    conversionRate: number;
  };
  salesPeople: {
    id: string;
    name: string;
    ordersCount: number;
    revenue: number;
    commissionsEarned: number;
    ranking: number;
  }[];
  commissions: {
    total: number; // count
    pending: number; // count
    approved: number; // count
    paid: number; // count
    totalAmount: number; // sum
    totalPending: number; // sum
    totalApproved: number; // sum
    totalPaid: number; // sum
    byStatus: {
      status: string;
      amount: number;
      count: number;
    }[];
  };
  topServices: {
    serviceId: string;
    serviceName: string;
    unitsSold: number;
    revenue: number;
  }[];
}

// ============================================
// CUSTOMER ANALYTICS
// ============================================
export interface CustomerAnalyticsData {
  overview: {
    totalPatients: number;
    newPatients: number;
    returningPatients: number;
    churnRate: number;
  };
  demographics: {
    byGender: {
      gender: string;
      count: number;
      percentage: number;
    }[];
    byAgeRange: {
      range: string;
      count: number;
      percentage: number;
    }[];
  };
  lifetime: {
    averageCLV: number; // Customer Lifetime Value (dinero pagado)
    topCustomers: {
      patientId: string;
      patientName: string;
      totalSpent: number;
      appointmentsCount: number;
    }[];
  };
  accountsReceivable: {
    totalDebt: number; // Total por cobrar
    debtorCount: number; // Cantidad de deudores
    topDebtors: {
      patientId: string;
      patientName: string;
      totalDebt: number; // Órdenes de pago + órdenes sin ODP
      paymentOrdersDebt: number; // Solo órdenes de pago pendientes
      ordersWithoutPaymentOrder: number; // Solo órdenes sin orden de pago
    }[];
  };
  retention: {
    rate: number;
    repeatCustomerRate: number;
    averageDaysBetweenVisits: number;
  };
}

// ============================================
// SERVICE ANALYTICS
// ============================================
export interface ServiceAnalyticsData {
  overview: {
    totalServices: number;
    activeServices: number;
    totalRevenue: number;
  };
  performance: {
    serviceId: string;
    serviceName: string;
    timesOrdered: number;
    revenue: number;
    averagePrice: number;
    completionRate: number;
  }[];
  pricing: {
    averageServicePrice: number;
    priceRange: {
      min: number;
      max: number;
    };
  };
  packages: {
    packageId: string;
    packageName: string;
    serviceName: string;
    price: number;
    popularity: number;
  }[];
}
