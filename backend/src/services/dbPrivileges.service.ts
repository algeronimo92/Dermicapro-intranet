import prisma from '../config/database';
import { DB_MANAGED_ROLES, dbRoleFor } from '../config/dbRoleContext';
import { allowedPrivileges, DB_TABLE_NAMES, DB_TABLES, OBJECT_PRIVILEGES, ObjectPrivilege, tableLabel } from '../constants/dbPrivileges';
import { MODULES, ModuleAccess, ModuleAction, ModuleKey, TablePrivilege } from '../constants/modules';
import { AppError } from '../middlewares/errorHandler';
import { accessFromGrants } from './moduleAccess.service';

export type RoleGrants = Record<string, ObjectPrivilege[]>;

export interface SystemPrivileges {
  superuser: boolean;
  createDb: boolean;
  createRole: boolean;
  login: boolean;
  createInSchema: boolean;
}

export interface RoleMember {
  dbRole: string;
  name: string;
}

export interface RolePrivileges {
  appRole: string;
  dbRole: string;
  displayName: string;
  /** Roles emp_<id> de los empleados que heredan estos privilegios. */
  members: RoleMember[];
  grants: RoleGrants;
  /**
   * Privilegios que el rol tiene fuera del tope de su tabla (`allowed` en
   * constants/dbPrivileges.ts). Los dio una migración; la pantalla los muestra
   * pero no los da ni los quita.
   */
  fixedGrants: RoleGrants;
  /** Qué acciones de Facturas e Inventario le dan esos privilegios hoy. */
  access: ModuleAccess;
  system: SystemPrivileges;
}

const MODIFYING: ObjectPrivilege[] = ['INSERT', 'UPDATE', 'DELETE'];

/**
 * Valida el estado deseado de un rol y lo normaliza.
 *
 * Prisma usa RETURNING en INSERT/UPDATE/DELETE y filtra con WHERE, y ambas cosas
 * exigen SELECT: sin él, cualquier escritura falla. Por eso se rechaza en vez
 * de dejar al admin con una casilla marcada que no sirve.
 */
export function normalizeGrants(input: unknown): RoleGrants {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('Formato de privilegios inválido', 400);
  }
  const result: RoleGrants = {};
  for (const [table, privileges] of Object.entries(input as Record<string, unknown>)) {
    if (!DB_TABLE_NAMES.has(table)) throw new AppError(`Tabla no administrable: ${table}`, 400);
    if (!Array.isArray(privileges)) throw new AppError(`Privilegios inválidos para ${table}`, 400);
    const set = new Set<ObjectPrivilege>();
    for (const p of privileges) {
      if (!(OBJECT_PRIVILEGES as readonly unknown[]).includes(p)) {
        throw new AppError(`Privilegio no válido: ${String(p)}`, 400);
      }
      if (!allowedPrivileges(table).includes(p as ObjectPrivilege)) {
        throw new AppError(`"${tableLabel(table)}" no admite ${String(p)} desde esta pantalla`, 400);
      }
      set.add(p as ObjectPrivilege);
    }
    if (MODIFYING.some(p => set.has(p)) && !set.has('SELECT')) {
      throw new AppError(`"${table}": INSERT, UPDATE y DELETE necesitan también SELECT`, 400);
    }
    result[table] = OBJECT_PRIVILEGES.filter(p => set.has(p));
  }
  return result;
}

/** Diferencia entre el estado actual y el deseado, como sentencias SQL. */
export function diffToStatements(dbRole: string, current: RoleGrants, desired: RoleGrants): string[] {
  const statements: string[] = [];
  for (const { name } of DB_TABLES) {
    if (!(name in desired)) continue;
    const have = new Set(current[name] ?? []);
    const want = new Set(desired[name]);
    // Lo que queda fuera del tope de la tabla no se toca: ni se da ni se quita.
    const manageable = allowedPrivileges(name);
    const grant = manageable.filter(p => want.has(p) && !have.has(p));
    const revoke = manageable.filter(p => have.has(p) && !want.has(p));
    if (grant.length) statements.push(`GRANT ${grant.join(', ')} ON public."${name}" TO ${dbRole}`);
    if (revoke.length) statements.push(`REVOKE ${revoke.join(', ')} ON public."${name}" FROM ${dbRole}`);
  }
  return statements;
}

interface GrantRow { grantee: string; table_name: string; privilege_type: string }

export interface RoleGrantState {
  /** Lo que se administra desde la pantalla. */
  grants: RoleGrants;
  /** Lo que el rol tiene fuera del tope de la tabla (fijo por migración). */
  fixed: RoleGrants;
}

