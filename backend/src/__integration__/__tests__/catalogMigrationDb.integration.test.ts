import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

/**
 * Migración service_unit_price_package_commission contra PostgreSQL real: el
 * precio por sesión pasa a ser del servicio y cada paquete queda con su propia
 * comisión escrita. Aquí se repiten los tres rellenos de la migración sobre
 * catálogos armados a mano (los casos que una base con años de uso puede tener).
 *
 * Necesitan DATABASE_URL de una base migrada (`prisma migrate deploy`). Todo
 * corre en una transacción que se deshace al final.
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
  path.join(__dirname, '../../../prisma/migrations/20261202010000_service_unit_price_package_commission/migration.sql'),
  'utf8',
);

/** El trozo de la migración entre «-- nombre:inicio» y «-- nombre:fin», sin el punto y coma final. */
function migrationBlock(name: string): string {
  const match = MIGRATION.replace(/\r\n/g, '\n').match(new RegExp(`-- ${name}:inicio\\n([\\s\\S]*?)-- ${name}:fin`));
  if (!match) throw new Error(`La migración ya no tiene el bloque «${name}»`);
  return match[1].trim().replace(/;\s*$/, '');
}

// Los UPDATE de la migración recorren toda la tabla; aquí se limitan a los
// servicios de cada prueba para no tocar ni bloquear filas de otras suites.
const fillServices = (c: Client, services: string[]) =>
  c.query(`${migrationBlock('relleno-servicios')} WHERE s."id" = ANY($1)`, [services]);
const fillCopies = (c: Client, services: string[]) =>
  c.query(`${migrationBlock('relleno-copias')} AND p."service_id" = ANY($1)`, [services]);
const fillCommissions = (c: Client, services: string[]) =>
  c.query(`${migrationBlock('relleno-comisiones')} AND p."service_id" = ANY($1)`, [services]);

interface Commission {
  type?: string | null;
  rate?: number | null;
  fixed?: number | null;
}

/** Un servicio como lo dejaba la versión anterior: con su comisión y sin precio por sesión. */
const insertService = async (c: Client, commission: Commission = {}) => {
  const id = randomUUID();
  await c.query(
    `INSERT INTO services (id, name, commission_type, commission_rate, commission_fixed_amount, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())`,
    [id, `Servicio ${id}`, commission.type === undefined ? 'percentage' : commission.type, commission.rate ?? null, commission.fixed ?? null],
  );
  return id;
};

const insertPackage = async (
  c: Client,
  values: { serviceId: string; sessions: number; price: number; unitPrice: number; active?: boolean; deleted?: boolean } & Commission,
) => {
  const id = randomUUID();
  await c.query(
    `INSERT INTO service_packages (id, service_id, sessions, price, unit_price, is_active, deleted_at,
                                   commission_type, commission_rate, commission_fixed_amount, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())`,
    [id, values.serviceId, values.sessions, values.price, values.unitPrice, values.active ?? true,
      values.deleted ? new Date() : null, values.type ?? null, values.rate ?? null, values.fixed ?? null],
  );
  return id;
};

const serviceUnitPrice = async (c: Client, id: string) =>
  (await c.query<{ unit_price: string | null }>('SELECT unit_price FROM services WHERE id = $1', [id])).rows[0].unit_price;

const packageUnitPrice = async (c: Client, id: string) =>
  (await c.query<{ unit_price: string }>('SELECT unit_price FROM service_packages WHERE id = $1', [id])).rows[0].unit_price;

const commissionOf = async (c: Client, id: string) => {
  const { rows } = await c.query<{ commission_type: string | null; commission_rate: string | null; commission_fixed_amount: string | null }>(
    'SELECT commission_type, commission_rate, commission_fixed_amount FROM service_packages WHERE id = $1',
    [id],
  );
  return [rows[0].commission_type, rows[0].commission_rate, rows[0].commission_fixed_amount];
};

beforeAll(async () => {
  client = await connect();
  if (!client) return;
  await client.query('BEGIN');
}, 20_000);

afterAll(async () => {
  if (!client) return;
  await client.query('ROLLBACK');
  await client.end();
});

