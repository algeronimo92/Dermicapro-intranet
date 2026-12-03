/**
 * Catálogo de lo que el admin puede administrar desde
 * Empleados -> Privilegios de base de datos.
 *
 * Es una lista blanca: el backend sólo ejecuta GRANT/REVOKE sobre estas tablas
 * y estos privilegios, nunca sobre un nombre que venga del cliente sin pasar
 * por aquí. Una tabla nueva no aparece en la pantalla hasta agregarla.
 */
export const OBJECT_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const;
export type ObjectPrivilege = typeof OBJECT_PRIVILEGES[number];

export interface DbTable {
  name: string;
  label: string;
  module: string;
  /**
   * Tope de lo que se puede dar desde la pantalla (si falta, los cuatro).
   * Es para tablas que son historial: marcar "Modificar" o "Eliminar" con un
   * clic dejaría reescribirlo. Lo que quede fuera del tope sólo lo da una
   * migración; la pantalla lo muestra como fijo y no lo quita.
   */
  allowed?: readonly ObjectPrivilege[];
}

export const DB_TABLES: DbTable[] = [
  { name: 'patients',                       label: 'Pacientes',                   module: 'Pacientes' },
  { name: 'patient_records',                label: 'Historias clínicas',          module: 'Pacientes' },
  { name: 'appointments',                   label: 'Citas',                       module: 'Citas' },
  { name: 'appointment_attendees',          label: 'Personal asignado a citas',   module: 'Citas' },
  { name: 'appointment_notes',              label: 'Notas de citas',              module: 'Citas' },
  { name: 'sessions',                       label: 'Sesiones de citas',           module: 'Citas' },
  // Historial de cambios de fecha y de estado de las citas: sólo se inserta.
  // Quien puede modificar citas necesita SELECT e INSERT aquí (lo da la migración).
  { name: 'appointment_changes',            label: 'Historial de cambios de citas', module: 'Citas', allowed: ['SELECT', 'INSERT'] },
  // Servicio de interés de cada cita (con qué se separó). Quien crea o modifica
  // citas lo anota y lo corrige (lo da la migración); nunca se edita una fila.
  { name: 'appointment_interests',          label: 'Servicio de interés de citas', module: 'Citas', allowed: ['SELECT', 'INSERT', 'DELETE'] },
  { name: 'services',                       label: 'Servicios',                   module: 'Servicios' },
  { name: 'service_packages',               label: 'Paquetes de servicios',       module: 'Servicios' },
  { name: 'service_instances',              label: 'Paquetes vendidos',           module: 'Servicios' },
  // Golden offers: el catálogo sólo lo edita administración (dueño de la tabla);
  // una venta se anota y nunca se edita.
  { name: 'golden_offers',                  label: 'Golden offers',               module: 'Servicios', allowed: ['SELECT'] },
  { name: 'golden_offer_items',             label: 'Servicios de cada golden offer', module: 'Servicios', allowed: ['SELECT'] },
  { name: 'golden_offer_sales',             label: 'Ventas de golden offer',      module: 'Servicios', allowed: ['SELECT', 'INSERT'] },
  { name: 'ordenes_de_pago',                label: 'Órdenes de pago',             module: 'Pagos' },
  { name: 'payments',                       label: 'Pagos',                       module: 'Pagos' },
  { name: 'commissions',                    label: 'Comisiones',                  module: 'Pagos' },
  // Historial de cambios de paquete y devoluciones a saldo: sólo se inserta.
  { name: 'service_instance_adjustments',   label: 'Ajustes de paquetes vendidos', module: 'Pagos', allowed: ['SELECT', 'INSERT'] },
  // Dinero entregado al paciente. Registrar retiros (INSERT) es del personal
  // médico por decisión de la dueña y lo fija la migración, no esta pantalla.
  { name: 'balance_withdrawals',            label: 'Retiros de saldo a favor',    module: 'Pagos', allowed: ['SELECT'] },
  { name: 'registered_invoices',            label: 'Facturas',                    module: 'Facturas' },
  { name: 'registered_invoice_attachments', label: 'Adjuntos de facturas',        module: 'Facturas' },
  { name: 'invoice_object_deletions',       label: 'Limpieza de adjuntos',        module: 'Facturas' },
  { name: 'products',                       label: 'Productos',                   module: 'Inventario' },
  { name: 'inventory_movements',            label: 'Movimientos de inventario',   module: 'Inventario' },
  { name: 'purchases',                      label: 'Compras de productos',        module: 'Inventario' },
  { name: 'purchase_items',                 label: 'Productos de cada compra',    module: 'Inventario' },
  { name: 'supplier_returns',               label: 'Devoluciones al proveedor',   module: 'Inventario' },
  { name: 'supplier_return_items',          label: 'Productos de cada devolución', module: 'Inventario' },
  { name: 'stock_counts',                   label: 'Conteos de inventario',       module: 'Inventario' },
  { name: 'stock_count_items',              label: 'Productos de cada conteo',    module: 'Inventario' },
  { name: 'stock_count_drafts',             label: 'Conteos en curso (borradores)', module: 'Inventario' },
  { name: 'product_changes',                label: 'Historial de cambios de productos', module: 'Inventario' },
  { name: 'supplier_return_followups',      label: 'Respuesta del proveedor a devoluciones', module: 'Inventario' },
  { name: 'product_invoice_aliases',        label: 'Nombres de productos en facturas', module: 'Inventario' },
  // Venta de productos. Las líneas y los pagos no se modifican nunca (trigger);
  // la venta sólo se anula (UPDATE) y la comisión cambia de estado.
  { name: 'product_sales',                  label: 'Ventas de productos',         module: 'Ventas de productos', allowed: ['SELECT', 'INSERT', 'UPDATE'] },
  { name: 'product_sale_items',             label: 'Productos de cada venta',     module: 'Ventas de productos', allowed: ['SELECT', 'INSERT'] },
  { name: 'product_sale_payments',          label: 'Pagos de cada venta',         module: 'Ventas de productos', allowed: ['SELECT', 'INSERT'] },
  { name: 'product_sale_commissions',       label: 'Comisiones por productos',    module: 'Ventas de productos', allowed: ['SELECT', 'INSERT', 'UPDATE'] },
  { name: 'users',                          label: 'Usuarios',                    module: 'Sistema' },
  { name: 'roles',                          label: 'Roles',                       module: 'Sistema' },
  { name: 'system_settings',                label: 'Configuración del sistema',   module: 'Sistema' },
];

export const DB_TABLE_NAMES = new Set(DB_TABLES.map(t => t.name));

export const tableLabel = (name: string): string =>
  DB_TABLES.find(t => t.name === name)?.label ?? name;

/** Privilegios de la tabla que se administran desde la pantalla. */
export const allowedPrivileges = (name: string): readonly ObjectPrivilege[] =>
  DB_TABLES.find(t => t.name === name)?.allowed ?? OBJECT_PRIVILEGES;
