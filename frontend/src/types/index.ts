export enum Role {
  admin = 'admin',
  medical_staff = 'medical_staff',
  assistant = 'assistant',
  sales = 'sales',
  accountant = 'accountant',
  inventory = 'inventory',
}

export enum Sex {
  M = 'M',
  F = 'F',
  Other = 'Other',
}

export enum AppointmentStatus {
  reserved = 'reserved',
  in_progress = 'in_progress',
  attended = 'attended',
  cancelled = 'cancelled',
  no_show = 'no_show',
}

export enum PaymentMethod {
  cash = 'cash',
  card = 'card',
  transfer = 'transfer',
  yape = 'yape',
  plin = 'plin',
  account_credit = 'account_credit',
}

export enum PaymentOrderStatus {
  pending = 'pending',
  partial = 'partial',
  paid = 'paid',
  cancelled = 'cancelled',
}

export enum PaymentType {
  payment_order_payment = 'payment_order_payment',
  reservation = 'reservation',
  service_payment = 'service_payment',
  account_credit = 'account_credit',
  penalty = 'penalty',
  other = 'other',
}

export interface RoleInfo {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  createdAt: string;
}

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  photoUrl?: string | null;
  role: RoleInfo | Role; // Soporta ambos: objeto completo o string legacy
  sex?: Sex;
  dateOfBirth?: string;
  isActive: boolean;
  mustChangePassword?: boolean;
  themeMode?: 'light' | 'dark' | 'auto';
  hasPin?: boolean;
  createdAt: string;
}

export interface Patient {
  id: string;
  firstName: string;
  lastName: string;
  dni: string;
  // Vacíos en un paciente que llegó desde el CRM: recepción los completa.
  dateOfBirth?: string | null;
  sex?: Sex | null;
  phone?: string;
  email?: string;
  address?: string;
  photoUrl?: string | null;
  accountBalance?: number;
  createdAt: string;
  createdBy?: Partial<User>;
  lastAttendedDate?: string | null;
  lastAttendedBy?: Partial<User> | null;
  orders?: Order[];
  appointments?: Appointment[];
}

export interface CreditTransaction {
  id: string;
  patientId: string;
  amountPaid: number;
  paymentMethod: PaymentMethod;
  paymentType: PaymentType;
  paymentDate: string;
  notes?: string;
  receiptUrl?: string;
  receiptUrls?: string[];
  paymentOrderId?: string;
  paymentOrder?: { id: string } | null;
  createdBy?: Partial<User>;
  createdAt: string;
}

/**
 * Lo que le pasó a un paquete vendido después de la venta (cambio de paquete,
 * conclusión, conclusión deshecha), con el antes y el después. Los nombres y el
 * motivo vienen resueltos del servidor.
 */
export interface PackageEvent {
  id: string;
  kind: 'package_change' | 'early_conclusion' | 'conclusion_reversal';
  serviceInstanceId: string;
  paymentOrderId: string | null;
  appointmentId: string | null;
  serviceName: string | null;
  date: string;
  createdBy: { id: string; firstName: string; lastName: string } | null;
  packageBefore: { label: string | null; sessions: number };
  packageAfter: { label: string | null; sessions: number };
  finalPriceBefore: number;
  finalPriceAfter: number;
  orderTotalBefore: number | null;
  orderTotalAfter: number | null;
  attendedSessions: number;
  unitPriceUsed: number | null;
  /** Con signo: lo que sumó (o restó, al deshacer) al saldo a favor. */
  balanceDelta: number;
  reasonText: string | null;
  /** La conclusión ya fue deshecha. */
  reverted: boolean;
}

/**
 * Un movimiento del saldo a favor: un abono, una reserva, un pago hecho con
 * saldo, una devolución por tratamiento concluido... El sentido y el texto
 * vienen resueltos del servidor; la pantalla sólo los pinta.
 */
