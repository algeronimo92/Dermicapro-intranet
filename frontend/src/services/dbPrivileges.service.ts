import api from './api';

export type ObjectPrivilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
export type RoleGrants = Record<string, ObjectPrivilege[]>;

export interface DbTable {
  name: string;
  label: string;
  module: string;
  /** Tope de lo que se puede dar desde la pantalla; si falta, todo. */
  allowed?: ObjectPrivilege[];
}

/** ¿Se puede dar o quitar este privilegio de la tabla desde la pantalla? */
export const isManageable = (table: DbTable, privilege: ObjectPrivilege): boolean =>
  table.allowed === undefined || table.allowed.includes(privilege);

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
  members: RoleMember[];
  grants: RoleGrants;
  /** Lo que el rol tiene fuera del tope de la tabla: lo fija el sistema. */
  fixedGrants?: RoleGrants;
  /** Acciones de cada módulo que tiene hoy el rol (según lo guardado en la base). */
  access: Record<string, Record<string, boolean>>;
  system: SystemPrivileges;
}

export type TablePrivilege = [table: string, privilege: ObjectPrivilege];

export interface ModuleActionDefinition {
  key: string;
  label: string;
  /** Todo lo que pide la acción, incluido ver el módulo y el SELECT de cada escritura. */
  required: TablePrivilege[];
}

export interface ModuleDefinition {
  key: string;
  label: string;
  actions: ModuleActionDefinition[];
}

export interface PrivilegeMatrix {
  tables: DbTable[];
  privileges: ObjectPrivilege[];
  modules: ModuleDefinition[];
  roles: RolePrivileges[];
}

export interface ActionPreview {
  grants: RoleGrants;
  /** 'modulo.accion' que además se activan / desactivan. */
  alsoEnabled: string[];
  alsoDisabled: string[];
}

/** Lo que le falta al borrador para la acción (vacío = la tiene). */
export function missingPairs(grants: RoleGrants, action: ModuleActionDefinition): TablePrivilege[] {
  return action.required.filter(([table, privilege]) => grants[table]?.includes(privilege) !== true);
}

/** «Crear en Conteos en curso (borradores)», para que el admin no lea SQL. */
export function describePair([table, privilege]: TablePrivilege, tables: DbTable[]): string {
  const label = tables.find(t => t.name === table)?.label ?? table;
  return `${PRIVILEGE_LABELS[privilege].label} en ${label}`;
}

/** Nombre de una acción 'modulo.accion' («Inventario: Ver conteos»). */
export function actionName(key: string, modules: ModuleDefinition[]): string {
  const [moduleKey, actionKey] = key.split('.');
  const module = modules.find(m => m.key === moduleKey);
  const action = module?.actions.find(a => a.key === actionKey);
  if (!module || !action) return key;
  return `${module.label}: ${action.label}`;
}

/** Privilegios que se agregan y se quitan entre dos estados del borrador. */
export function grantDiff(before: RoleGrants, after: RoleGrants, privileges: ObjectPrivilege[]) {
  const added: TablePrivilege[] = [];
  const removed: TablePrivilege[] = [];
  const tables = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const table of tables) {
    for (const p of privileges) {
      const had = before[table]?.includes(p) ?? false;
      const has = after[table]?.includes(p) ?? false;
      if (has && !had) added.push([table, p]);
      if (had && !has) removed.push([table, p]);
    }
  }
  return { added, removed };
}

export const PRIVILEGE_LABELS: Record<ObjectPrivilege, { label: string; hint: string }> = {
  SELECT: { label: 'Leer', hint: 'SELECT: consultar registros' },
  INSERT: { label: 'Crear', hint: 'INSERT: agregar registros' },
  UPDATE: { label: 'Modificar', hint: 'UPDATE: cambiar registros' },
  DELETE: { label: 'Eliminar', hint: 'DELETE: borrar registros' },
};

export const SYSTEM_PRIVILEGE_LABELS: Record<keyof SystemPrivileges, string> = {
  superuser: 'Superusuario',
  createDb: 'Crear bases de datos (CREATEDB)',
  createRole: 'Crear roles (CREATEROLE)',
  login: 'Conectarse directamente (LOGIN)',
  createInSchema: 'Crear tablas y objetos (CREATE)',
};

export const dbPrivilegesService = {
  async getMatrix(): Promise<PrivilegeMatrix> {
    const response = await api.get<{ data: PrivilegeMatrix }>('/db-privileges');
    return response.data.data;
  },

  /** Cómo queda el borrador al dar o quitar una acción. No guarda nada. */
  async previewAction(grants: RoleGrants, module: string, action: string, enabled: boolean): Promise<ActionPreview> {
    const response = await api.post<{ data: ActionPreview }>('/db-privileges/action-preview', { grants, module, action, enabled });
    return response.data.data;
  },

  async saveRole(appRole: string, grants: RoleGrants): Promise<{ role: RolePrivileges; message: string }> {
    const response = await api.put<{ data: RolePrivileges; message: string }>(`/db-privileges/${appRole}`, { grants });
    return { role: response.data.data, message: response.data.message };
  },
};
