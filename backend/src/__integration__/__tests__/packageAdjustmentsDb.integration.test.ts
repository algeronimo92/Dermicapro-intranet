import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';
import { allowedPrivileges } from '../../constants/dbPrivileges';

/**
 * Migración add_package_adjustments_and_withdrawals contra PostgreSQL real: el
 * relleno del precio por sesión, los CHECK de las tablas nuevas y los GRANT que
 * recibe cada rol. Con dobles nada de esto se ve: lo hace la base.
 *
 * Necesitan DATABASE_URL de una base migrada (`prisma migrate deploy`) y un
 * usuario que pueda crear roles (en Docker y en CI es el superusuario). Todo
 * corre en una transacción que se deshace al final: ni los roles ni las filas
 * ni los GRANT de prueba quedan en la base.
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

const dbIt = (name: string, fn: (c: Client) => Promise<void>) =>
  it(name, async () => {
    if (!client) {
      console.warn(`[integración] SALTADA «${name}»: ${skipReason}`);
      return;
    }
    await fn(client);
  });

const MIGRATION = fs.readFileSync(
  path.join(__dirname, '../../../prisma/migrations/20261201010000_add_package_adjustments_and_withdrawals/migration.sql'),
  'utf8',
);

/** El trozo de la migración entre «-- nombre:inicio» y «-- nombre:fin». */
function migrationBlock(name: string): string {
  const match = MIGRATION.replace(/\r\n/g, '\n').match(new RegExp(`-- ${name}:inicio\\n([\\s\\S]*?)-- ${name}:fin`));
  if (!match) throw new Error(`La migración ya no tiene el bloque «${name}»`);
  return match[1].trim();
}

const compact = (id: string) => id.replace(/-/g, '');
const empRole = (userId: string) => `emp_${compact(userId)}`;

/** Ejecuta como el rol dado y vuelve al dueño. */
async function asRole<T>(c: Client, role: string, fn: () => Promise<T>): Promise<T> {
  await c.query(`SET LOCAL ROLE ${role}`);
  let result: T;
  try {
    result = await fn();
  } catch (error) {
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

const has = async (c: Client, role: string, table: string, privilege: string): Promise<boolean> =>
  (await c.query<{ granted: boolean }>('SELECT has_table_privilege($1, $2, $3) AS granted', [role, table, privilege]))
    .rows[0].granted;

// Personas de apoyo: una por rol de la aplicación.
const medicalId = randomUUID();
const salesId = randomUUID();
const assistantId = randomUUID();
const adminId = randomUUID();
const patientId = randomUUID();
const serviceId = randomUUID();
const x1Id = randomUUID();
const x3Id = randomUUID();
const instanceId = randomUUID();

const insertPackage = (
  c: Client,
  values: { id?: string; serviceId?: string; sessions: number; price: number; unitPrice?: number | null; active?: boolean; deleted?: boolean },
) => {
  const id = values.id ?? randomUUID();
  const withUnit = values.unitPrice !== undefined;
  return c.query(
    `INSERT INTO service_packages (id, service_id, sessions, price, is_active, deleted_at, updated_at${withUnit ? ', unit_price' : ''})
     VALUES ($1, $2, $3, $4, $5, $6, now()${withUnit ? ', $7' : ''})`,
    [id, values.serviceId ?? serviceId, values.sessions, values.price, values.active ?? true,
      values.deleted ? new Date() : null, ...(withUnit ? [values.unitPrice] : [])],
  ).then(() => id);
};

const insertService = async (c: Client) => {
  const id = randomUUID();
  await c.query(`INSERT INTO services (id, name, updated_at) VALUES ($1, $2, now())`, [id, `Servicio ${id}`]);
  return id;
};

const unitPriceOf = async (c: Client, id: string) =>
  (await c.query<{ unit_price: string }>('SELECT unit_price FROM service_packages WHERE id = $1', [id])).rows[0].unit_price;

/** Un ajuste válido (conclusión con S/ 40 a saldo); cada prueba cambia lo suyo. */
const adjustment = (overrides: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  service_instance_id: instanceId,
  patient_id: patientId,
  payment_order_id: null,
  appointment_id: null,
  kind: 'early_conclusion',
  reverts_adjustment_id: null,
  service_package_id_before: x3Id,
  service_package_id_after: x3Id,
  total_sessions_before: 3,
  total_sessions_after: 3,
  final_price_before: 400,
  final_price_after: 360,
  discount_before: 0,
  discount_after: 40,
  order_total_before: null,
  order_total_after: null,
  order_status_before: null,
  order_status_after: null,
  attended_sessions: 2,
  unit_price_used: 180,
  unit_price_source: 'sale',
  paid_net_before: 400,
  balance_delta: 40,
  balance_after: 40,
  reason: 'El paciente no desea continuar',
  note: null,
  created_by_id: salesId,
  client_request_id: randomUUID(),
  ...overrides,
});

const withdrawal = (overrides: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  patient_id: patientId,
  amount: 40,
  method: 'yape',
  balance_after: 0,
  note: 'Entregado a la paciente, operación Yape 123456',
  created_by_id: medicalId,
  client_request_id: randomUUID(),
  ...overrides,
});