/** Separa lo que tiene cada rol en administrable y fijo, en el orden de la matriz. */
export function groupGrants(rows: GrantRow[]): Map<string, RoleGrantState> {
  const byRole = new Map<string, RoleGrantState>();
  for (const row of rows) {
    if (!DB_TABLE_NAMES.has(row.table_name)) continue;
    if (!(OBJECT_PRIVILEGES as readonly string[]).includes(row.privilege_type)) continue;
    const privilege = row.privilege_type as ObjectPrivilege;
    const state = byRole.get(row.grantee) ?? { grants: {}, fixed: {} };
    const target = allowedPrivileges(row.table_name).includes(privilege) ? state.grants : state.fixed;
    (target[row.table_name] ??= []).push(privilege);
    byRole.set(row.grantee, state);
  }
  for (const state of byRole.values()) {
    for (const group of [state.grants, state.fixed]) {
      for (const table of Object.keys(group)) {
        group[table] = OBJECT_PRIVILEGES.filter(p => group[table].includes(p));
      }
    }
  }
  return byRole;
}

async function readGrants(): Promise<Map<string, RoleGrantState>> {
  const rows = await prisma.$queryRaw<GrantRow[]>`
    SELECT grantee, table_name, privilege_type
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND grantee LIKE 'app\\_%'
  `;
  return groupGrants(rows);
}

export async function getRolePrivileges(): Promise<RolePrivileges[]> {
  const dbRoles = DB_MANAGED_ROLES.map(r => dbRoleFor(r)!) ;
  const [grants, attrs, appRoles, memberRows] = await Promise.all([
    readGrants(),
    prisma.$queryRaw<Array<{
      rolname: string; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean;
      rolcanlogin: boolean; create_in_schema: boolean;
    }>>`
      SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin,
             has_schema_privilege(rolname, 'public', 'CREATE') AS create_in_schema
      FROM pg_roles WHERE rolname = ANY(${dbRoles})
    `,
    prisma.role.findMany({ where: { name: { in: [...DB_MANAGED_ROLES] } }, select: { name: true, displayName: true } }),
    prisma.$queryRaw<Array<{ group_role: string; member: string; name: string | null }>>`
      SELECT g.rolname AS group_role, m.rolname AS member,
             shobj_description(m.oid, 'pg_authid') AS name
      FROM pg_auth_members am
      JOIN pg_roles g ON g.oid = am.roleid
      JOIN pg_roles m ON m.oid = am.member
      WHERE g.rolname = ANY(${dbRoles}) AND m.rolname LIKE 'emp\_%'
      ORDER BY name
    `,
  ]);

  return DB_MANAGED_ROLES.flatMap((appRole) => {
    const dbRole = dbRoleFor(appRole)!;
    const attr = attrs.find(a => a.rolname === dbRole);
    if (!attr) return []; // migración no aplicada todavía
    return [{
      appRole,
      dbRole,
      displayName: appRoles.find(r => r.name === appRole)?.displayName ?? appRole,
      grants: grants.get(dbRole)?.grants ?? {},
      fixedGrants: grants.get(dbRole)?.fixed ?? {},
      access: accessFromGrants(hasGrant(grants.get(dbRole)?.grants ?? {})),
      members: memberRows
        .filter(m => m.group_role === dbRole)
        .map(m => ({ dbRole: m.member, name: m.name ?? m.member })),
      system: {
        superuser: attr.rolsuper,
        createDb: attr.rolcreatedb,
        createRole: attr.rolcreaterole,
        login: attr.rolcanlogin,
        createInSchema: attr.create_in_schema,
      },
    }];
  });
}

/**
 * Aplica el estado deseado de un rol con GRANT/REVOKE en una transacción: o
 * cambia todo o nada. Corre como el dueño de la base (la petición es de admin).
 */
export async function setRolePrivileges(appRole: string, desiredInput: unknown) {
  const dbRole = dbRoleFor(appRole);
  if (!dbRole) throw new AppError('Ese rol no tiene privilegios de base de datos administrables', 400);
  const desired = normalizeGrants(desiredInput);

  const current = (await readGrants()).get(dbRole)?.grants ?? {};
  const statements = diffToStatements(dbRole, current, desired);
  if (statements.length) {
    // Los nombres salen de la lista blanca y de dbRoleFor(): no hay texto del
    // cliente en el SQL. GRANT/REVOKE no admiten parámetros.
    await prisma.$transaction(statements.map(sql => prisma.$executeRawUnsafe(sql)));
  }
  return statements;
}

