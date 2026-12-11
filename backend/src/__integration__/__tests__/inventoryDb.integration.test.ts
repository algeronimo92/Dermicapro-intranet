import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { MODULES, ModuleKey, TablePrivilege } from '../../constants/modules';
import { accessFromGrants } from '../../services/moduleAccess.service';
import { diffToStatements, grantsWithAction, missingPairs, RoleGrants } from '../../services/dbPrivileges.service';
import { OBJECT_PRIVILEGES, ObjectPrivilege } from '../../constants/dbPrivileges';

// Las funciones puras no necesitan el pool de la app (que haría SET ROLE).
jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

/**
 * Pruebas contra PostgreSQL real: la seguridad por fila del borrador de conteo,
 * los GRANT que heredan los empleados de inventario y el trigger que deja ligar
 * la factura de una compra sin poder editarla. Con dobles nada de esto se ve:
 * lo hace la base.
 *
 * Necesitan DATABASE_URL de una base migrada (`prisma migrate deploy`) y un
 * usuario que pueda crear roles (en Docker y en CI es el superusuario). Todo
 * corre en una transacción que se deshace al final: ni los roles ni las filas
 * quedan en la base.
 *
 * Sin conexión se saltan y lo dicen; en CI (variable CI) fallan, para que una
 * base caída no pase por una prueba en verde.
 */

let client: Client | null = null;
let skipReason: string | null = null;

async function connect(): Promise<Client | null> {
  const url = process.env.DATABASE_URL;
  const fail = (reason: string) => {
    if (process.env.CI) throw new Error(`Prueba de integración sin base en CI: ${reason}`);
    skipReason = reason;
    return null;
  };
  if (!url) return fail('no hay DATABASE_URL');
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    await c.connect();
  } catch (error) {
    await c.end().catch(() => undefined);
    return fail(`no se pudo conectar (${(error as Error).message})`);
  }
  return c;
}

/** Corre la prueba sólo si hay base; si no, deja constancia en la salida. */
const dbIt = (name: string, fn: (c: Client) => Promise<void>) =>
  it(name, async () => {
    if (!client) {
      console.warn(`[integración] SALTADA «${name}»: ${skipReason}`);
      return;
    }
    await fn(client);
  });

const compact = (id: string) => id.replace(/-/g, '');
const empRole = (userId: string) => `emp_${compact(userId)}`;

/** Ejecuta como el rol dado y vuelve al dueño, aunque falle. */
async function asRole<T>(c: Client, role: string, fn: () => Promise<T>): Promise<T> {
  await c.query(`SET LOCAL ROLE ${role}`);
  let result: T;
  try {
    result = await fn();
  } catch (error) {
    // Con la transacción abortada RESET ROLE también falla; el ROLLBACK TO
    // SAVEPOINT de expectDbError deshace el SET LOCAL. Se conserva el error real.
    await c.query('RESET ROLE').catch(() => undefined);
    throw error;
  }
  await c.query('RESET ROLE');
  return result;
}

/** Espera un error de la base sin abortar la transacción de la prueba. */
async function expectDbError(c: Client, fn: () => Promise<unknown>, pattern: RegExp) {
  await c.query('SAVEPOINT expect_error');
  let error: unknown = null;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  await c.query('ROLLBACK TO SAVEPOINT expect_error');
  await c.query('RESET ROLE');
  expect(error).not.toBeNull();
  expect((error as Error).message).toMatch(pattern);
}

async function grantsOf(c: Client, role: string): Promise<(table: string, privilege: string) => boolean> {
  const pairs = new Map<string, TablePrivilege>();
  for (const m of Object.keys(MODULES) as ModuleKey[]) {
    for (const list of Object.values(MODULES[m]) as readonly TablePrivilege[][]) {
      for (const p of list) pairs.set(`${p[0]}:${p[1]}`, p);
    }
  }
  const all = [...pairs.values()];
  // has_table_privilege falla si la tabla no existe: también atrapa una tabla
  // de constants/modules.ts que ninguna migración creó.
  const { rows } = await c.query<{ t: string; p: string; granted: boolean }>(
    `SELECT t, p, has_table_privilege($1, 'public.' || quote_ident(t), p) AS granted
     FROM unnest($2::text[], $3::text[]) AS x(t, p)`,
    [role, all.map(p => p[0]), all.map(p => p[1])],
  );
  const granted = new Set(rows.filter(r => r.granted).map(r => `${r.t}:${r.p}`));
  return (t, p) => granted.has(`${t}:${p}`);
}

