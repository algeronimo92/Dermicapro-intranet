import type { PackageEvent } from '../../types';
import { packageEventAuthor, packageEventLines, packageEventTitle, packageName } from '../packageEvents';

/**
 * Cómo se cuenta en pantalla lo que le pasó a un paquete vendido. Las cifras
 * vienen del servidor; aquí se comprueba que se explican bien.
 */

const event = (overrides: Partial<PackageEvent> = {}): PackageEvent => ({
  id: 'adj1',
  kind: 'package_change',
  serviceInstanceId: 'si1',
  paymentOrderId: 'po1',
  appointmentId: 'apt1',
  serviceName: 'Hollywood Peel',
  date: '2026-12-01T15:00:00.000Z',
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
  ...overrides,
});

describe('el nombre de un paquete', () => {
  it('con etiqueta y sin ella', () => {
    expect(packageName({ label: 'x3', sessions: 3 })).toBe('x3 · 3 sesiones');
    expect(packageName({ label: null, sessions: 1 })).toBe('1 sesión');
  });
});

describe('cambio de paquete', () => {
  it('con devolución: de cuál a cuál, precio, orden y saldo', () => {
    expect(packageEventTitle(event())).toBe('Cambio de paquete');
    expect(packageEventLines(event())).toEqual([
      'De x3 · 3 sesiones a x1 · 1 sesión',
      'Precio: S/. 400.00 → S/. 180.00',
      'Total de la orden de pago: S/. 400.00 → S/. 180.00',
      'Pasó a saldo a favor: S/. 220.00',
    ]);
  });

  it('a un paquete más caro: sube la orden y dice que no movió el saldo', () => {
    expect(packageEventLines(event({
      packageBefore: { label: 'x1', sessions: 1 }, packageAfter: { label: 'x3', sessions: 3 },
      finalPriceBefore: 180, finalPriceAfter: 400, orderTotalBefore: 180, orderTotalAfter: 400, balanceDelta: 0,
    }))).toEqual([
      'De x1 · 1 sesión a x3 · 3 sesiones',
      'Precio: S/. 180.00 → S/. 400.00',
      'Total de la orden de pago: S/. 180.00 → S/. 400.00',
      'No movió el saldo a favor',
    ]);
  });

  it('sin orden de pago no habla de la orden', () => {
    expect(packageEventLines(event({ paymentOrderId: null, orderTotalBefore: null, orderTotalAfter: null, balanceDelta: 0 }))).toEqual([
      'De x3 · 3 sesiones a x1 · 1 sesión',
      'Precio: S/. 400.00 → S/. 180.00',
      'No movió el saldo a favor',
    ]);
  });
});

describe('conclusión', () => {
  const conclusion = (overrides: Partial<PackageEvent> = {}) => event({
    kind: 'early_conclusion',
    packageBefore: { label: 'x3', sessions: 3 }, packageAfter: { label: 'x3', sessions: 3 },
    attendedSessions: 1, unitPriceUsed: 180,
    finalPriceBefore: 400, finalPriceAfter: 180, orderTotalBefore: 400, orderTotalAfter: 180, balanceDelta: 20,
    ...overrides,
  });

  it('dice de dónde sale lo que se cobra: sesiones × precio por sesión', () => {
    expect(packageEventTitle(conclusion())).toBe('Tratamiento concluido');
    expect(packageEventLines(conclusion())).toEqual([
      'Realizadas 1 de 3 sesiones',
      'Se cobra lo realizado: 1 sesión × S/. 180.00 = S/. 180.00',
      'Precio: S/. 400.00 → S/. 180.00',
      'Total de la orden de pago: S/. 400.00 → S/. 180.00',
      'Pasó a saldo a favor: S/. 20.00',
    ]);
  });

  it('si lo realizado vale más que el paquete, el precio no sube y lo dice', () => {
    expect(packageEventLines(conclusion({
      attendedSessions: 3, finalPriceAfter: 400, orderTotalAfter: 400, balanceDelta: 0,
    }))).toEqual([
      'Realizadas 3 de 3 sesiones',
      'Se cobra lo realizado: 3 sesiones × S/. 180.00 = S/. 540.00, con tope en el precio del paquete (S/. 400.00)',
      'Precio: S/. 400.00 (no cambió)',
      'No movió el saldo a favor',
    ]);
  });

  it('sin sesiones realizadas no se cobra nada', () => {
    expect(packageEventLines(conclusion({
      attendedSessions: 0, finalPriceAfter: 0, orderTotalAfter: 0, balanceDelta: 200,
    }))).toEqual([
      'Realizadas 0 de 3 sesiones',
      'Sin sesiones realizadas: no se cobra nada',
      'Precio: S/. 400.00 → S/. 0.00',
      'Total de la orden de pago: S/. 400.00 → S/. 0.00',
      'Pasó a saldo a favor: S/. 200.00',
    ]);
  });

  it('una conclusión que luego se deshizo lo dice en el título', () => {
    expect(packageEventTitle(conclusion({ reverted: true }))).toBe('Tratamiento concluido (se deshizo después)');
    expect(packageEventLines(conclusion({ reverted: true }))[1]).toBe('Se cobraba lo realizado: 1 sesión × S/. 180.00 = S/. 180.00');
  });
});

describe('conclusión deshecha', () => {
  it('precio restablecido y lo que se descontó del saldo', () => {
    const reversal = event({
      kind: 'conclusion_reversal', finalPriceBefore: 180, finalPriceAfter: 400,
      orderTotalBefore: 180, orderTotalAfter: 400, balanceDelta: -20, reasonText: 'Clic equivocado',
    });
    expect(packageEventTitle(reversal)).toBe('Conclusión deshecha');
    expect(packageEventLines(reversal)).toEqual([
      'Precio restablecido: S/. 180.00 → S/. 400.00',
      'Total de la orden de pago: S/. 180.00 → S/. 400.00',
      'Se descontó del saldo a favor: S/. 20.00',
    ]);
  });
});

describe('quién lo hizo', () => {
  it('nombre completo, o nada si no se sabe', () => {
    expect(packageEventAuthor(event())).toBe('Grecia Ventas');
    expect(packageEventAuthor(event({ createdBy: null }))).toBeNull();
  });
});