export interface BalanceMovement {
  id: string;
  kind: 'top_up' | 'reservation' | 'balance_payment' | 'conclusion_refund' | 'package_change_refund'
    | 'conclusion_reversal' | 'withdrawal' | 'withdrawal_void';
  /** 'in' suma al saldo a favor, 'out' lo descuenta. */
  direction: 'in' | 'out';
  label: string;
  /** Siempre positivo. */
  amount: number;
  date: string;
  paymentMethod: PaymentMethod | null;
  paymentOrderId: string | null;
  receiptUrl: string | null;
  notes: string | null;
  createdBy: { id: string; firstName: string; lastName: string } | null;
  /** Saldo a favor que quedó tras el movimiento (retiros y sus anulaciones). */
  balanceAfter?: number | null;
  /** El retiro al que corresponde el movimiento, para poder anularlo. */
  withdrawalId?: string | null;
  /** En un retiro: ya fue anulado. */
  voided?: boolean;
}

export interface ServicePackage {
  id: string;
  serviceId: string;
  sessions: number;
  price: number;
  /** Copia del precio por sesión de su servicio (Service.unitPrice). */
  unitPrice: number;
  label?: string | null;
  /** La comisión es de cada paquete; null sólo en uno anterior a esa regla (no paga). */
  commissionType?: 'percentage' | 'fixed' | null;
  commissionRate?: number | null;
  commissionFixedAmount?: number | null;
  /** Cuadros del personal de cabina: por cambio del servicio de interés y por venta. Sin tipo = no paga. */
  cabinChangeCommissionType?: 'percentage' | 'fixed' | null;
  cabinChangeCommissionRate?: number | null;
  cabinChangeCommissionFixedAmount?: number | null;
  cabinSaleCommissionType?: 'percentage' | 'fixed' | null;
  cabinSaleCommissionRate?: number | null;
  cabinSaleCommissionFixedAmount?: number | null;
  isActive: boolean;
  deletedAt?: string | null;
}

export interface Service {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  /** Precio de una sesión suelta, sin descuento de paquete. Null: aún no lo tiene. */
  unitPrice?: number | null;
  isActive: boolean;
  deletedAt?: string | null;
  packages?: ServicePackage[];
}

export interface Order {
  /** La última cita cancelada de este tratamiento (GET /patients/:id). */
  lastCancelledAppointment?: { appointmentId: string; scheduledDate: string; cancelledAt: string } | null;
  id: string;
  patientId: string;
  serviceId: string;
  servicePackageId: string;
  totalSessions: number;
  /** Columna que nunca se escribe (siempre 0). Para mostrar, usar `attendedSessions`. */
  completedSessions: number;
  /** Sesiones realizadas, contadas de las citas atendidas. Viene en las respuestas de órdenes de pago. */
  attendedSessions?: number;
  originalPrice: number;
  discount: number;
  finalPrice: number;
  notes?: string;
  concludedAt?: string | null;
  concludeReason?: string | null;
  concludedBy?: Partial<User> | null;
  /** De dónde salió la venta: al separar la cita o en cabina (sin comisión automática). */
  saleOrigin?: SaleOrigin;
  /** Venta de golden offer de la que salió este tratamiento (null = venta normal). */
  goldenOfferSaleId?: string | null;
  /** Es el regalo de una golden offer: va en S/ 0 y no genera comisión. */
  isGift?: boolean;
  createdAt: string;
  patient?: Patient;
  service?: Service;
  servicePackage?: ServicePackage;
  createdBy?: Partial<User>;
  appointmentServices?: AppointmentService[];
  paymentOrder?: Partial<PaymentOrder>;
  /** Historia del paquete (donde el servidor la envía: paciente y detalle de orden). */
  packageEvents?: PackageEvent[];
}

/**
 * Tratamiento que quedó sin ninguna cita al cancelar la suya y que nunca
 * empezó. Lo devuelve el servidor al cancelar una cita para que la pantalla
 * pregunte: ¿el paciente va a reagendar o ya no lo quiere?
 */
export interface PackageWithoutAppointment {
  /** Id del tratamiento vendido (`ServiceInstance`). */
  id: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  finalPrice: number;
}

