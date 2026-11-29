import { describe, expect, it, jest } from '@jest/globals';
import type { RotationReportExtra, RotationRowExtra } from '../ReportRules';
import type { CountDay, GlobalMovement } from '../../../services/inventory.service';

// El cliente HTTP lee import.meta.env (Vite): aquí no hace falta.
jest.unstable_mockModule('../../../services/api', () => ({ default: {} }));
const {
  addDays,
  arrivedDuringPeriod,
  calendarCells,
  countCalendarRange,
  countDaysSummary,
  daysInRange,
  frequentStockoutRows,
  idleRows,
  lossBreakdown,
  lossRows,
  movementLink,
  topUsage,
} = await import('../ReportRules');

const row = (over: Partial<RotationRowExtra>): RotationRowExtra => ({
  productId: 'p', name: 'P', brand: null, presentation: null, kind: 'retail', stock: 0, minStock: 0,
  usedUnits: 0, lossUnits: 0, purchasedUnits: 0, returnedUnits: 0, stockoutEvents: 0, stockoutDays: 0,
  lastMovementAt: null, ...over,
});
const report = (rows: RotationRowExtra[], over: Partial<RotationReportExtra> = {}): RotationReportExtra =>
  ({ from: '2026-11-01', to: '2026-11-29', rows, ...over });

describe('listas de Resumen', () => {
  it('más salida: sólo con salida, de mayor a menor y por nombre si empatan', () => {
    const rows = [row({ name: 'B', usedUnits: 3 }), row({ name: 'A', usedUnits: 3 }), row({ name: 'C', usedUnits: 9 }), row({ name: 'D' })];
    expect(topUsage(rows).map(r => r.name)).toEqual(['C', 'A', 'B']);
  });

  it('parados: usa la marca del servidor y, sin ella, stock > 0 sin salidas', () => {
    const marked = [row({ name: 'Sí', stock: 2, idle: true }), row({ name: 'No', stock: 5, idle: false })];
    expect(idleRows(report(marked, { countsInPeriod: 1 })).map(r => r.name)).toEqual(['Sí']);
    const plain = [row({ name: 'Parado', stock: 4 }), row({ name: 'Salió', stock: 4, usedUnits: 1 }), row({ name: 'Agotado' })];
    expect(idleRows(report(plain)).map(r => r.name)).toEqual(['Parado']);
  });

  it('parados: sin conteos en el periodo no hay lista (no se sabe si salió)', () => {
    expect(idleRows(report([row({ stock: 4, idle: true })], { countsInPeriod: 0 }))).toEqual([]);
  });

  it('se agotan seguido: 2 veces o 3 días en 0', () => {
    const rows = [
      row({ name: 'Dos veces', stockoutEvents: 2, stockoutDays: 1 }),
      row({ name: 'Tres días', stockoutEvents: 1, stockoutDays: 3 }),
      row({ name: 'Una vez', stockoutEvents: 1, stockoutDays: 2 }),
    ];
    expect(frequentStockoutRows(rows).map(r => r.name)).toEqual(['Tres días', 'Dos veces']);
    // El servidor manda: si dice que no, no.
    expect(frequentStockoutRows([row({ stockoutEvents: 5, frequentStockout: false })])).toEqual([]);
  });

  it('bajas con motivo: por unidades y con el detalle por motivo', () => {
    const rows = [row({ name: 'A', lossUnits: 1 }), row({ name: 'B', lossUnits: 4, lossByReason: { damaged: 1, expired: 3 } })];
    expect(lossRows(rows).map(r => r.name)).toEqual(['B', 'A']);
    expect(lossBreakdown(rows[1])).toBe('3 vencido · 1 roto o dañado');
    expect(lossBreakdown(rows[0])).toBeNull();
  });

  it('llegó durante el periodo según el día de la clínica', () => {
    expect(arrivedDuringPeriod(row({ stockAtStart: 0, firstMovementAt: '2026-11-10T15:00:00Z' }), '2026-11-01')).toBe(true);
    // 1/11 a las 03:00 UTC todavía es 31/10 en Trujillo.
    expect(arrivedDuringPeriod(row({ stockAtStart: 0, firstMovementAt: '2026-11-01T03:00:00Z' }), '2026-11-01')).toBe(false);
    expect(arrivedDuringPeriod(row({ stockAtStart: 3, firstMovementAt: '2026-11-10T15:00:00Z' }), '2026-11-01')).toBe(false);
  });
});

describe('calendario de conteos', () => {
  const day = (date: string, n = 0): CountDay => ({
    date,
    counts: Array.from({ length: n }, (_, i) => ({ id: `${date}-${i}`, createdAt: `${date}T15:00:00Z`, createdBy: { id: 'u', firstName: 'A', lastName: 'B' } })),
  });

  it('a lo más 93 días: los últimos del periodo', () => {
    expect(countCalendarRange('2026-11-01', '2026-11-29')).toEqual({ from: '2026-11-01', to: '2026-11-29', trimmed: false });
    const long = countCalendarRange('2026-01-01', '2026-11-29');
    expect(long.trimmed).toBe(true);
    expect(daysInRange(long.from, long.to)).toBe(93);
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('las semanas empiezan en lunes', () => {
    // 2026-11-25 es miércoles: dos huecos (lunes y martes).
    const cells = calendarCells([day('2026-11-25'), day('2026-11-26')]);
    expect(cells.slice(0, 3).map(c => c?.date ?? null)).toEqual([null, null, '2026-11-25']);
  });

  it('cuenta días con y sin conteo; hoy sin conteo todavía no cuenta', () => {
    const days = [day('2026-11-26', 1), day('2026-11-27'), day('2026-11-28', 2), day('2026-11-29')];
    expect(countDaysSummary(days, '2026-11-29')).toEqual({ withCount: 2, withoutCount: 1 });
  });
});

describe('movementLink', () => {
  const base = {
    id: 'm', productId: 'p', type: 'out', reason: 'adjustment', quantity: 2, stockAfter: 1, note: null,
    createdAt: '2026-11-28T15:00:00Z', createdBy: { id: 'u', firstName: 'A', lastName: 'B' },
    product: { id: 'p', name: 'P', brand: null, presentation: null },
  } as GlobalMovement;

  it('lleva a la compra, devolución o conteo que lo originó', () => {
    expect(movementLink({ ...base, purchaseItem: { purchaseId: 'c1' } })).toEqual({ to: '/inventory/purchases/c1', label: 'Ver compra' });
    expect(movementLink({ ...base, supplierReturnItem: { returnId: 'r1', reason: null, supplierReturn: { reason: 'expired' } } }))
      .toEqual({ to: '/inventory/returns/r1', label: 'Devolución: vencido o por vencer' });
    expect(movementLink({ ...base, stockCountItem: { countId: 'k1', lossQuantity: 1, lossReason: 'gift' } }))
      .toEqual({ to: '/inventory/counts/k1', label: 'Ver conteo · 1 de baja (regalo o muestra)' });
  });

  it('sin acceso a esa pestaña no hay vínculo', () => {
    expect(movementLink(base)).toBeNull();
  });
});
