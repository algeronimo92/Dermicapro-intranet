import {
  ACTION_LABELS,
  actionChange,
  grantsWithAction,
  missingPairs,
  moduleCatalog,
  normalizeGrants,
  parseModuleAction,
  previewAction,
  requiredPairs,
  RoleGrants,
} from '../dbPrivileges.service';
import { accessFromGrants } from '../moduleAccess.service';
import { DB_TABLE_NAMES } from '../../constants/dbPrivileges';
import { MODULES, ModuleKey } from '../../constants/modules';

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const has = (grants: RoleGrants) => (t: string, p: string) => (grants[t] as string[] | undefined)?.includes(p) ?? false;
const access = (grants: RoleGrants) => accessFromGrants(has(grants));

/** Privilegios con los que la migración deja al rol de inventario. */
const INVENTORY_DEFAULT: RoleGrants = normalizeGrants({
  products: ['SELECT', 'INSERT', 'UPDATE'],
  inventory_movements: ['SELECT', 'INSERT', 'UPDATE'],
  product_changes: ['SELECT', 'INSERT'],
  product_invoice_aliases: ['SELECT', 'INSERT', 'UPDATE'],
  purchases: ['SELECT', 'INSERT', 'UPDATE'],
  purchase_items: ['SELECT', 'INSERT'],
  registered_invoices: ['SELECT', 'INSERT'],
  registered_invoice_attachments: ['SELECT', 'INSERT'],
  supplier_returns: ['SELECT', 'INSERT'],
  supplier_return_items: ['SELECT', 'INSERT'],
  supplier_return_followups: ['SELECT', 'INSERT'],
  stock_counts: ['SELECT', 'INSERT'],
  stock_count_items: ['SELECT', 'INSERT'],
  stock_count_drafts: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
});

/** Una asistente que hoy sólo consulta stock. */
const VIEW_ONLY: RoleGrants = { products: ['SELECT'], inventory_movements: ['SELECT'] };

describe('catálogo de acciones', () => {
  it('nombra cada acción de constants/modules.ts', () => {
    for (const module of Object.keys(MODULES) as ModuleKey[]) {
      for (const action of Object.keys(MODULES[module])) {
        expect((ACTION_LABELS[module] as Record<string, string>)[action]).toEqual(expect.any(String));
      }
    }
  });

  it('sólo pide tablas de la lista blanca (si no, el PUT las rechazaría)', () => {
    for (const module of moduleCatalog()) {
      for (const action of module.actions) {
        for (const [table] of action.required) expect(DB_TABLE_NAMES.has(table)).toBe(true);
      }
    }
  });

  it('cada acción incluye lo de «ver» y el SELECT de toda tabla en la que escribe', () => {
    for (const module of moduleCatalog()) {
      for (const action of module.actions) {
        const keys = new Set(action.required.map(([t, p]) => `${t}:${p}`));
        for (const [t, p] of MODULES[module.key].view) expect(keys.has(`${t}:${p}`)).toBe(true);
        for (const [t] of action.required) expect(keys.has(`${t}:SELECT`)).toBe(true);
      }
    }
  });

  it('dar lo que pide una acción la habilita según accessFromGrants', () => {
    for (const module of moduleCatalog()) {
      for (const action of module.actions) {
        const grants = grantsWithAction({}, module.key, action.key, true);
        expect((access(grants)[module.key] as Record<string, boolean>)[action.key]).toBe(true);
      }
    }
  });

  it('«Ver compras» pide compras y sus líneas además de ver el inventario', () => {
    expect(requiredPairs('inventory', 'purchases')).toEqual([
      ['products', 'SELECT'],
      ['inventory_movements', 'SELECT'],
      ['purchases', 'SELECT'],
      ['purchase_items', 'SELECT'],
    ]);
  });
});

describe('parseModuleAction', () => {
  it.each([
    ['inventario', 'count', 'Módulo desconocido'],
    ['__proto__', 'view', 'Módulo desconocido'],
    ['inventory', 'toString', 'Acción desconocida'],
    ['inventory', '__proto__', 'Acción desconocida'],
    ['inventory', 7, 'Acción desconocida'],
  ])('rechaza %s.%s', (module, action, message) => {
    expect(() => parseModuleAction(module, action)).toThrow(message);
  });

  it('acepta una acción del catálogo', () => {
    expect(parseModuleAction('inventory', 'count')).toEqual({ module: 'inventory', action: 'count' });
  });
});

describe('missingPairs', () => {
  it('dice qué le falta a la asistente para registrar conteos', () => {
    expect(missingPairs(VIEW_ONLY, 'inventory', 'count')).toEqual([
      ['products', 'UPDATE'],
      ['inventory_movements', 'INSERT'],
      ['stock_counts', 'SELECT'],
      ['stock_counts', 'INSERT'],
      ['stock_count_items', 'SELECT'],
      ['stock_count_items', 'INSERT'],
      ['stock_count_drafts', 'SELECT'],
      ['stock_count_drafts', 'INSERT'],
      ['stock_count_drafts', 'UPDATE'],
      ['stock_count_drafts', 'DELETE'],
    ]);
  });

  it('nada si el rol ya tiene la acción', () => {
    expect(missingPairs(INVENTORY_DEFAULT, 'inventory', 'count')).toEqual([]);
  });
});