// ---------------------------------------------------------------------------
// Privilegios por acción (Facturas e Inventario)
//
// La matriz por tabla obliga al admin a saber qué tablas toca cada botón: dar
// «Registrar conteo» son diez privilegios en cinco tablas, y si falta uno el
// botón simplemente no aparece. Aquí se traduce constants/modules.ts a las
// acciones que ve la persona, con lo que le falta a cada una.
// ---------------------------------------------------------------------------

/**
 * Nombre de cada acción para el admin. El tipo obliga a nombrar toda acción
 * nueva de constants/modules.ts: si no, no compila.
 */
export const MODULE_LABELS: { [M in ModuleKey]: string } = {
  invoices: 'Facturas',
  inventory: 'Inventario',
  productSales: 'Ventas de productos',
};

export const ACTION_LABELS: { [M in ModuleKey]: Record<ModuleAction<M>, string> } = {
  invoices: {
    view: 'Ver facturas',
    create: 'Registrar factura',
    edit: 'Editar factura',
    delete: 'Eliminar factura',
  },
  inventory: {
    view: 'Ver inventario',
    create: 'Crear producto',
    edit: 'Editar producto y alertas',
    changes: 'Ver historial de cambios',
    purchases: 'Ver compras',
    purchase: 'Registrar compra',
    purchaseInvoice: 'Ligar factura después',
    returns: 'Ver devoluciones',
    return: 'Registrar devolución',
    counts: 'Ver conteos',
    count: 'Registrar conteo',
  },
  productSales: {
    view: 'Ver ventas y comisiones propias',
    sell: 'Vender productos',
    void: 'Anular venta',
  },
};

export interface ActionDefinition {
  key: string;
  label: string;
  /**
   * Todo lo que la acción necesita en PostgreSQL: lo suyo, lo de «ver» el
   * módulo (sin ver no se llega al botón) y el SELECT de cada tabla en la que
   * escribe (Prisma usa RETURNING y WHERE).
   */
  required: TablePrivilege[];
}

export interface ModuleDefinition {
  key: ModuleKey;
  label: string;
  actions: ActionDefinition[];
}

const pairKey = ([table, privilege]: TablePrivilege) => `${table}:${privilege}`;

function withSelects(pairs: readonly TablePrivilege[]): TablePrivilege[] {
  const seen = new Map<string, TablePrivilege>();
  for (const pair of pairs) {
    if (pair[1] !== 'SELECT') {
      const select: TablePrivilege = [pair[0], 'SELECT'];
      if (!seen.has(pairKey(select))) seen.set(pairKey(select), select);
    }
    if (!seen.has(pairKey(pair))) seen.set(pairKey(pair), pair);
  }
  // Orden estable: como la matriz (tabla del catálogo, luego privilegio).
  const tableOrder = (t: string) => DB_TABLES.findIndex(d => d.name === t);
  return [...seen.values()].sort((a, b) =>
    tableOrder(a[0]) - tableOrder(b[0]) || OBJECT_PRIVILEGES.indexOf(a[1]) - OBJECT_PRIVILEGES.indexOf(b[1]));
}

/**
 * Valida módulo y acción contra el catálogo (lista blanca). Object.hasOwn evita
 * que '__proto__' o 'toString' pasen por acciones.
 */
export function parseModuleAction(module: unknown, action: unknown): { module: ModuleKey; action: string } {
  if (typeof module !== 'string' || !Object.hasOwn(MODULES, module)) throw new AppError('Módulo desconocido', 400);
  const actions = MODULES[module as ModuleKey];
  if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw new AppError('Acción desconocida', 400);
  return { module: module as ModuleKey, action };
}

/** Pares que exige una acción, incluidos los de «ver» y los SELECT implícitos. */
export function requiredPairs(module: ModuleKey, action: string): TablePrivilege[] {
  parseModuleAction(module, action);
  const actions = MODULES[module] as Record<string, readonly TablePrivilege[]>;
  return withSelects([...actions.view, ...actions[action]]);
}

/** Catálogo de acciones que se envía a la pantalla de privilegios. */
export function moduleCatalog(): ModuleDefinition[] {
  return (Object.keys(MODULES) as ModuleKey[]).map(module => ({
    key: module,
    label: MODULE_LABELS[module],
    actions: Object.keys(MODULES[module]).map(action => ({
      key: action,
      label: (ACTION_LABELS[module] as Record<string, string>)[action] ?? action,
      required: requiredPairs(module, action),
    })),
  }));
}

export const hasGrant = (grants: RoleGrants) => (table: string, privilege: string) =>
  (grants[table] as string[] | undefined)?.includes(privilege) ?? false;

/** Lo que le falta al rol para la acción (vacío = la tiene). */
export function missingPairs(grants: RoleGrants, module: ModuleKey, action: string): TablePrivilege[] {
  const has = hasGrant(grants);
  return requiredPairs(module, action).filter(([t, p]) => !has(t, p));
}

