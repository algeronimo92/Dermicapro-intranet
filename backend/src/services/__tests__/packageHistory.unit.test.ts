import { Prisma } from '@prisma/client';
import { groupByPackage, PackageEventRow, reasonText, toPackageEvent } from '../packageHistory.service';

/**
 * La historia de un paquete vendido tal como la pintan las pantallas: aquí se
 * comprueba que cada fila guardada se traduce bien (nombres, motivo, cifras).
 */

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const d = (value: number) => new Prisma.Decimal(value);

const row = (overrides: Partial<PackageEventRow> = {}): PackageEventRow => ({
  id: 'adj1',
  kind: 'package_change',
  serviceInstanceId: 'si1',
  paymentOrderId: 'po1',
  appointmentId: 'apt1',
  createdAt: new Date('2026-12-01T15:00:00Z'),
  totalSessionsBefore: 3,
  totalSessionsAfter: 1,
  finalPriceBefore: d(400),
  finalPriceAfter: d(180),
  orderTotalBefore: d(400),
  orderTotalAfter: d(180),
  attendedSessions: 0,
  unitPriceUsed: null,
  balanceDelta: d(220),
  reason: null,
  note: null,
  servicePackageBefore: { label: 'x3', sessions: 3 },
  servicePackageAfter: { label: 'x1', sessions: 1 },
  serviceInstance: { service: { name: 'Hollywood Peel' } },
  createdBy: { id: 'u1', firstName: 'Grecia', lastName: 'Ventas' },
  revertedBy: null,
  ...overrides,
});

describe('el motivo, en palabras', () => {
  it('en una conclusión el código se traduce y la nota va detrás', () => {
    expect(reasonText('early_conclusion', 'patient_declined', null)).toBe('El paciente no desea continuar');
    expect(reasonText('early_conclusion', 'other', 'Se muda a Lima')).toBe('Otro: Se muda a Lima');
  });

  it('en lo demás el motivo ya es texto', () => {
    expect(reasonText('conclusion_reversal', 'Clic equivocado', null)).toBe('Clic equivocado');
    expect(reasonText('package_change', 'Prefiere probar una sesión', null)).toBe('Prefiere probar una sesión');
  });

  it('sin motivo no inventa nada', () => {
    expect(reasonText('package_change', null, null)).toBeNull();
    expect(reasonText('early_conclusion', null, null)).toBeNull();
  });

  it('un código de conclusión desconocido se muestra tal cual', () => {
    expect(reasonText('early_conclusion', 'motivo_antiguo', null)).toBe('motivo_antiguo');
  });
});

describe('una fila guardada, lista para pintar', () => {
  it('cambio de paquete: de cuál a cuál, con cifras en números', () => {
    expect(toPackageEvent(row())).toEqual({
      id: 'adj1',
      kind: 'package_change',
      serviceInstanceId: 'si1',
      paymentOrderId: 'po1',
      appointmentId: 'apt1',
      serviceName: 'Hollywood Peel',
      date: new Date('2026-12-01T15:00:00Z'),
      createdBy: { id: 'u1', firstName: 'Grecia', lastName: 'Ventas' },
      packageBefore: { label: 'x3', sessions: 3 },
      packageAfter: { label: 'x1', sessions: 1 },
      finalPriceBefore: 400,
      finalPriceAfter: 180,
      orderTotalBefore: 400,
      orderTotalAfter: 180,
      attendedSessions: 0,
      unitPriceUsed: null,
      balanceDelta: 220,
      reasonText: null,
      reverted: false,
    });
  });

  it('las sesiones son las que tenía el paquete vendido, no las del catálogo de hoy', () => {
    const event = toPackageEvent(row({ servicePackageBefore: { label: 'x3', sessions: 4 } }));
    expect(event.packageBefore).toEqual({ label: 'x3', sessions: 3 });
  });

  it('sin orden de pago los totales van vacíos', () => {
    const event = toPackageEvent(row({ paymentOrderId: null, orderTotalBefore: null, orderTotalAfter: null, balanceDelta: d(0) }));
    expect(event).toMatchObject({ paymentOrderId: null, orderTotalBefore: null, orderTotalAfter: null, balanceDelta: 0 });
  });

  it('una conclusión deshecha queda marcada', () => {
    const event = toPackageEvent(row({
      kind: 'early_conclusion', attendedSessions: 1, unitPriceUsed: d(180), reason: 'adverse_reaction', revertedBy: { id: 'adj2' },
    }));
    expect(event).toMatchObject({
      kind: 'early_conclusion', attendedSessions: 1, unitPriceUsed: 180, reasonText: 'Reacción al tratamiento', reverted: true,
    });
  });
});

describe('repartida por paquete', () => {
  it('cada paquete recibe sus entradas en el mismo orden', () => {
    const events = [
      toPackageEvent(row({ id: 'a', serviceInstanceId: 'si1' })),
      toPackageEvent(row({ id: 'b', serviceInstanceId: 'si2' })),
      toPackageEvent(row({ id: 'c', serviceInstanceId: 'si1' })),
    ];
    const grouped = groupByPackage(events);
    expect(grouped.get('si1')!.map((e) => e.id)).toEqual(['a', 'c']);
    expect(grouped.get('si2')!.map((e) => e.id)).toEqual(['b']);
    expect(grouped.get('si3')).toBeUndefined();
  });
});