const userA = randomUUID();
const userB = randomUUID();
const owner = randomUUID();

beforeAll(async () => {
  client = await connect();
  if (!client) return;
  await client.query('BEGIN');
  for (const [id, name] of [[userA, 'Ana'], [userB, 'Beto'], [owner, 'Dueña']]) {
    await client.query(
      `INSERT INTO users (id, email, password_hash, first_name, last_name, updated_at)
       VALUES ($1, $2, 'x', $3, 'Prueba', now())`,
      [id, `${compact(id)}@integracion.test`, name],
    );
  }
  // Igual que services/employeeDbRoles.service.ts: rol propio que hereda de app_inventory.
  for (const id of [userA, userB]) {
    await client.query(`CREATE ROLE ${empRole(id)} NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    await client.query(`GRANT ${empRole(id)} TO CURRENT_USER`);
    await client.query(`GRANT app_inventory TO ${empRole(id)}`);
  }
}, 20_000);

afterAll(async () => {
  if (!client) return;
  await client.query('ROLLBACK');
  await client.end();
});

describe('borrador de conteo: cada persona sólo ve y toca el suyo (RLS)', () => {
  const insertDraft = (c: Client, userId: string) =>
    c.query(
      `INSERT INTO stock_count_drafts (id, user_id, items, updated_at) VALUES ($1, $2, '{"p1":{"counted":3,"expected":5}}', now())`,
      [randomUUID(), userId],
    );

  dbIt('cada una crea su propio borrador', async (c) => {
    await asRole(c, empRole(userA), () => insertDraft(c, userA));
    await asRole(c, empRole(userB), () => insertDraft(c, userB));
    const { rows } = await c.query('SELECT user_id FROM stock_count_drafts WHERE user_id = ANY($1)', [[userA, userB]]);
    expect(rows).toHaveLength(2);
  });

  dbIt('sólo lee el suyo', async (c) => {
    const { rows } = await asRole(c, empRole(userA), () => c.query<{ user_id: string }>('SELECT user_id FROM stock_count_drafts'));
    expect(rows.map(r => r.user_id)).toEqual([userA]);
  });

  dbIt('no modifica ni borra el de otra persona, sí el suyo', async (c) => {
    const others = await asRole(c, empRole(userA), () =>
      c.query(`UPDATE stock_count_drafts SET note = 'ajeno' WHERE user_id = $1`, [userB]));
    expect(others.rowCount).toBe(0);
    const deleted = await asRole(c, empRole(userA), () =>
      c.query('DELETE FROM stock_count_drafts WHERE user_id = $1', [userB]));
    expect(deleted.rowCount).toBe(0);
    const own = await asRole(c, empRole(userA), () =>
      c.query(`UPDATE stock_count_drafts SET note = 'mío', updated_at = now() WHERE user_id = $1`, [userA]));
    expect(own.rowCount).toBe(1);
    const { rows } = await c.query('SELECT note FROM stock_count_drafts WHERE user_id = $1', [userB]);
    expect(rows[0].note).toBeNull();
  });

  dbIt('no crea un borrador a nombre de otra ni se lo pasa', async (c) => {
    await expectDbError(c, () => asRole(c, empRole(userA), () => insertDraft(c, owner)), /row-level security/);
    await expectDbError(
      c,
      () => asRole(c, empRole(userA), () => c.query('UPDATE stock_count_drafts SET user_id = $1 WHERE user_id = $2', [owner, userA])),
      /row-level security/,
    );
  });

  dbIt('registrar el conteo borra el suyo y deja el de la otra', async (c) => {
    const deleted = await asRole(c, empRole(userB), () =>
      c.query('DELETE FROM stock_count_drafts WHERE user_id = $1', [userB]));
    expect(deleted.rowCount).toBe(1);
    const { rows } = await c.query('SELECT user_id FROM stock_count_drafts WHERE user_id = ANY($1)', [[userA, userB]]);
    expect(rows.map(r => r.user_id)).toEqual([userA]);
  });
});

describe('privilegios heredados de app_inventory', () => {
  dbIt('el rol de inventario conserva todas sus acciones de inventario', async (c) => {
    const access = accessFromGrants(await grantsOf(c, 'app_inventory'));
    expect(access.inventory).toEqual(
      Object.fromEntries(Object.keys(MODULES.inventory).map(a => [a, true])),
    );
    // Para elegir la factura de la compra.
    expect(access.invoices.view).toBe(true);
  });

  dbIt('cada empleado de inventario las hereda por su rol propio', async (c) => {
    for (const id of [userA, userB]) {
      const access = accessFromGrants(await grantsOf(c, empRole(id)));
      expect(Object.values(access.inventory).every(Boolean)).toBe(true);
    }
  });

  dbIt('la pantalla de privilegios dice lo mismo que la app sobre cada rol', async (c) => {
    // El panel pide además el SELECT de cada tabla en la que se escribe; si algún
    // rol tuviera una escritura sin lectura, el panel y la app no coincidirían.
    const { rows } = await c.query<{ grantee: string; table_name: string; privilege_type: ObjectPrivilege }>(
      `SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND grantee LIKE 'app\\_%'`,
    );
    const byRole = new Map<string, RoleGrants>();
    for (const r of rows) {
      if (!(OBJECT_PRIVILEGES as readonly string[]).includes(r.privilege_type)) continue;
      const grants = byRole.get(r.grantee) ?? {};
      (grants[r.table_name] ??= []).push(r.privilege_type);
      byRole.set(r.grantee, grants);
    }
    expect(byRole.size).toBeGreaterThan(0);
    for (const [role, grants] of byRole) {
      const access = accessFromGrants((t, p) => (grants[t] as string[] | undefined)?.includes(p) ?? false);
      for (const m of Object.keys(MODULES) as ModuleKey[]) {
        for (const action of Object.keys(MODULES[m])) {
          const panel = missingPairs(grants, m, action).length === 0;
          expect([role, m, action, panel]).toEqual([role, m, action, (access[m] as Record<string, boolean>)[action]]);
        }
      }
    }
  });

  dbIt('«Dar esta acción» genera GRANT válidos que habilitan sólo lo pedido', async (c) => {
    const role = `ztest_${compact(randomUUID())}`;
    await c.query(`CREATE ROLE ${role} NOLOGIN`);
    const given: RoleGrants = grantsWithAction({}, 'inventory', 'count', true);
    for (const sql of diffToStatements(role, {}, given)) await c.query(sql);
    let access = accessFromGrants(await grantsOf(c, role));
    expect(access.inventory.count).toBe(true);
    expect(access.inventory.purchase).toBe(false);

    const removed = grantsWithAction(given, 'inventory', 'count', false);
    for (const sql of diffToStatements(role, given, removed)) await c.query(sql);
    access = accessFromGrants(await grantsOf(c, role));
    expect(access.inventory.count).toBe(false);
    expect(access.inventory.view).toBe(true);
  });
});

describe('una compra no se edita: sólo se le liga la factura que faltaba', () => {
  const invoice = async (c: Client) => {
    const id = randomUUID();
    await c.query(
      `INSERT INTO registered_invoices (id, document_type, issuer_ruc, issuer_name, issue_date, currency,
         taxable_subtotal, tax, total, payment_condition, category, created_by_id)
       VALUES ($1, 'Factura', '20123456789', 'Proveedor de prueba', CURRENT_DATE, 'PEN', 100, 18, 118, 'Contado', 'products', $2)`,
      [id, owner],
    );
    return id;
  };
  const purchaseId = randomUUID();

  dbIt('quien registra compras liga la factura una vez', async (c) => {
    await c.query(
      `INSERT INTO purchases (id, purchase_date, note, created_by_id) VALUES ($1, CURRENT_DATE, 'Sin factura', $2)`,
      [purchaseId, userA],
    );
    const inv = await invoice(c);
    const result = await asRole(c, empRole(userA), () =>
      c.query('UPDATE purchases SET invoice_id = $1 WHERE id = $2', [inv, purchaseId]));
    expect(result.rowCount).toBe(1);
  });

  dbIt('no cambia la factura ya ligada por otra', async (c) => {
    const other = await invoice(c);
    await expectDbError(
      c,
      () => c.query('UPDATE purchases SET invoice_id = $1 WHERE id = $2', [other, purchaseId]),
      /PURCHASE_INVOICE_ALREADY_LINKED/,
    );
  });

  dbIt('no edita otra columna, ni siquiera el dueño de la base', async (c) => {
    await expectDbError(
      c,
      () => c.query(`UPDATE purchases SET note = 'cambiada' WHERE id = $1`, [purchaseId]),
      /PURCHASE_IMMUTABLE/,
    );
    await expectDbError(
      c,
      () => c.query(`UPDATE purchases SET purchase_date = CURRENT_DATE - 1 WHERE id = $1`, [purchaseId]),
      /PURCHASE_IMMUTABLE/,
    );
  });
});
