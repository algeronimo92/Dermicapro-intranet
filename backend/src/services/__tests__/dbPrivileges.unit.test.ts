import { diffToStatements, groupGrants, normalizeGrants } from '../dbPrivileges.service';
import { allowedPrivileges, DB_TABLES } from '../../constants/dbPrivileges';
import { dbRoleFor, employeeDbRoleFor, markPrivilegeDenied, DbRoleStore } from '../../config/dbRoleContext';

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

describe('normalizeGrants', () => {
  it('ordena y deduplica privilegios válidos', () => {
    expect(normalizeGrants({ patients: ['UPDATE', 'SELECT', 'SELECT'] })).toEqual({ patients: ['SELECT', 'UPDATE'] });
  });

  it('acepta quitar todos los privilegios de una tabla', () => {
    expect(normalizeGrants({ patients: [] })).toEqual({ patients: [] });
  });

  it.each([
    [{ 'users; DROP TABLE users': ['SELECT'] }, 'Tabla no administrable'],
    [{ _prisma_migrations: ['SELECT'] }, 'Tabla no administrable'],
    [{ patients: ['TRUNCATE'] }, 'Privilegio no válido'],
    [{ patients: 'SELECT' }, 'Privilegios inválidos'],
    [{ patients: ['INSERT'] }, 'necesitan también SELECT'],
    [{ patients: ['DELETE'] }, 'necesitan también SELECT'],
    [['SELECT'], 'Formato de privilegios inválido'],
    [null, 'Formato de privilegios inválido'],
  ])('rechaza %j', (input, message) => {
    expect(() => normalizeGrants(input)).toThrow(message);
  });
});

describe('diffToStatements', () => {
  it('sólo emite lo que cambia', () => {
    const current = { patients: ['SELECT', 'INSERT'] as const, payments: ['SELECT'] as const };
    const desired = { patients: ['SELECT', 'UPDATE'] as const, payments: ['SELECT'] as const };
    expect(diffToStatements('app_sales', current as never, desired as never)).toEqual([
      'GRANT UPDATE ON public."patients" TO app_sales',
      'REVOKE INSERT ON public."patients" FROM app_sales',
    ]);
  });

  it('no toca tablas que no vienen en el estado deseado', () => {
    expect(diffToStatements('app_sales', { patients: ['SELECT'] }, {})).toEqual([]);
  });
});

describe('dbRoleFor', () => {
  it.each([
    ['sales', 'app_sales'],
    ['inventory', 'app_inventory'],
    ['admin', null],
    ['desconocido', null],
    [undefined, null],
  ])('%s -> %s', (role, expected) => {
    expect(dbRoleFor(role)).toBe(expected);
  });
});

describe('markPrivilegeDenied', () => {
  it('extrae la tabla del mensaje de PostgreSQL', () => {
    const store: DbRoleStore = { dbRole: 'app_sales' };
    markPrivilegeDenied(store, 'permission denied for table patients');
    expect(store.deniedTable).toBe('patients');
  });

  it('no falla sin contexto', () => {
    expect(() => markPrivilegeDenied(undefined, 'permission denied for table patients')).not.toThrow();
  });
});

describe('employeeDbRoleFor', () => {
  it('deriva un nombre de rol estable a partir del id', () => {
    expect(employeeDbRoleFor('B5F6C6A5-52C9-4F05-978E-1C8FB5DFB3BF')).toBe('emp_b5f6c6a552c94f05978e1c8fb5dfb3bf');
  });

  it.each(['', 'admin', "x'; DROP ROLE app_sales; --"])('rechaza ids que no son uuid: %s', (id) => {
    expect(() => employeeDbRoleFor(id)).toThrow();
  });
});

/**
 * Tablas con tope (`allowed`): son historial. Desde Empleados -> Privilegios no
 * se puede dar lo que queda fuera del tope, y lo que una migración fijó tampoco
 * se quita por ahí.
 */
