import { AppError } from '../../middlewares/errorHandler';
import {
  assertCanRemove,
  assertCanSchedule,
  assertSessionNumbersFit,
  isOccupyingStatus,
  PackageSchedule,
  parseSessionNumber,
} from '../appointmentSessions.service';

/**
 * Las reglas de las sesiones de una cita, sin base de datos: qué números caben
 * en un paquete y qué tratamientos se pueden quitar. Lo que depende de bloqueos
 * y de lo que hay guardado se prueba en
 * __integration__/appointmentSessions.integration.test.ts.
 */

jest.mock('../commission.service', () => ({ BINDING_COMMISSIONS: {}, lockPackageCommissions: jest.fn() }));

/** Lo que lanza, para comprobar código y mensaje a la vez. */
function rejection(fn: () => void): { status: number; message: string } | null {
  try {
    fn();
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { status: error.statusCode, message: error.message };
  }
}

/** Un x3 del paciente pat1, con las sesiones ocupadas que se indiquen. */
const x3 = (overrides: Partial<PackageSchedule> = {}): PackageSchedule => ({
  id: 'si1',
  patientId: 'pat1',
  serviceId: 'svc1',
  label: 'Hollywood Peel x3',
  totalSessions: 3,
  concludedAt: null,
  paymentOrderId: null,
  hasCommission: false,
  occupied: [],
  ...overrides,
});

const session = (id: string, sessionNumber: number | null, attended = false, appointmentId = `apt-${id}`) =>
  ({ id, appointmentId, sessionNumber, attended });

const schedules = (...list: PackageSchedule[]) => new Map(list.map((s) => [s.id, s]));

describe('sesión ocupada', () => {
  it.each(['reserved', 'in_progress', 'attended'])('una cita «%s» ocupa su número de sesión', (status) => {
    expect(isOccupyingStatus(status)).toBe(true);
  });

  it.each(['no_show', 'cancelled'])('una cita «%s» lo libera', (status) => {
    expect(isOccupyingStatus(status)).toBe(false);
  });
});

describe('parseSessionNumber', () => {
  it.each([[1, 1], ['2', 2], [12, 12]])('acepta %p', (value, expected) => {
    expect(parseSessionNumber(value)).toBe(expected);
  });

  it.each([0, -1, 1.5, '1.5', 'dos', '', null, undefined, NaN, {}, true])('rechaza %p', (value) => {
    expect(rejection(() => parseSessionNumber(value))).toEqual({ status: 400, message: 'Número de sesión inválido' });
  });
});

describe('assertSessionNumbersFit', () => {
  const slots = (occupied: (number | null)[] = []) => ({ label: 'Hollywood Peel x3', totalSessions: 3, occupied });

  it('acepta los números libres del paquete', () => {
    expect(rejection(() => assertSessionNumbersFit(slots([1]), [2, 3]))).toBeNull();
  });

  it('no existe la sesión 4 de un paquete de 3', () => {
    expect(rejection(() => assertSessionNumbersFit(slots(), [4]))).toEqual({
      status: 400,
      message: '«Hollywood Peel x3» es de 3 sesiones: no se puede agendar la sesión 4',
    });
  });

  it('habla en singular de un paquete de una sesión', () => {
    const one = { label: 'Limpieza facial', totalSessions: 1, occupied: [] };
    expect(rejection(() => assertSessionNumbersFit(one, [2]))?.message).toBe(
      '«Limpieza facial» es de 1 sesión: no se puede agendar la sesión 2',
    );
  });

  it('no agenda una sesión que ya está ocupada en otra cita', () => {
    expect(rejection(() => assertSessionNumbersFit(slots([1, 2]), [2]))).toEqual({
      status: 409,
      message: 'La sesión 2 de «Hollywood Peel x3» ya está agendada o realizada en otra cita',
    });
  });

  it('no agenda dos veces la misma sesión en la misma cita', () => {
    expect(rejection(() => assertSessionNumbersFit(slots(), [2, 2]))).toEqual({
      status: 400,
      message: 'La sesión 2 de «Hollywood Peel x3» está repetida en esta cita',
    });
  });

  it('un paquete viejo con números repetidos o sin número sigue aceptando los libres', () => {
    expect(rejection(() => assertSessionNumbersFit(slots([1, 1, null]), [2]))).toBeNull();
  });
});