const insertRow = (c: Client, table: string, row: Record<string, unknown>) => {
  const columns = Object.keys(row);
  return c.query(
    `INSERT INTO ${table} (${columns.map((col) => `"${col}"`).join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
};

beforeAll(async () => {
  client = await connect();
  if (!client) return;
  await client.query('BEGIN');
  for (const [id, name] of [[medicalId, 'Médica'], [salesId, 'Ventas'], [assistantId, 'Asistente'], [adminId, 'Administración']]) {
    await client.query(
      `INSERT INTO users (id, email, password_hash, first_name, last_name, updated_at)
       VALUES ($1, $2, 'x', $3, 'Prueba', now())`,
      [id, `${compact(id)}@integracion.test`, name],
    );
  }
  // Igual que services/employeeDbRoles.service.ts: rol propio que hereda del de su puesto.
  for (const [id, group] of [[medicalId, 'app_medical_staff'], [salesId, 'app_sales'], [assistantId, 'app_assistant']]) {
    await client.query(`CREATE ROLE ${empRole(id)} NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    await client.query(`GRANT ${empRole(id)} TO CURRENT_USER`);
    await client.query(`GRANT ${group} TO ${empRole(id)}`);
  }
  await client.query(
    `INSERT INTO patients (id, first_name, last_name, dni, date_of_birth, sex, created_by_id, updated_at)
     VALUES ($1, 'Paciente', 'Prueba', $2, '1990-01-01', 'F', $3, now())`,
    [patientId, String(Math.floor(10_000_000 + Math.random() * 89_999_999)), salesId],
  );
  await client.query(`INSERT INTO services (id, name, updated_at) VALUES ($1, $2, now())`, [serviceId, `Servicio ${serviceId}`]);
  await insertPackage(client, { id: x1Id, sessions: 1, price: 180, unitPrice: 180 });
  await insertPackage(client, { id: x3Id, sessions: 3, price: 400, unitPrice: 180 });
  await client.query(
    `INSERT INTO service_instances (id, patient_id, service_id, service_package_id, total_sessions, original_price, final_price,
                                    unit_session_price, unit_session_price_source, created_by_id, updated_at)
     VALUES ($1, $2, $3, $4, 3, 400, 400, 180, 'sale', $5, now())`,
    [instanceId, patientId, serviceId, x3Id, salesId],
  );
}, 20_000);

afterAll(async () => {
  if (!client) return;
  await client.query('ROLLBACK');
  await client.end();
});

describe('catálogo: precio por sesión sin descuento', () => {
  dbIt('un paquete no se guarda sin precio por sesión', async (c) => {
    await expectDbError(c, () => insertPackage(c, { sessions: 3, price: 400 }), /null value in column "unit_price"/);
  });

  dbIt('ningún paquete del catálogo quedó sin precio por sesión tras la migración', async (c) => {
    const { rows } = await c.query(
      `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'service_packages' AND column_name = 'unit_price'`,
    );
    expect(rows).toEqual([{ is_nullable: 'NO' }]);
  });

  dbIt('no puede ser negativo', async (c) => {
    // Precio también negativo para que sólo salte esta regla y no la de "cubre el precio".
    await expectDbError(c, () => insertPackage(c, { sessions: 1, price: -5, unitPrice: -1 }), /service_packages_unit_price_non_negative/);
  });

  dbIt('el paquete no puede costar más que sus sesiones sueltas', async (c) => {
    await expectDbError(c, () => insertPackage(c, { sessions: 3, price: 400, unitPrice: 100 }), /service_packages_unit_price_covers_price/);
    await expectDbError(
      c,
      () => c.query('UPDATE service_packages SET price = 600 WHERE id = $1', [x3Id]),
      /service_packages_unit_price_covers_price/,
    );
  });

  dbIt('un servicio gratuito (S/ 0.00) es válido', async (c) => {
    await insertPackage(c, { sessions: 1, price: 0, unitPrice: 0 });
  });
});