describe('tope de privilegios por tabla', () => {
  it('el historial de ajustes sólo admite leer y crear; los retiros, sólo leer', () => {
    expect(allowedPrivileges('service_instance_adjustments')).toEqual(['SELECT', 'INSERT']);
    expect(allowedPrivileges('balance_withdrawals')).toEqual(['SELECT']);
    expect(allowedPrivileges('patients')).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
  });

  it('el historial de cambios de citas sólo admite leer y crear, y aparece en Citas', () => {
    expect(allowedPrivileges('appointment_changes')).toEqual(['SELECT', 'INSERT']);
    expect(DB_TABLES.find(t => t.name === 'appointment_changes')?.module).toBe('Citas');
    expect(() => normalizeGrants({ appointment_changes: ['SELECT', 'UPDATE'] })).toThrow('no admite UPDATE');
    expect(() => normalizeGrants({ appointment_changes: ['SELECT', 'DELETE'] })).toThrow('no admite DELETE');
  });

  it('las dos tablas aparecen en la pantalla, en Pagos', () => {
    const pagos = DB_TABLES.filter(t => t.module === 'Pagos').map(t => t.name);
    expect(pagos).toEqual(expect.arrayContaining(['service_instance_adjustments', 'balance_withdrawals']));
  });

  it.each([
    [{ service_instance_adjustments: ['SELECT', 'UPDATE'] }, 'no admite UPDATE'],
    [{ service_instance_adjustments: ['SELECT', 'DELETE'] }, 'no admite DELETE'],
    [{ balance_withdrawals: ['SELECT', 'INSERT'] }, 'no admite INSERT'],
    [{ balance_withdrawals: ['SELECT', 'DELETE'] }, 'no admite DELETE'],
  ])('normalizeGrants rechaza %j', (input, message) => {
    expect(() => normalizeGrants(input)).toThrow(message);
  });

  it('normalizeGrants acepta lo que está dentro del tope', () => {
    expect(normalizeGrants({ service_instance_adjustments: ['INSERT', 'SELECT'], balance_withdrawals: ['SELECT'] }))
      .toEqual({ service_instance_adjustments: ['SELECT', 'INSERT'], balance_withdrawals: ['SELECT'] });
  });

  it('lo que el rol tiene fuera del tope se separa como fijo', () => {
    const state = groupGrants([
      { grantee: 'app_medical_staff', table_name: 'balance_withdrawals', privilege_type: 'INSERT' },
      { grantee: 'app_medical_staff', table_name: 'balance_withdrawals', privilege_type: 'SELECT' },
      { grantee: 'app_medical_staff', table_name: 'patients', privilege_type: 'UPDATE' },
      { grantee: 'app_medical_staff', table_name: 'patients', privilege_type: 'SELECT' },
      { grantee: 'app_medical_staff', table_name: 'tabla_desconocida', privilege_type: 'SELECT' },
      { grantee: 'app_medical_staff', table_name: 'patients', privilege_type: 'TRUNCATE' },
    ]).get('app_medical_staff');

    expect(state).toEqual({
      grants: { balance_withdrawals: ['SELECT'], patients: ['SELECT', 'UPDATE'] },
      fixed: { balance_withdrawals: ['INSERT'] },
    });
  });

  it('guardar la matriz no quita el privilegio fijo (registrar retiros del personal médico)', () => {
    // Lo que lee la pantalla ya no trae el INSERT fijo; aunque llegara, no se emite nada sobre él.
    expect(diffToStatements('app_medical_staff',
      { balance_withdrawals: ['SELECT', 'INSERT'] } as never,
      { balance_withdrawals: ['SELECT'] })).toEqual([]);
    expect(diffToStatements('app_medical_staff',
      { balance_withdrawals: ['SELECT', 'INSERT'] } as never,
      { balance_withdrawals: [] })).toEqual(['REVOKE SELECT ON public."balance_withdrawals" FROM app_medical_staff']);
  });

  it('nunca emite un GRANT fuera del tope', () => {
    expect(diffToStatements('app_sales', {},
      { service_instance_adjustments: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } as never,
    )).toEqual(['GRANT SELECT, INSERT ON public."service_instance_adjustments" TO app_sales']);
  });
});