describe('assertCanSchedule: sesiones nuevas sobre un paquete que el paciente ya tiene', () => {
  const ask = (schedule: PackageSchedule | null, numbers: number[], patientId = 'pat1', removed: string[] = []) =>
    rejection(() =>
      assertCanSchedule(
        schedule ? schedules(schedule) : new Map(),
        patientId,
        numbers.map((sessionNumber) => ({ serviceInstanceId: 'si1', sessionNumber })),
        new Set(removed),
      ),
    );

  it('acepta la siguiente sesión libre', () => {
    expect(ask(x3({ occupied: [session('s1', 1, true)] }), [2])).toBeNull();
  });

  it('el paquete tiene que existir', () => {
    expect(ask(null, [1])).toEqual({ status: 404, message: 'Tratamiento no encontrado' });
  });

  it('el paquete tiene que ser del paciente de la cita', () => {
    expect(ask(x3(), [1], 'otro-paciente')).toEqual({ status: 400, message: 'El tratamiento no es de este paciente' });
  });

  it('un tratamiento concluido ya no recibe sesiones', () => {
    expect(ask(x3({ concludedAt: new Date() }), [2])).toEqual({
      status: 409,
      message: '«Hollywood Peel x3» ya fue concluido: no recibe más sesiones. Si fue un error, administración puede deshacer la conclusión',
    });
  });

  it('una sesión que la misma edición quita deja libre su número', () => {
    const schedule = x3({ occupied: [session('s1', 1, true), session('s2', 2)] });
    expect(ask(schedule, [2])?.status).toBe(409);
    expect(ask(schedule, [2], 'pat1', ['s2'])).toBeNull();
  });

  it('dos sesiones nuevas del mismo paquete no pueden llevar el mismo número', () => {
    expect(ask(x3(), [1, 1])?.message).toMatch(/repetida/);
  });
});

describe('assertCanRemove: quitar tratamientos de una cita', () => {
  const remove = (
    schedule: PackageSchedule,
    removedIds: string[],
    extra: { added?: number[]; newPackageServiceIds?: string[] } = {},
  ) =>
    rejection(() =>
      assertCanRemove(schedules(schedule), {
        removed: removedIds.map((id) => ({ id, serviceInstanceId: schedule.id })),
        added: (extra.added ?? []).map((sessionNumber) => ({ serviceInstanceId: schedule.id, sessionNumber })),
        newPackageServiceIds: extra.newPackageServiceIds ?? [],
      }),
    );

  it('un paquete recién vendido, sin orden ni comisión, se puede quitar', () => {
    expect(remove(x3({ occupied: [session('s1', 1)] }), ['s1'])).toBeNull();
  });

  it('no deja sin sesiones a un paquete que ya tiene orden de pago', () => {
    const result = remove(x3({ paymentOrderId: 'po1', occupied: [session('s1', 1)] }), ['s1']);
    expect(result?.status).toBe(409);
    expect(result?.message).toMatch(/No se puede quitar «Hollywood Peel x3» de la cita/);
    expect(result?.message).toMatch(/cambie la fecha de la cita/);
  });

  it('no deja sin sesiones a un paquete que ya tiene comisión', () => {
    expect(remove(x3({ hasCommission: true, occupied: [session('s1', 1)] }), ['s1'])?.status).toBe(409);
  });

  it('con otra sesión del paquete agendada, la de esta cita sí se puede quitar', () => {
    const schedule = x3({ paymentOrderId: 'po1', occupied: [session('s1', 1, true), session('s2', 2)] });
    expect(remove(schedule, ['s2'])).toBeNull();
  });

  it('cambiar el número de la sesión (quitar una y agregar otra del mismo paquete) se permite', () => {
    const schedule = x3({ paymentOrderId: 'po1', occupied: [session('s1', 1)] });
    expect(remove(schedule, ['s1'], { added: [2] })).toBeNull();
  });

  it('las sesiones de una cita «no asistió» ya no ocupaban nada: quitarlas no deja nada peor', () => {
    // La cita editada no ocupa, así que su sesión no figura entre las ocupadas.
    expect(remove(x3({ paymentOrderId: 'po1', hasCommission: true, occupied: [] }), ['s9'])).toBeNull();
  });

  describe('después de la primera sesión no se cambia de paquete desde «Editar cita»', () => {
    const started = x3({ paymentOrderId: 'po1', occupied: [session('s1', 1, true), session('s2', 2)] });

    it('se rechaza quitar la sesión y vender en la misma edición otro paquete del mismo servicio', () => {
      const result = remove(started, ['s2'], { newPackageServiceIds: ['svc1'] });
      expect(result?.status).toBe(409);
      expect(result?.message).toMatch(/no se puede cambiar por otro paquete desde «Editar cita»/);
    });

    it('vender un paquete de otro servicio en la misma edición no tiene nada de malo', () => {
      expect(remove(started, ['s2'], { newPackageServiceIds: ['svc2'] })).toBeNull();
    });

    it('también cuenta como empezado el paquete que ya tiene comisión', () => {
      const withCommission = x3({ hasCommission: true, occupied: [session('s1', 1), session('s2', 2)] });
      expect(remove(withCommission, ['s2'], { newPackageServiceIds: ['svc1'] })?.status).toBe(409);
    });

    it('antes de la primera sesión sí se puede cambiar por otro (paquete sin orden ni comisión)', () => {
      expect(remove(x3({ occupied: [session('s1', 1)] }), ['s1'], { newPackageServiceIds: ['svc1'] })).toBeNull();
    });
  });
});