/** `booking`: lo vendió quien separó la cita. `upsell`: se vendió en cabina. */
export type SaleOrigin = 'booking' | 'upsell';

/** Servicio y paquete tal como los mandan la cita y las comisiones para «vino por / se hizo». */
export interface TreatmentRef {
  service: { id: string; name: string };
  servicePackage: { id: string; label: string | null; sessions: number };
}

/**
 * Servicio de interés: con qué se separó la cita (por qué vino el paciente).
 * `serviceInstanceId: null` = ese servicio ya no está en la cita (en cabina se
 * cambió por otro).
 */
export interface AppointmentInterest extends TreatmentRef {
  id: string;
  serviceInstanceId: string | null;
  price: number;
  source: 'booking' | 'backfill';
  seller: { id: string; firstName: string; lastName: string };
}

export interface AppointmentService {
  id: string;
  appointmentId: string;
  serviceInstanceId: string;
  sessionNumber?: number | null;
  createdAt: string;
  /** Sesión quitada de la cita. Ni la lista de citas ni el detalle las traen. */
  deletedAt?: string | null;
  serviceInstance: Partial<Order> & { service?: Service; servicePackage?: ServicePackage };
  appointment?: Partial<Appointment>;
}

export interface AppointmentNote {
  id: string;
  appointmentId: string;
  note: string;
  createdById: string;
  createdAt: string;
  createdBy?: Partial<User>;
}

export interface AppointmentAttendee {
  id: string;
  appointmentId: string;
  userId: string;
  addedAt: string;
  addedById: string;
  user?: Partial<User>;
  addedBy?: Partial<User>;
}

export interface ReservationPayment {
  id: string;
  receiptUrl: string | null;
  receiptUrls: string[];
  amountPaid: number;
  paymentMethod: string;
}

export interface Appointment {
  id: string;
  patientId: string;
  scheduledDate: string;
  durationMinutes: number;
  status: AppointmentStatus;
  reservationAmount?: number;
  reservationPayment?: ReservationPayment | null;
  attendedAt?: string;
  createdAt: string;
  /** 'crm' cuando la cita se agendó en el CRM y llegó por la integración. */
  externalSource?: string | null;
  patient?: Patient;
  createdBy?: Partial<User>;
  attendedBy?: Partial<User>;
  /** En la lista de citas de cada persona sólo llega `user` (id y nombre). */
  attendees?: AppointmentAttendee[];
  /** Veces que se le cambió la fecha. Sólo en la lista de citas. */
  rescheduleCount?: number;
  appointmentServices?: AppointmentService[]; // TODAS las sesiones de esta cita
  /** Con qué se separó la cita («vino por»). Sólo en el detalle de la cita. */
  interests?: AppointmentInterest[];
  patientRecords?: PatientRecord[]; // Registros médicos de esta cita
  appointmentNotes?: AppointmentNote[]; // Notas de atención
}

export interface BodyMeasurement {
  // Medidas básicas en cm
  height?: number; // Altura/Estatura

  // Medidas corporales en cm
  waist?: number; // Cintura
  chest?: number; // Pecho
  hips?: number; // Cadera
  leftArm?: number; // Brazo izquierdo
  rightArm?: number; // Brazo derecho
  leftThigh?: number; // Muslo izquierdo
  rightThigh?: number; // Muslo derecho
  leftCalf?: number; // Pantorrilla izquierda
  rightCalf?: number; // Pantorrilla derecha

  // Grosor de piel/grasa en mm
  abdomen?: number; // Abdomen
  triceps?: number; // Tríceps
  subscapular?: number; // Subescapular
  suprailiac?: number; // Suprailiaco
  thigh?: number; // Muslo

  // Otras medidas
  [key: string]: number | undefined; // Permite medidas personalizadas
}