describe('dar una acción', () => {
  it('a la asistente le da «Registrar conteo» y «Ver conteos», sin tocar lo demás', () => {
    const after = grantsWithAction(VIEW_ONLY, 'inventory', 'count', true);
    expect(after.stock_count_drafts).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    expect(after.products).toEqual(['SELECT', 'UPDATE']);
    const change = actionChange(VIEW_ONLY, after, 'inventory.count');
    // Ver conteos viene incluido (registrar exige leer los conteos); editar
    // productos no, porque además pide el historial de cambios.
    expect(change).toEqual({ alsoEnabled: ['inventory.counts'], alsoDisabled: [] });
  });

  it('no quita nada que el rol ya tuviera', () => {
    const before: RoleGrants = { ...VIEW_ONLY, patients: ['SELECT', 'UPDATE'] };
    const after = grantsWithAction(before, 'inventory', 'purchase', true);
    expect(after.patients).toEqual(['SELECT', 'UPDATE']);
    expect(after.products).toEqual(['SELECT', 'UPDATE']);
  });
});

describe('quitar una acción', () => {
  it('quitar «Registrar conteo» deja intactas compras, devoluciones y editar producto', () => {
    const after = grantsWithAction(INVENTORY_DEFAULT, 'inventory', 'count', false);
    const now = access(after).inventory;
    expect(now.count).toBe(false);
    expect(now.counts).toBe(true);
    expect(now.edit).toBe(true);
    expect(now.purchase).toBe(true);
    expect(now.return).toBe(true);
    expect(after.stock_count_drafts).toEqual([]);
    expect(after.products).toEqual(['SELECT', 'INSERT', 'UPDATE']);
    expect(actionChange(INVENTORY_DEFAULT, after, 'inventory.count')).toEqual({ alsoEnabled: [], alsoDisabled: [] });
  });

  it('quitar «Ligar factura después» no le quita ver facturas (lo usa otro módulo)', () => {
    const after = grantsWithAction(INVENTORY_DEFAULT, 'inventory', 'purchaseInvoice', false);
    expect(access(after).inventory.purchaseInvoice).toBe(false);
    expect(access(after).invoices.view).toBe(true);
    expect(access(after).inventory.purchase).toBe(true);
    expect(after.purchases).toEqual(['SELECT', 'INSERT']);
  });

  it('si todo lo de la acción lo comparten otras, avisa cuáles caen con ella', () => {
    // «Ver compras» sólo pide SELECT, que también necesita «Registrar compra».
    const after = grantsWithAction(INVENTORY_DEFAULT, 'inventory', 'purchases', false);
    expect(access(after).inventory.purchases).toBe(false);
    // Sin leer compras no se puede escribir en ellas: el UPDATE/INSERT se va también.
    expect(after.purchases).toEqual([]);
    expect(actionChange(INVENTORY_DEFAULT, after, 'inventory.purchases').alsoDisabled)
      .toEqual(['inventory.purchase', 'inventory.purchaseInvoice']);
  });

  it('quitar «Ver inventario» apaga todo el inventario, y lo dice', () => {
    const after = grantsWithAction(INVENTORY_DEFAULT, 'inventory', 'view', false);
    expect(Object.values(access(after).inventory).some(Boolean)).toBe(false);
    expect(access(after).invoices.view).toBe(true);
    const { alsoDisabled } = actionChange(INVENTORY_DEFAULT, after, 'inventory.view');
    expect(alsoDisabled).toContain('inventory.count');
    expect(alsoDisabled).not.toContain('invoices.view');
  });

  it('el resultado siempre pasa la validación del PUT (escrituras con SELECT)', () => {
    for (const module of moduleCatalog()) {
      for (const action of module.actions) {
        const after = grantsWithAction(INVENTORY_DEFAULT, module.key, action.key, false);
        expect(() => normalizeGrants(after)).not.toThrow();
        expect((access(after)[module.key] as Record<string, boolean>)[action.key]).toBe(false);
      }
    }
  });
});

describe('previewAction', () => {
  it('valida el borrador que manda la pantalla', () => {
    expect(() => previewAction({ grants: { 'users; DROP': ['SELECT'] }, module: 'inventory', action: 'count', enabled: true }))
      .toThrow('Tabla no administrable');
    expect(() => previewAction({ grants: {}, module: 'inventory', action: 'count', enabled: 'sí' }))
      .toThrow('Indica si la acción se da o se quita');
  });

  it('devuelve el borrador nuevo y lo que arrastra', () => {
    const result = previewAction({ grants: VIEW_ONLY, module: 'inventory', action: 'count', enabled: true });
    expect(result.grants.stock_count_drafts).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    expect(result.alsoEnabled).toEqual(['inventory.counts']);
  });
});
