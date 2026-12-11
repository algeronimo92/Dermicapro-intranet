import { ObjectPrivilege } from './dbPrivileges';

/**
 * Módulos cuyo acceso decide la matriz de Empleados -> Privilegios en vez de un
 * rol fijo. Cada acción lista todo lo que sus consultas tocan, para que el
 * botón aparezca sólo si la operación completa va a pasar en PostgreSQL (si
 * no, una subida de adjuntos podría quedar a medias).
 *
 * Toda acción exige además la de "view": sin ver el módulo no se llega a ella.
 */
export type TablePrivilege = readonly [table: string, privilege: ObjectPrivilege];

export const MODULES = {
  invoices: {
    view: [['registered_invoices', 'SELECT'], ['registered_invoice_attachments', 'SELECT']],
    create: [['registered_invoices', 'INSERT'], ['registered_invoice_attachments', 'INSERT']],
    edit: [
      ['registered_invoices', 'UPDATE'],
      ['registered_invoice_attachments', 'INSERT'],
      ['registered_invoice_attachments', 'DELETE'],
      ['invoice_object_deletions', 'INSERT'],
    ],
    // Los adjuntos se borran en cascada (lo hace PostgreSQL, sin privilegio aparte).
    delete: [['registered_invoices', 'DELETE'], ['invoice_object_deletions', 'INSERT']],
  },
  inventory: {
    view: [['products', 'SELECT'], ['inventory_movements', 'SELECT']],
    // Crear la ficha del producto (sin stock: el stock entra por compras o conteos).
    create: [['products', 'INSERT']],
    // Datos del producto y su alerta de stock (mínimo y objetivo). Cada cambio
    // queda en el historial de la ficha.
    edit: [['products', 'UPDATE'], ['product_changes', 'SELECT'], ['product_changes', 'INSERT']],
    // Ver el historial de cambios de la ficha (quién cambió el mínimo, el precio...).
    changes: [['product_changes', 'SELECT']],
    // Ver las compras registradas (y de qué compra salió cada entrada).
    purchases: [['purchases', 'SELECT'], ['purchase_items', 'SELECT']],
    // Registrar una compra: suma stock y deja su movimiento ligado a la línea.
    // También aprende cómo escribe cada proveedor sus productos en la factura.
    purchase: [
      ['purchases', 'SELECT'],
      ['purchases', 'INSERT'],
      ['purchase_items', 'SELECT'],
      ['purchase_items', 'INSERT'],
      ['products', 'UPDATE'],
      ['inventory_movements', 'INSERT'],
      ['product_invoice_aliases', 'SELECT'],
      ['product_invoice_aliases', 'INSERT'],
      ['product_invoice_aliases', 'UPDATE'],
    ],
    // Ligar la factura que llegó después a una compra registrada sin ella (un
    // trigger sólo deja llenar invoice_id: la compra no se edita).
    // Incluye ver la compra (purchase_items) y ver facturas (con sus adjuntos):
    // lo que usa la pantalla para elegir la factura.
    purchaseInvoice: [
      ['purchases', 'SELECT'],
      ['purchases', 'UPDATE'],
      ['purchase_items', 'SELECT'],
      ['registered_invoices', 'SELECT'],
      ['registered_invoice_attachments', 'SELECT'],
    ],
    // Ver las devoluciones al proveedor registradas y qué respondió el proveedor.
    returns: [['supplier_returns', 'SELECT'], ['supplier_return_items', 'SELECT'], ['supplier_return_followups', 'SELECT']],
    // Registrar una devolución: resta stock y deja su salida ligada a la línea.
    // También anotar qué respondió el proveedor (repuso, nota de crédito...).
    return: [
      ['supplier_returns', 'SELECT'],
      ['supplier_returns', 'INSERT'],
      ['supplier_return_items', 'SELECT'],
      ['supplier_return_items', 'INSERT'],
      ['supplier_return_followups', 'SELECT'],
      ['supplier_return_followups', 'INSERT'],
      ['products', 'UPDATE'],
      ['inventory_movements', 'INSERT'],
    ],
    // Ver los conteos de inventario registrados.
    counts: [['stock_counts', 'SELECT'], ['stock_count_items', 'SELECT']],
    // Registrar un conteo: fija el stock contado y deja el ajuste ligado a la línea
    // (SELECT ... FOR UPDATE sobre products también exige UPDATE). El avance se
    // guarda en un borrador de la persona, que se borra al registrar.
    count: [
      ['stock_counts', 'SELECT'],
      ['stock_counts', 'INSERT'],
      ['stock_count_items', 'SELECT'],
      ['stock_count_items', 'INSERT'],
      ['stock_count_drafts', 'SELECT'],
      ['stock_count_drafts', 'INSERT'],
      ['stock_count_drafts', 'UPDATE'],
      ['stock_count_drafts', 'DELETE'],
      ['products', 'UPDATE'],
      ['inventory_movements', 'INSERT'],
    ],
  },
  // Venta de productos: aparte de los servicios (no usa payments ni commissions).
  // Por defecto vende el personal de cabina; anular es de administración.
  productSales: {
    view: [
      ['product_sales', 'SELECT'],
      ['product_sale_items', 'SELECT'],
      ['product_sale_payments', 'SELECT'],
      ['product_sale_commissions', 'SELECT'],
    ],
    // Vender: la venta, sus líneas, pagos y comisión; baja el stock
    // (SELECT ... FOR UPDATE y UPDATE en products) y deja la salida «Venta».
    sell: [
      ['product_sales', 'INSERT'],
      ['product_sale_items', 'INSERT'],
      ['product_sale_payments', 'INSERT'],
      ['product_sale_commissions', 'INSERT'],
      ['products', 'SELECT'],
      ['products', 'UPDATE'],
      ['inventory_movements', 'SELECT'],
      ['inventory_movements', 'INSERT'],
    ],
    // Anular: devuelve el stock y cancela la comisión pendiente.
    void: [
      ['product_sales', 'UPDATE'],
      ['product_sale_commissions', 'UPDATE'],
      ['products', 'SELECT'],
      ['products', 'UPDATE'],
      ['inventory_movements', 'SELECT'],
      ['inventory_movements', 'INSERT'],
    ],
  },
} as const satisfies Record<string, Record<string, readonly TablePrivilege[]>>;

export type ModuleKey = keyof typeof MODULES;
export type ModuleAction<M extends ModuleKey = ModuleKey> = keyof (typeof MODULES)[M] & string;

/** Qué puede hacer la persona en cada módulo: { invoices: { view, create, ... }, ... } */
export type ModuleAccess = { [M in ModuleKey]: Record<ModuleAction<M>, boolean> };