describe('relleno del catálogo existente (el UPDATE de la migración)', () => {
  // El UPDATE de la migración recorre toda la tabla; aquí se limita a los
  // servicios de la prueba para no bloquear filas de otras suites.
  const backfill = (c: Client, services: string[]) =>
    c.query(`${migrationBlock('relleno-catalogo').replace(/;\s*$/, '')} WHERE sp."service_id" = ANY($1)`, [services]);

  dbIt('toma el precio del paquete de 1 sesión activo del mismo servicio', async (c) => {
    const service = await insertService(c);
    const x1 = await insertPackage(c, { serviceId: service, sessions: 1, price: 180, unitPrice: 999 });
    const x3 = await insertPackage(c, { serviceId: service, sessions: 3, price: 400, unitPrice: 999 });
    await backfill(c, [service]);

    expect(await unitPriceOf(c, x1)).toBe('180.00');
    expect(await unitPriceOf(c, x3)).toBe('180.00'); // 3 × 180 = 540 frente a 400: ahorro de 140
  });

  dbIt('si hay varios de 1 sesión toma el menor, sin contar inactivos ni eliminados', async (c) => {
    const service = await insertService(c);
    const dear = await insertPackage(c, { serviceId: service, sessions: 1, price: 200, unitPrice: 999 });
    await insertPackage(c, { serviceId: service, sessions: 1, price: 180, unitPrice: 180 });
    const inactive = await insertPackage(c, { serviceId: service, sessions: 1, price: 50, unitPrice: 999, active: false });
    await insertPackage(c, { serviceId: service, sessions: 1, price: 60, unitPrice: 60, deleted: true });
    const x3 = await insertPackage(c, { serviceId: service, sessions: 3, price: 400, unitPrice: 999 });
    await backfill(c, [service]);

    expect(await unitPriceOf(c, x3)).toBe('180.00');
    // Cada paquete de 1 sesión se queda con su propio precio.
    expect(await unitPriceOf(c, dear)).toBe('200.00');
    expect(await unitPriceOf(c, inactive)).toBe('50.00');
  });

  dbIt('sin paquete de 1 sesión queda precio / sesiones, redondeado hacia arriba al céntimo', async (c) => {
    const service = await insertService(c);
    const x3 = await insertPackage(c, { serviceId: service, sessions: 3, price: 100, unitPrice: 999 });
    const x4 = await insertPackage(c, { serviceId: service, sessions: 4, price: 1000, unitPrice: 999 });
    await backfill(c, [service]);

    expect(await unitPriceOf(c, x3)).toBe('33.34'); // 33.33 × 3 = 99.99 no cubriría los S/ 100
    expect(await unitPriceOf(c, x4)).toBe('250.00');
  });

  dbIt('nunca deja un paquete más caro que sus sesiones sueltas, aunque la de 1 sesión sea barata', async (c) => {
    const service = await insertService(c);
    await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100 });
    const x3 = await insertPackage(c, { serviceId: service, sessions: 3, price: 450, unitPrice: 999 });
    await backfill(c, [service]);

    expect(await unitPriceOf(c, x3)).toBe('150.00'); // 3 × 100 = 300 no cubriría los S/ 450
  });

  dbIt('un servicio gratuito queda en S/ 0.00', async (c) => {
    const service = await insertService(c);
    const control = await insertPackage(c, { serviceId: service, sessions: 1, price: 0, unitPrice: 0 });
    await backfill(c, [service]);

    expect(await unitPriceOf(c, control)).toBe('0.00');
  });
});