function addPairs(grants: RoleGrants, pairs: readonly TablePrivilege[]): RoleGrants {
  const next: RoleGrants = { ...grants };
  for (const [table, privilege] of withSelects(pairs)) {
    const set = new Set(next[table] ?? []);
    set.add(privilege);
    next[table] = OBJECT_PRIVILEGES.filter(p => set.has(p));
  }
  return next;
}

function removePairs(grants: RoleGrants, pairs: readonly TablePrivilege[]): RoleGrants {
  const next: RoleGrants = { ...grants };
  for (const [table, privilege] of pairs) {
    const set = new Set(next[table] ?? []);
    // Sin leer no se puede escribir: quitar SELECT quita también lo demás.
    if (privilege === 'SELECT') set.clear(); else set.delete(privilege);
    next[table] = OBJECT_PRIVILEGES.filter(p => set.has(p));
  }
  return next;
}

const enabledActions = (access: ModuleAccess) =>
  (Object.keys(access) as ModuleKey[]).flatMap(m =>
    Object.entries(access[m] as Record<string, boolean>).filter(([, on]) => on).map(([a]) => `${m}.${a}`));

/**
 * Estado deseado del rol tras dar o quitar una acción.
 *
 * Dar: agrega los pares que faltan (con su SELECT).
 * Quitar: retira sólo lo que ninguna otra acción activa necesita, en ambos
 * módulos (ligar factura usa la tabla de facturas, por ejemplo), para no
 * llevarse por delante otras acciones. Si todo lo de la acción lo comparten
 * otras, no hay forma de quitarla sola: se retira lo propio de la acción (no
 * lo de «ver») y `actionChange` informa qué otras acciones caen con ella.
 */
export function grantsWithAction(grants: RoleGrants, module: ModuleKey, action: string, enabled: boolean): RoleGrants {
  const required = requiredPairs(module, action);
  if (enabled) return addPairs(grants, required);

  const viewPairs = new Set(requiredPairs(module, 'view').map(pairKey));
  const own = action === 'view' ? required : required.filter(p => !viewPairs.has(pairKey(p)));
  const self = `${module}.${action}`;
  const others = enabledActions(accessFromGrants(hasGrant(grants))).filter(a => a !== self);
  const neededByOthers = new Set(others.flatMap(a => {
    const [m, act] = a.split('.') as [ModuleKey, string];
    return requiredPairs(m, act).map(pairKey);
  }));
  const exclusive = own.filter(p => !neededByOthers.has(pairKey(p)));
  // Un SELECT exclusivo arrastra las escrituras de su tabla; si otra acción
  // necesitara esas escrituras, el SELECT no sería exclusivo (todas lo piden).
  return removePairs(grants, exclusive.length ? exclusive : own);
}

export interface ActionChange {
  /** Acciones que pasan a estar disponibles (sin contar la pedida). */
  alsoEnabled: string[];
  /** Acciones que dejan de estar disponibles (sin contar la pedida). */
  alsoDisabled: string[];
}

/** Qué otras acciones cambian de estado entre dos estados de privilegios. */
export function actionChange(before: RoleGrants, after: RoleGrants, except?: string): ActionChange {
  const was = new Set(enabledActions(accessFromGrants(hasGrant(before))));
  const now = new Set(enabledActions(accessFromGrants(hasGrant(after))));
  return {
    alsoEnabled: [...now].filter(a => !was.has(a) && a !== except),
    alsoDisabled: [...was].filter(a => !now.has(a) && a !== except),
  };
}

export interface ActionPreview extends ActionChange {
  /** Estado de la matriz con la acción dada o quitada (para el borrador de la pantalla). */
  grants: RoleGrants;
}

/**
 * Calcula, sin tocar la base, cómo queda el borrador de la pantalla al dar o
 * quitar una acción. Se aplica después con el mismo PUT de la matriz, así que
 * el admin sigue viendo las sentencias antes de ejecutarlas y hay un solo
 * camino que escribe privilegios.
 */
export function previewAction(input: { grants: unknown; module: unknown; action: unknown; enabled: unknown }): ActionPreview {
  const before = normalizeGrants(input.grants ?? {});
  const { module, action } = parseModuleAction(input.module, input.action);
  if (typeof input.enabled !== 'boolean') throw new AppError('Indica si la acción se da o se quita', 400);
  const after = grantsWithAction(before, module, action, input.enabled);
  // Devuelve todas las tablas que venían más las que se tocaron, para que el
  // borrador reemplace su estado sin perder nada.
  return { grants: normalizeGrants(after), ...actionChange(before, after, `${module}.${action}`) };
}
