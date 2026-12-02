import type { AppointmentInterest } from '../../types';
import {
  cameForDone,
  doneTreatments,
  joinNames,
  SessionLike,
  summarizeVisit,
  treatmentName,
  visitSentence,
  visitSentenceText,
} from '../appointmentInterest';

/**
 * «Vino por / se hizo». Qué se separó (servicio de interés) y qué se vendió en
 * cabina (`saleOrigin`) lo marca el servidor; aquí sólo se comprueba el texto.
 */

const interest = (
  service: string,
  serviceInstanceId: string | null,
  pkg: { label?: string | null; sessions?: number } = {},
): AppointmentInterest => ({
  id: `interest-${service}`,
  serviceInstanceId,
  price: 500,
  source: 'booking',
  service: { id: `svc-${service}`, name: service },
  servicePackage: { id: `pkg-${service}`, label: pkg.label ?? null, sessions: pkg.sessions ?? 1 },
  seller: { id: 'seller-1', firstName: 'Grecia', lastName: 'Ventas' },
});

const session = (
  id: string,
  service: string,
  saleOrigin: 'booking' | 'upsell',
  pkg: { label?: string | null; sessions?: number; finalPrice?: number | string } = {},
): SessionLike => ({
  serviceInstanceId: id,
  serviceInstance: {
    id,
    saleOrigin,
    finalPrice: pkg.finalPrice ?? 800,
    service: { id: `svc-${service}`, name: service },
    servicePackage: { id: `pkg-${id}`, label: pkg.label ?? null, sessions: pkg.sessions ?? 1 },
  },
});

describe('doneTreatments', () => {
  it('deja un tratamiento por paquete aunque la cita tenga dos sesiones suyas', () => {
    const done = doneTreatments([session('si-1', 'HIFU', 'booking'), session('si-1', 'HIFU', 'booking')]);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ serviceInstanceId: 'si-1', saleOrigin: 'booking', price: 800 });
  });

  it('lee el precio aunque llegue como texto decimal y deja null si no viene', () => {
    expect(doneTreatments([session('si-1', 'HIFU', 'booking', { finalPrice: '650.50' })])[0].price).toBe(650.5);
    const withoutPrice: SessionLike = {
      serviceInstance: {
        id: 'si-2',
        service: { id: 's', name: 'Botox' },
        servicePackage: { id: 'p', sessions: 1 },
      },
    };
    expect(doneTreatments([withoutPrice])[0]).toMatchObject({ price: null, saleOrigin: null });
  });

  it('ignora sesiones sin servicio o sin paquete, y acepta que no haya lista', () => {
    expect(doneTreatments([{ serviceInstanceId: 'x', serviceInstance: { id: 'x' } }])).toEqual([]);
    expect(doneTreatments(undefined)).toEqual([]);
  });
});

describe('nombres', () => {
  it('pone el paquete entre paréntesis', () => {
    expect(treatmentName(interest('HIFU', 'si-1'))).toBe('HIFU (1 sesión)');
    expect(treatmentName(interest('HIFU', 'si-1', { label: 'x3', sessions: 3 }))).toBe('HIFU (x3 · 3 sesiones)');
  });

  it('une con comas e «y», sin repetir', () => {
    expect(joinNames([])).toBe('');
    expect(joinNames(['HIFU'])).toBe('HIFU');
    expect(joinNames(['HIFU', 'Botox'])).toBe('HIFU y Botox');
    expect(joinNames(['HIFU', 'Botox', 'HIFU', 'Láser'])).toBe('HIFU, Botox y Láser');
  });
});