describe('la migración no rompe a la versión anterior (despliegue blue-green)', () => {
  dbIt('el precio por sesión del servicio admite NULL: la versión anterior crea servicios sin conocerlo', async (c) => {
    const { rows } = await c.query(
      `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'services' AND column_name = 'unit_price'`,
    );
    expect(rows).toEqual([{ is_nullable: 'YES' }]);
  });

  dbIt('no borra las columnas de comisión del servicio ni la copia del precio en el paquete', async (c) => {
    const { rows } = await c.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE (table_name = 'services' AND column_name IN ('commission_type', 'commission_rate', 'commission_fixed_amount', 'commission_notes'))
          OR (table_name = 'service_packages' AND column_name = 'unit_price')
       ORDER BY table_name, column_name`,
    );
    expect(rows.map((row) => `${row.table_name}.${row.column_name}`)).toEqual([
      'service_packages.unit_price',
      'services.commission_fixed_amount', 'services.commission_notes', 'services.commission_rate', 'services.commission_type',
    ]);
  });

  dbIt('la base sigue exigiendo que el paquete no cueste más que sus sesiones sueltas', async (c) => {
    const service = await insertService(c);
    await c.query('SAVEPOINT covers');
    await expect(insertPackage(c, { serviceId: service, sessions: 3, price: 400, unitPrice: 100 }))
      .rejects.toThrow(/service_packages_unit_price_covers_price/);
    await c.query('ROLLBACK TO SAVEPOINT covers');
  });
});

describe('relleno del precio por sesión del servicio', () => {
  dbIt('catálogo sin tocar: es el precio de su paquete de 1 sesión', async (c) => {
    const service = await insertService(c);
    await insertPackage(c, { serviceId: service, sessions: 1, price: 180, unitPrice: 180 });
    await insertPackage(c, { serviceId: service, sessions: 3, price: 400, unitPrice: 180 });
    await fillServices(c, [service]);

    expect(await serviceUnitPrice(c, service)).toBe('180.00');
  });

  dbIt('si sus paquetes decían precios distintos, queda el mayor', async (c) => {
    const service = await insertService(c);
    await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100 });
    await insertPackage(c, { serviceId: service, sessions: 3, price: 240, unitPrice: 90 });
    await insertPackage(c, { serviceId: service, sessions: 6, price: 600, unitPrice: 120 });
    await fillServices(c, [service]);

    expect(await serviceUnitPrice(c, service)).toBe('120.00');
  });

  dbIt('cuenta los paquetes inactivos (siguen vigentes) y no los eliminados', async (c) => {
    const service = await insertService(c);
    await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100 });
    await insertPackage(c, { serviceId: service, sessions: 1, price: 300, unitPrice: 300, active: false });
    await insertPackage(c, { serviceId: service, sessions: 1, price: 500, unitPrice: 500, deleted: true });
    await fillServices(c, [service]);

    expect(await serviceUnitPrice(c, service)).toBe('300.00');
  });

  dbIt('si sólo le quedan paquetes eliminados, el mayor de ellos', async (c) => {
    const service = await insertService(c);
    await insertPackage(c, { serviceId: service, sessions: 1, price: 70, unitPrice: 70, deleted: true });
    await insertPackage(c, { serviceId: service, sessions: 2, price: 150, unitPrice: 90, deleted: true });
    await fillServices(c, [service]);

    expect(await serviceUnitPrice(c, service)).toBe('90.00');
  });

  dbIt('un servicio sin paquetes queda sin precio (el API lo pedirá al editarlo)', async (c) => {
    const service = await insertService(c);
    await fillServices(c, [service]);

    expect(await serviceUnitPrice(c, service)).toBeNull();
  });
});

describe('relleno de la copia en los paquetes', () => {
  dbIt('los paquetes vigentes quedan con el precio de su servicio; sólo puede subir', async (c) => {
    const service = await insertService(c);
    const x1 = await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100 });
    const x3 = await insertPackage(c, { serviceId: service, sessions: 3, price: 240, unitPrice: 90 });
    const x6 = await insertPackage(c, { serviceId: service, sessions: 6, price: 600, unitPrice: 120 });
    const inactive = await insertPackage(c, { serviceId: service, sessions: 2, price: 150, unitPrice: 80, active: false });
    await fillServices(c, [service]);
    await fillCopies(c, [service]);

    for (const id of [x1, x3, x6, inactive]) expect(await packageUnitPrice(c, id)).toBe('120.00');
    const { rows } = await c.query(
      'SELECT count(*)::int AS broken FROM service_packages WHERE service_id = $1 AND unit_price * sessions < price',
      [service],
    );
    expect(rows[0].broken).toBe(0);
  });

  dbIt('un paquete eliminado conserva la suya', async (c) => {
    const service = await insertService(c);
    await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100 });
    const old = await insertPackage(c, { serviceId: service, sessions: 1, price: 500, unitPrice: 500, deleted: true });
    await fillServices(c, [service]);
    await fillCopies(c, [service]);

    expect(await serviceUnitPrice(c, service)).toBe('100.00');
    expect(await packageUnitPrice(c, old)).toBe('500.00');
  });

  dbIt('los paquetes de otro servicio no se tocan', async (c) => {
    const service = await insertService(c);
    const other = await insertService(c);
    await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100 });
    const foreign = await insertPackage(c, { serviceId: other, sessions: 1, price: 40, unitPrice: 40 });
    await fillServices(c, [service]);
    await fillCopies(c, [service]);

    expect(await packageUnitPrice(c, foreign)).toBe('40.00');
  });
});

describe('relleno de la comisión de cada paquete', () => {
  dbIt('el que heredaba queda con la del servicio escrita en él', async (c) => {
    const percentage = await insertService(c, { type: 'percentage', rate: 0.1 });
    const fixed = await insertService(c, { type: 'fixed', fixed: 15 });
    const a = await insertPackage(c, { serviceId: percentage, sessions: 1, price: 100, unitPrice: 100 });
    const b = await insertPackage(c, { serviceId: fixed, sessions: 1, price: 100, unitPrice: 100 });
    await fillCommissions(c, [percentage, fixed]);

    expect(await commissionOf(c, a)).toEqual(['percentage', '0.1000', null]);
    expect(await commissionOf(c, b)).toEqual(['fixed', null, '15.00']);
  });

  dbIt('el que ya tenía la suya la conserva, sin mezclarla con la del servicio', async (c) => {
    const service = await insertService(c, { type: 'percentage', rate: 0.1 });
    const own = await insertPackage(c, { serviceId: service, sessions: 3, price: 400, unitPrice: 180, type: 'fixed', fixed: 18 });
    const inherits = await insertPackage(c, { serviceId: service, sessions: 1, price: 180, unitPrice: 180 });
    await fillCommissions(c, [service]);

    expect(await commissionOf(c, own)).toEqual(['fixed', null, '18.00']);
    expect(await commissionOf(c, inherits)).toEqual(['percentage', '0.1000', null]);
  });

  dbIt('porcentaje sin valor: 5 %, lo que el sistema venía pagando sin decirlo', async (c) => {
    const service = await insertService(c, { type: 'percentage', rate: null });
    const inherits = await insertPackage(c, { serviceId: service, sessions: 1, price: 200, unitPrice: 200 });
    const own = await insertPackage(c, { serviceId: service, sessions: 2, price: 300, unitPrice: 200, type: 'percentage' });
    await fillCommissions(c, [service]);

    expect(await commissionOf(c, inherits)).toEqual(['percentage', '0.0500', null]);
    expect(await commissionOf(c, own)).toEqual(['percentage', '0.0500', null]);
  });

  dbIt('monto fijo sin valor: S/ 0', async (c) => {
    const service = await insertService(c, { type: 'fixed', fixed: null });
    const inherits = await insertPackage(c, { serviceId: service, sessions: 1, price: 200, unitPrice: 200 });
    const own = await insertPackage(c, { serviceId: service, sessions: 2, price: 300, unitPrice: 200, type: 'fixed' });
    await fillCommissions(c, [service]);

    expect(await commissionOf(c, inherits)).toEqual(['fixed', null, '0.00']);
    expect(await commissionOf(c, own)).toEqual(['fixed', null, '0.00']);
  });

  dbIt('un servicio sin tipo de comisión se calculaba como porcentaje', async (c) => {
    const service = await insertService(c, { type: null, rate: 0.1 });
    const pkg = await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100 });
    await fillCommissions(c, [service]);

    expect(await commissionOf(c, pkg)).toEqual(['percentage', '0.1000', null]);
  });

  dbIt('limpia el campo que no aplica al tipo', async (c) => {
    const service = await insertService(c, { type: 'percentage', rate: 0.1, fixed: 99 });
    const percentage = await insertPackage(c, { serviceId: service, sessions: 3, price: 400, unitPrice: 200, type: 'percentage', rate: 0.2, fixed: 7 });
    const fixed = await insertPackage(c, { serviceId: service, sessions: 2, price: 300, unitPrice: 200, type: 'fixed', rate: 0.3, fixed: 12 });
    const inherits = await insertPackage(c, { serviceId: service, sessions: 1, price: 200, unitPrice: 200 });
    await fillCommissions(c, [service]);

    expect(await commissionOf(c, percentage)).toEqual(['percentage', '0.2000', null]);
    expect(await commissionOf(c, fixed)).toEqual(['fixed', null, '12.00']);
    expect(await commissionOf(c, inherits)).toEqual(['percentage', '0.1000', null]);
  });

  dbIt('también deja completa la de los paquetes eliminados', async (c) => {
    const service = await insertService(c, { type: 'fixed', fixed: 15 });
    const deleted = await insertPackage(c, { serviceId: service, sessions: 1, price: 100, unitPrice: 100, deleted: true });
    await fillCommissions(c, [service]);

    expect(await commissionOf(c, deleted)).toEqual(['fixed', null, '15.00']);
  });
});
