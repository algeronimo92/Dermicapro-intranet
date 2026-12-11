import {
  buildRotationRows,
  groupCountsByDay,
  isFrequentStockout,
  parseCountDaysRange,
  parseKind,
  parseMovementQuery,
  rangeBounds,
  type RotationInput,
  type RotationProduct,
} from '../reports.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));

const range = { from: '2026-11-20', to: '2026-11-28' };
const product = (over: Partial<RotationProduct> = {}): RotationProduct => ({
  id: 'p1', name: 'Protector', brand: null, presentation: null, kind: 'retail', stock: 3, minStock: 1, ...over,
});
const input = (over: Partial<RotationInput> = {}): RotationInput => ({
  range,
  products: [product()],
  aggregates: [],
  dailyNets: [],
  spans: [],
  losses: [],
  lastCountAt: null,
  ...over,
});
const agg = (over = {}) => ({ productId: 'p1', adjOut: 0, adjIn: 0, legacyOut: 0, purchased: 0, returned: 0, stockouts: 0, ...over });
const span = (first: string, last = first) => ({ productId: 'p1', first: new Date(first), last: new Date(last) });

describe('buildRotationRows: unidades usadas', () => {
  it('descuenta las bajas con motivo y las correcciones de los conteos', () => {
    const [row] = buildRotationRows(input({
      aggregates: [agg({ adjOut: 10, adjIn: 2, legacyOut: 1, purchased: 15, returned: 3 })],
      losses: [
        { productId: 'p1', reason: 'damaged', units: 2 },
        { productId: 'p1', reason: 'expired', units: 1 },
      ],
    }));
    expect(row.usedUnits).toBe(10 + 1 - 3 - 2);
    expect(row.lossUnits).toBe(3);
    expect(row.lossByReason).toEqual({ damaged: 2, expired: 1 });
    expect(row.purchasedUnits).toBe(15);
    expect(row.returnedUnits).toBe(3);
  });

  it('sin acceso a conteos (sin bajas) todo el faltante es uso', () => {
    const [row] = buildRotationRows(input({ aggregates: [agg({ adjOut: 4 })] }));
    expect(row).toMatchObject({ usedUnits: 4, lossUnits: 0, lossByReason: {} });
  });

  it('nunca es negativo aunque los conteos encontraran de más', () => {
    const [row] = buildRotationRows(input({ aggregates: [agg({ adjOut: 1, adjIn: 5 })] }));
    expect(row.usedUnits).toBe(0);
  });

  it('un producto sin movimientos sale con todo en 0', () => {
    const [row] = buildRotationRows(input({ products: [product({ stock: 0 })] }));
    expect(row).toMatchObject({
      usedUnits: 0, lossUnits: 0, stockoutEvents: 0, stockoutDays: 0, lastMovementAt: null, firstMovementAt: null,
    });
  });
});

describe('buildRotationRows: agotados', () => {
  // Entró 10 el 20, se agotó el 24 (conteo), volvió a entrar 5 el 26, y después
  // del periodo salió 2 (stock actual 3).
  const history = input({
    products: [product({ stock: 3 })],
    aggregates: [agg({ stockouts: 1, adjOut: 10, purchased: 15 })],
    spans: [span('2026-11-20T15:00:00Z', '2026-11-29T15:00:00Z')],
    dailyNets: [
      { productId: 'p1', day: '2026-11-20', net: 10 },
      { productId: 'p1', day: '2026-11-22', net: -4 },
      { productId: 'p1', day: '2026-11-24', net: -6 },
      { productId: 'p1', day: '2026-11-26', net: 5 },
      { productId: 'p1', day: '2026-11-29', net: -2 },
    ],
  });

  it('cuenta las veces que llegó a 0 y los días que cerró en 0', () => {
    const [row] = buildRotationRows(history);
    expect(row.stockoutEvents).toBe(1);
    expect(row.stockoutDays).toBe(2); // 24 y 25
    expect(row.stockAtStart).toBe(0);
  });

  it('los días antes de su primer movimiento no son días agotado', () => {
    const [row] = buildRotationRows(input({
      products: [product({ stock: 4 })],
      spans: [span('2026-11-27T15:00:00Z')],
      dailyNets: [{ productId: 'p1', day: '2026-11-27', net: 4 }],
    }));
    // Del 20 al 26 cerraría en 0, pero el producto todavía no tenía historia.
    expect(row.stockoutDays).toBe(0);
  });

  it('respeta el día de la clínica: el primer movimiento a las 04:59 UTC es del día anterior', () => {
    const [row] = buildRotationRows(input({
      products: [product({ stock: 0 })],
      spans: [span('2026-11-27T04:59:00Z')], // 26/11 23:59 en Trujillo
      dailyNets: [{ productId: 'p1', day: '2026-11-26', net: 0 }],
    }));
    expect(row.stockoutDays).toBe(3); // 26, 27 y 28
  });

  it('se agota seguido con 2 agotamientos o 3 días en 0', () => {
    expect(isFrequentStockout({ stockoutEvents: 2, stockoutDays: 0 })).toBe(true);
    expect(isFrequentStockout({ stockoutEvents: 1, stockoutDays: 3 })).toBe(true);
    expect(isFrequentStockout({ stockoutEvents: 1, stockoutDays: 2 })).toBe(false);
    expect(buildRotationRows(history)[0].frequentStockout).toBe(false);
  });
});