describe('paquetes vendidos: foto del precio por sesión', () => {
  const sell = async (c: Client, columns: Record<string, unknown>) => {
    const row = {
      id: randomUUID(), patient_id: patientId, service_id: serviceId, service_package_id: x3Id,
      total_sessions: 3, original_price: 400, final_price: 400, created_by_id: salesId, updated_at: new Date(),
      ...columns,
    };
    await insertRow(c, 'service_instances', row);
    return row.id;
  };

  dbIt('el precio y su origen van juntos', async (c) => {
    await expectDbError(c, () => sell(c, { unit_session_price: 180 }), /service_instances_unit_session_price_with_source/);
    await expectDbError(c, () => sell(c, { unit_session_price_source: 'sale' }), /service_instances_unit_session_price_with_source/);
  });

  dbIt('el origen sólo puede ser la venta o el relleno', async (c) => {
    await expectDbError(
      c,
      () => sell(c, { unit_session_price: 180, unit_session_price_source: 'manual' }),
      /service_instances_unit_session_price_source_check/,
    );
  });

  dbIt('no puede ser negativo', async (c) => {
    await expectDbError(
      c,
      () => sell(c, { unit_session_price: -1, unit_session_price_source: 'sale' }),
      /service_instances_unit_session_price_non_negative/,
    );
  });

  dbIt('una venta anterior a la columna recibe el precio del catálogo, marcado como relleno', async (c) => {
    const old = await sell(c, {});
    await c.query(`${migrationBlock('relleno-vendidos').replace(/;\s*$/, '')} AND si."id" = $1`, [old]);

    const { rows } = await c.query(
      'SELECT unit_session_price, unit_session_price_source FROM service_instances WHERE id = $1', [old],
    );
    expect(rows).toEqual([{ unit_session_price: '180.00', unit_session_price_source: 'backfill' }]);
  });
});

describe('historial de ajustes: lo que la base no deja guardar', () => {
  const insert = (c: Client, overrides: Record<string, unknown> = {}) =>
    insertRow(c, 'service_instance_adjustments', adjustment(overrides));

  dbIt('guarda una conclusión con devolución y un cambio de paquete', async (c) => {
    await insert(c);
    await insert(c, {
      kind: 'package_change', service_package_id_after: x1Id, total_sessions_after: 1, final_price_after: 180,
      discount_after: 0, attended_sessions: 0, unit_price_used: null, unit_price_source: null,
      balance_delta: 220, balance_after: 260, reason: null,
    });
  });

  const rejected: Array<[string, Record<string, unknown>, RegExp]> = [
    ['un tipo de ajuste desconocido', { kind: 'refund' }, /service_instance_adjustments_kind_check/],
    ['una conclusión sin motivo', { reason: '   ' }, /service_instance_adjustments_reason_required/],
    ['una conclusión que descuenta saldo', { balance_delta: -40 }, /service_instance_adjustments_balance_delta_sign/],
    ['un cambio de paquete que apunta a otro ajuste', { kind: 'package_change', reverts_adjustment_id: randomUUID() },
      /service_instance_adjustments_reverts_only_reversal/],
    ['una conclusión deshecha que no dice cuál deshace', { kind: 'conclusion_reversal', balance_delta: -40 },
      /service_instance_adjustments_reverts_only_reversal/],
    ['importes negativos', { final_price_after: -1 }, /service_instance_adjustments_amounts_non_negative/],
    ['un saldo resultante negativo', { balance_after: -1 }, /service_instance_adjustments_amounts_non_negative/],
    ['un total de sesiones en cero', { total_sessions_after: 0 }, /service_instance_adjustments_sessions_check/],
    ['datos de la orden sin orden', { order_total_before: 400 }, /service_instance_adjustments_order_fields_together/],
    ['un precio por sesión sin su origen', { unit_price_source: null }, /service_instance_adjustments_unit_price_source_check/],
    ['un origen de precio desconocido', { unit_price_source: 'manual' }, /service_instance_adjustments_unit_price_source_check/],
    ['un identificador de envío demasiado corto', { client_request_id: 'abc' }, /service_instance_adjustments_client_request_id_length/],
  ];
  for (const [what, overrides, pattern] of rejected) {
    dbIt(`rechaza ${what}`, async (c) => {
      await expectDbError(c, () => insert(c, overrides), pattern);
    });
  }

  dbIt('el mismo envío de la misma persona no se guarda dos veces', async (c) => {
    const clientRequestId = randomUUID();
    await insert(c, { client_request_id: clientRequestId });
    await expectDbError(
      c,
      () => insert(c, { client_request_id: clientRequestId }),
      /service_instance_adjustments_created_by_client_request_key/,
    );
    // Otra persona puede coincidir en el identificador: es único por usuario.
    await insert(c, { client_request_id: clientRequestId, created_by_id: assistantId });
  });

  dbIt('una conclusión sólo se deshace una vez', async (c) => {
    const original = adjustment();
    await insertRow(c, 'service_instance_adjustments', original);
    const reversal = { kind: 'conclusion_reversal', reverts_adjustment_id: original.id, balance_delta: -40, balance_after: 0,
      final_price_before: 360, final_price_after: 400, discount_before: 40, discount_after: 0, reason: 'Se concluyó por error' };
    await insert(c, reversal);
    await expectDbError(c, () => insert(c, reversal), /service_instance_adjustments_reverts_adjustment_id_key/);
  });
});