export interface PatientRecord {
  id: string;
  patientId: string;
  appointmentId: string;
  weight?: number;
  bodyMeasurement?: BodyMeasurement;
  healthNotes?: string;
  beforePhotoUrls?: string[];
  afterPhotoUrls?: string[];
  createdAt: string;
  appointment?: Appointment;
  createdBy?: Partial<User>;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  mustChangePassword?: boolean;
  user: User;
}

export interface PaymentOrder {
  id: string;
  patientId: string;
  totalAmount: number;
  status: PaymentOrderStatus;
  dueDate?: string;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string | null;
  cancelledById?: string | null;
  cancelReason?: string | null;
  orders?: (Order & { service?: Service })[]; // N:1 - Una orden de pago tiene muchas órdenes
  patient?: Partial<Patient>;
  createdBy?: Partial<User>;
  cancelledBy?: Partial<User> | null;
  payments?: Payment[];
  /** Pagado neto (pagos de orden no anulados menos lo devuelto a saldo). Lo calcula el backend. */
  totalPaid?: number;
  /** Lo que falta pagar; nunca negativo. Lo calcula el backend. */
  balance?: number;
  /** Lo que la orden ya devolvió a saldo a favor. */
  refundedNet?: number;
  /** Lo pagado por encima del total, si lo hay. */
  overpaid?: number;
}

export interface Payment {
  id: string;
  patientId: string;
  paymentOrderId?: string;
  appointmentId?: string;
  amountPaid: number;
  paymentMethod: PaymentMethod;
  paymentType: PaymentType;
  paymentDate: string;
  receiptUrl?: string;
  receiptUrls?: string[];
  notes?: string;
  createdById: string;
  createdAt: string;
  voidedAt?: string | null;
  voidedById?: string | null;
  voidReason?: string | null;
  patient?: Partial<Patient>;
  paymentOrder?: Partial<PaymentOrder>;
  appointment?: Partial<Appointment>;
  createdBy?: Partial<User>;
  voidedBy?: Partial<User> | null;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// Session Operations para integración con simulación
export interface SessionOperations {
  toDelete: string[];  // IDs de AppointmentService a eliminar (soft delete)
  toCreate: Array<{
    orderId?: string;
    servicePackageId: string;
    sessionNumber: number;
    tempPackageId?: string;
  }>;
  newOrders: Array<{
    servicePackageId: string;
    totalSessions: number;
    tempPackageId: string;
  }>;
  orderPriceUpdates?: Array<{
    orderId: string;
    finalPrice: number;
  }>;
}

export interface UpdateAppointmentDto {
  patientId?: string;
  scheduledDate?: string;
  durationMinutes?: number;
  status?: AppointmentStatus;
  sessionOperations?: SessionOperations;
}

export interface CreateAppointmentDto {
  patientId: string;
  scheduledDate: string;
  durationMinutes: number;
  reservationAmount?: number;
  reservationPaymentMethod?: string;
  services?: any[];  // Para modo create (legacy)
  sessionOperations?: SessionOperations;  // Para modo edit (nuevo)
}

/**
 * Módulos cuyo acceso decide Empleados -> Privilegios (privilegios de la base),
 * no el rol. Lo calcula el backend en GET /auth/me/modules.
 */
export interface ModuleAccess {
  invoices: { view: boolean; create: boolean; edit: boolean; delete: boolean };
  inventory: {
    view: boolean; create: boolean; edit: boolean; changes: boolean;
    purchases: boolean; purchase: boolean; purchaseInvoice: boolean;
    returns: boolean; return: boolean;
    counts: boolean; count: boolean;
  };
  /** Venta de productos: ver las ventas, vender y anular. */
  productSales: { view: boolean; sell: boolean; void: boolean };
}

export const NO_MODULE_ACCESS: ModuleAccess = {
  invoices: { view: false, create: false, edit: false, delete: false },
  inventory: {
    view: false, create: false, edit: false, changes: false,
    purchases: false, purchase: false, purchaseInvoice: false,
    returns: false, return: false,
    counts: false, count: false,
  },
  productSales: { view: false, sell: false, void: false },
};