describe('buildRotationRows: parados', () => {
  const stocked = {
    products: [product({ stock: 3 })],
    spans: [span('2026-11-01T15:00:00Z')],
    dailyNets: [],
  };

  it('con stock desde antes, sin salidas y con un conteo en el periodo', () => {
    const [row] = buildRotationRows(input({ ...stocked, lastCountAt: new Date('2026-11-25T15:00:00Z') }));
    expect(row.stockAtStart).toBe(3);
    expect(row.idle).toBe(true);
  });

  it('sin conteos no se puede decir que no salió', () => {
    expect(buildRotationRows(input({ ...stocked, lastCountAt: null }))[0].idle).toBe(false);
  });

  it('con alguna salida (conteo o salida antigua) no está parado', () => {
    const lastCountAt = new Date('2026-11-25T15:00:00Z');
    expect(buildRotationRows(input({ ...stocked, lastCountAt, aggregates: [agg({ adjOut: 1 })] }))[0].idle).toBe(false);
    expect(buildRotationRows(input({ ...stocked, lastCountAt, aggregates: [agg({ legacyOut: 1 })] }))[0].idle).toBe(false);
  });

  it('sin stock no está parado', () => {
    const [row] = buildRotationRows(input({ ...stocked, products: [product({ stock: 0 })], lastCountAt: new Date('2026-11-25T15:00:00Z') }));
    expect(row.idle).toBe(false);
  });

  it('si llegó durante el periodo, sólo lo confirma un conteo posterior a su llegada', () => {
    const arrived = {
      products: [product({ stock: 3 })],
      spans: [span('2026-11-24T15:00:00Z')],
      dailyNets: [{ productId: 'p1', day: '2026-11-24', net: 3 }],
    };
    expect(buildRotationRows(input({ ...arrived, lastCountAt: new Date('2026-11-22T15:00:00Z') }))[0].idle).toBe(false);
    expect(buildRotationRows(input({ ...arrived, lastCountAt: new Date('2026-11-26T15:00:00Z') }))[0].idle).toBe(true);
  });
});

describe('groupCountsByDay', () => {
  it('un elemento por día, también los días sin conteo, y varios conteos en un día', () => {
    const by = { id: 'u1', firstName: 'Ana', lastName: 'Pérez' };
    const days = groupCountsByDay({ from: '2026-11-21', to: '2026-11-23' }, [
      { id: 'c2', createdAt: new Date('2026-11-23T20:00:00Z'), createdBy: by },
      { id: 'c1', createdAt: new Date('2026-11-23T14:00:00Z'), createdBy: by },
      // 22/11 23:30 en la clínica (04:30 UTC del 23).
      { id: 'c0', createdAt: new Date('2026-11-23T04:30:00Z'), createdBy: by },
    ]);
    expect(days.map(d => [d.date, d.counts.map(c => c.id)])).toEqual([
      ['2026-11-21', []],
      ['2026-11-22', ['c0']],
      ['2026-11-23', ['c1', 'c2']],
    ]);
  });
});

describe('validación de filtros', () => {
  const now = new Date('2026-11-29T15:00:00Z');

  it('el calendario de conteos no pasa de 93 días', () => {
    expect(parseCountDaysRange('2026-08-29', '2026-11-29', now)).toEqual({ from: '2026-08-29', to: '2026-11-29' });
    expect(() => parseCountDaysRange('2026-08-28', '2026-11-29', now)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('los movimientos validan motivo, tipo y rango (máx. 366 días)', () => {
    expect(parseMovementQuery({ from: '2026-11-01', to: '2026-11-29', reason: 'adjustment', type: 'out', productId: 'p1' }, now))
      .toEqual({ range: { from: '2026-11-01', to: '2026-11-29' }, reason: 'adjustment', type: 'out', productId: 'p1', createdById: undefined });
    expect(() => parseMovementQuery({ reason: 'robo' }, now)).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => parseMovementQuery({ type: 'x' }, now)).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => parseMovementQuery({ from: '2025-01-01', to: '2026-11-29' }, now)).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => parseMovementQuery({ productId: ['a', 'b'] }, now)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('el tipo de producto es venta o insumo', () => {
    expect(parseKind('supply')).toBe('supply');
    expect(parseKind('')).toBeUndefined();
    expect(() => parseKind('otro')).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('el rango cubre los días completos en hora de la clínica', () => {
    expect(rangeBounds({ from: '2026-11-20', to: '2026-11-20' })).toEqual({
      start: new Date('2026-11-20T05:00:00.000Z'),
      end: new Date('2026-11-21T05:00:00.000Z'),
    });
  });
});