describe('retiros de saldo: lo que la base no deja guardar', () => {
  const insert = (c: Client, overrides: Record<string, unknown> = {}) =>
    insertRow(c, 'balance_withdrawals', withdrawal(overrides));

  dbIt('guarda un retiro por cada medio de entrega', async (c) => {
    for (const method of ['cash', 'transfer', 'yape', 'plin']) await insert(c, { method });
  });

  const rejected: Array<[string, Record<string, unknown>, RegExp]> = [
    ['un monto en cero', { amount: 0 }, /balance_withdrawals_amount_positive/],
    ['un monto negativo', { amount: -40 }, /balance_withdrawals_amount_positive/],
    ['la entrega «con saldo»', { method: 'account_credit' }, /balance_withdrawals_method_check/],
    ['la devolución a tarjeta', { method: 'card' }, /balance_withdrawals_method_check/],
    ['un saldo resultante negativo', { balance_after: -0.01 }, /balance_withdrawals_balance_after_non_negative/],
    ['un retiro sin nota', { note: '  ' }, /balance_withdrawals_note_required/],
    ['un identificador de envío demasiado corto', { client_request_id: 'abc' }, /balance_withdrawals_client_request_id_length/],
    ['una anulación a medias', { voided_at: new Date() }, /balance_withdrawals_void_fields_together/],
    ['una anulación sin motivo', { voided_at: new Date(), voided_by_id: adminId, void_reason: ' ', void_balance_after: 40 },
      /balance_withdrawals_void_fields_together/],
  ];
  for (const [what, overrides, pattern] of rejected) {
    dbIt(`rechaza ${what}`, async (c) => {
      await expectDbError(c, () => insert(c, overrides), pattern);
    });
  }

  dbIt('guarda una anulación completa', async (c) => {
    await insert(c, { voided_at: new Date(), voided_by_id: adminId, void_reason: 'Monto mal digitado', void_balance_after: 40 });
  });

  dbIt('un doble clic no saca dinero dos veces', async (c) => {
    const clientRequestId = randomUUID();
    await insert(c, { client_request_id: clientRequestId });
    await expectDbError(
      c,
      () => insert(c, { client_request_id: clientRequestId }),
      /balance_withdrawals_created_by_client_request_key/,
    );
  });
});