describe('summarizeVisit y visitSentence', () => {
  it('sin servicio de interés anotado no inventa un «vino por»', () => {
    const summary = summarizeVisit(undefined, doneTreatments([session('si-1', 'HIFU', 'booking')]));
    expect(visitSentence(summary)).toBeNull();
    expect(visitSentenceText(summary)).toBeNull();
  });

  it('vino por lo mismo que tiene la cita: una línea, sin cambio', () => {
    const summary = summarizeVisit([interest('HIFU', 'si-1')], doneTreatments([session('si-1', 'HIFU', 'booking')]));
    expect(summary.unchanged).toBe(true);
    expect(visitSentence(summary)).toEqual({ cameFor: 'Vino por HIFU (1 sesión)', change: null });
    expect(visitSentenceText(summary)).toBe('Vino por HIFU (1 sesión)');
  });

  it('el interés ya no está y hay una venta en cabina: se cambió', () => {
    const summary = summarizeVisit(
      [interest('HIFU', null)],
      doneTreatments([session('si-2', 'Bioestimulador', 'upsell')]),
    );
    expect(summary.dropped).toHaveLength(1);
    expect(summary.upsells).toHaveLength(1);
    expect(visitSentenceText(summary)).toBe(
      'Vino por HIFU (1 sesión) · en cabina se cambió por Bioestimulador (1 sesión)',
    );
  });

  it('cuenta como quitado el interés cuyo paquete existe pero ya no está en esta cita', () => {
    const summary = summarizeVisit(
      [interest('HIFU', 'si-otra-cita')],
      doneTreatments([session('si-2', 'Bioestimulador', 'upsell')]),
    );
    expect(summary.dropped.map((i) => i.service.name)).toEqual(['HIFU']);
  });

  it('el interés sigue y además se vendió algo en cabina: se agregó', () => {
    const summary = summarizeVisit(
      [interest('HIFU', 'si-1')],
      doneTreatments([session('si-1', 'HIFU', 'booking'), session('si-2', 'Botox', 'upsell')]),
    );
    expect(visitSentence(summary)?.change).toBe('en cabina se agregó Botox (1 sesión)');
  });

  it('con varios intereses dice cuál se cambió', () => {
    const summary = summarizeVisit(
      [interest('HIFU', null), interest('Limpieza', 'si-3')],
      doneTreatments([session('si-3', 'Limpieza', 'booking'), session('si-2', 'Bioestimulador', 'upsell')]),
    );
    expect(visitSentence(summary)).toEqual({
      cameFor: 'Vino por HIFU (1 sesión) y Limpieza (1 sesión)',
      change: 'en cabina HIFU se cambió por Bioestimulador (1 sesión)',
    });
  });

  it('el interés se quitó y no hay venta en cabina: sólo dice que ya no está', () => {
    const one = summarizeVisit([interest('HIFU', null)], doneTreatments([session('si-3', 'Limpieza', 'booking')]));
    expect(visitSentence(one)?.change).toBe('HIFU ya no está en la cita');
    const two = summarizeVisit([interest('HIFU', null), interest('Botox', null)], []);
    expect(visitSentence(two)?.change).toBe('HIFU y Botox ya no están en la cita');
  });
});

describe('cameForDone (tablas)', () => {
  it('usa sólo los nombres de servicio', () => {
    const summary = summarizeVisit(
      [interest('HIFU', null, { label: 'x3', sessions: 3 })],
      doneTreatments([session('si-2', 'Bioestimulador', 'upsell')]),
    );
    expect(cameForDone(summary)).toEqual({ cameFor: 'HIFU', done: 'Bioestimulador', same: false });
  });

  it('marca cuando vino por lo mismo que se hizo', () => {
    const summary = summarizeVisit([interest('HIFU', 'si-1')], doneTreatments([session('si-1', 'HIFU', 'booking')]));
    expect(cameForDone(summary)).toEqual({ cameFor: 'HIFU', done: 'HIFU', same: true });
  });

  it('si cambió de paquete dentro del mismo servicio, agrega el paquete para que se note', () => {
    const summary = summarizeVisit(
      [interest('HIFU', null)],
      doneTreatments([session('si-2', 'HIFU', 'upsell', { label: 'x3', sessions: 3 })]),
    );
    expect(cameForDone(summary)).toEqual({
      cameFor: 'HIFU (1 sesión)',
      done: 'HIFU (x3 · 3 sesiones)',
      same: false,
    });
  });

  it('sin interés anotado o sin tratamientos deja el lado vacío en null', () => {
    expect(cameForDone(summarizeVisit([], doneTreatments([session('si-1', 'HIFU', 'booking')])))).toEqual({
      cameFor: null, done: 'HIFU', same: false,
    });
    expect(cameForDone(summarizeVisit([], []))).toEqual({ cameFor: null, done: null, same: false });
  });
});