describe('privilegios de las tablas nuevas', () => {
  const ADJUSTMENTS = 'service_instance_adjustments';
  const WITHDRAWALS = 'balance_withdrawals';

  dbIt('cada rol recibe lo que le corresponde por lo que ya podía hacer', async (c) => {
    const { rows } = await c.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\\_%' ORDER BY 1`);
    expect(rows.length).toBeGreaterThan(0);
    for (const { rolname: role } of rows) {
      const context = `rol ${role}`;
      // Ver paquetes vendidos -> ver su historial; modificarlos -> dejar constancia.
      expect([context, await has(c, role, ADJUSTMENTS, 'SELECT')]).toEqual([context, await has(c, role, 'service_instances', 'SELECT')]);
      expect([context, await has(c, role, ADJUSTMENTS, 'INSERT')]).toEqual([context, await has(c, role, 'service_instances', 'UPDATE')]);
      // Ver pagos -> ver retiros. Registrarlos: sólo el personal médico.
      expect([context, await has(c, role, WITHDRAWALS, 'SELECT')])
        .toEqual([context, role === 'app_medical_staff' || await has(c, role, 'payments', 'SELECT')]);
      expect([context, await has(c, role, WITHDRAWALS, 'INSERT')]).toEqual([context, role === 'app_medical_staff']);
      // Nadie reescribe ni borra el historial.
      for (const table of [ADJUSTMENTS, WITHDRAWALS]) {
        for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
          expect([context, table, privilege, await has(c, role, table, privilege)]).toEqual([context, table, privilege, false]);
        }
      }
    }
  });

  dbIt('lo que tiene cada rol cabe en el tope de la pantalla de privilegios, salvo el retiro del personal médico', async (c) => {
    const { rows } = await c.query<{ grantee: string; table_name: string; privilege_type: string }>(
      `SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND grantee LIKE 'app\\_%' AND table_name = ANY($1)`,
      [[ADJUSTMENTS, WITHDRAWALS]],
    );
    const outside = rows.filter((r) => !(allowedPrivileges(r.table_name) as readonly string[]).includes(r.privilege_type));
    expect(outside).toEqual([{ grantee: 'app_medical_staff', table_name: WITHDRAWALS, privilege_type: 'INSERT' }]);
  });

  dbIt('personal médico: registra retiros y ajustes, pero no los modifica ni borra', async (c) => {
    const role = empRole(medicalId);
    const row = withdrawal();
    await asRole(c, role, () => insertRow(c, WITHDRAWALS, row));
    await asRole(c, role, () => insertRow(c, ADJUSTMENTS, adjustment({ created_by_id: medicalId })));
    const seen = await asRole(c, role, () => c.query(`SELECT id FROM ${WITHDRAWALS} WHERE id = $1`, [row.id]));
    expect(seen.rows).toHaveLength(1);

    for (const table of [WITHDRAWALS, ADJUSTMENTS]) {
      await expectDbError(c, () => asRole(c, role, () => c.query(`UPDATE ${table} SET note = 'cambiada'`)), /permission denied/);
      await expectDbError(c, () => asRole(c, role, () => c.query(`DELETE FROM ${table}`)), /permission denied/);
    }
  });

  for (const [who, id] of [['ventas', salesId], ['asistente', assistantId]] as const) {
    dbIt(`${who}: ve los retiros pero no puede registrarlos; sí deja constancia de ajustes`, async (c) => {
      const role = empRole(id);
      await asRole(c, role, () => c.query(`SELECT count(*) FROM ${WITHDRAWALS}`));
      await expectDbError(
        c,
        () => asRole(c, role, () => insertRow(c, WITHDRAWALS, withdrawal({ created_by_id: id }))),
        /permission denied for table balance_withdrawals/,
      );
      await asRole(c, role, () => insertRow(c, ADJUSTMENTS, adjustment({ created_by_id: id })));
      await expectDbError(c, () => asRole(c, role, () => c.query(`UPDATE ${ADJUSTMENTS} SET note = 'x'`)), /permission denied/);
      await expectDbError(c, () => asRole(c, role, () => c.query(`DELETE FROM ${ADJUSTMENTS}`)), /permission denied/);
    });
  }

  dbIt('los GRANT se derivan de lo que el rol tiene: si administración le quitó un permiso, no lo recupera', async (c) => {
    // Administración dejó a ventas sin modificar paquetes vendidos y sin ver pagos.
    await c.query(`REVOKE ALL ON ${ADJUSTMENTS}, ${WITHDRAWALS} FROM app_sales`);
    await c.query('REVOKE UPDATE ON service_instances FROM app_sales');
    await c.query('REVOKE ALL ON payments FROM app_sales');

    await c.query(migrationBlock('privilegios'));

    expect(await has(c, 'app_sales', ADJUSTMENTS, 'SELECT')).toBe(true); // sigue viendo paquetes vendidos
    expect(await has(c, 'app_sales', ADJUSTMENTS, 'INSERT')).toBe(false);
    expect(await has(c, 'app_sales', WITHDRAWALS, 'SELECT')).toBe(false);
    expect(await has(c, 'app_sales', WITHDRAWALS, 'INSERT')).toBe(false);
    // Y no toca lo de los demás.
    expect(await has(c, 'app_medical_staff', WITHDRAWALS, 'INSERT')).toBe(true);
    expect(await has(c, 'app_assistant', ADJUSTMENTS, 'INSERT')).toBe(true);
  });
});
