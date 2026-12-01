import { nextFreeSessionNumber, occupiedSessionNumbers, occupiedSessions } from '../sessionOccupancy';
import { packageSimulator } from '../packageSimulation';

/**
 * Qué sesiones de un paquete ocupan un número al agendar. Es la misma regla que
 * aplica el servidor al guardar la cita: reservada, en atención y atendida
 * ocupan; «no asistió» y cancelada liberan.
 */

const session = (sessionNumber: number | null, status: string) => ({ sessionNumber, appointment: { status } });

describe('sesiones ocupadas de un paquete', () => {
  it('ocupan las de citas reservadas, en atención y atendidas', () => {
    const sessions = [session(1, 'attended'), session(2, 'in_progress'), session(3, 'reserved')];
    expect([...occupiedSessionNumbers(sessions)]).toEqual([1, 2, 3]);
  });

  it('las de citas «no asistió» y canceladas liberan su número', () => {
    const sessions = [session(1, 'attended'), session(2, 'no_show'), session(3, 'cancelled')];
    expect([...occupiedSessionNumbers(sessions)]).toEqual([1]);
    expect(occupiedSessions(sessions)).toHaveLength(1);
  });

  it('ignora las sesiones viejas sin número y aguanta que no haya lista', () => {
    expect([...occupiedSessionNumbers([session(null, 'attended'), session(2, 'reserved')])]).toEqual([2]);
    expect(occupiedSessionNumbers(undefined).size).toBe(0);
  });
});

describe('siguiente sesión libre', () => {
  it('es la 1 si no hay ninguna ocupada', () => {
    expect(nextFreeSessionNumber(new Set())).toBe(1);
  });

  it('rellena el hueco que dejó una inasistencia', () => {
    // 1 hecha, 2 «no asistió», 3 reservada: toca reagendar la 2.
    const occupied = occupiedSessionNumbers([session(1, 'attended'), session(2, 'no_show'), session(3, 'reserved')]);
    expect(nextFreeSessionNumber(occupied)).toBe(2);
  });
});

describe('simulación de paquetes al agendar', () => {
  const x3 = { id: 'pkg-x3', name: 'Hollywood Peel', price: 400, sessions: 3 };
  const order = (statuses: string[]) => ({
    id: 'si1',
    totalSessions: 3,
    servicePackageId: 'pkg-x3',
    createdAt: '2026-11-01T10:00:00.000Z',
    appointmentServices: statuses.map((status, index) => ({ id: `s${index + 1}`, sessionNumber: index + 1, appointment: { status } })),
  });
  const simulate = (statuses: string[]) =>
    packageSimulator.simulatePackages([{ servicePackageId: 'pkg-x3', orderId: 'si1' }], [x3], [order(statuses)] as never, false)[0];

  it('tras una inasistencia propone el mismo número de sesión, no el siguiente', () => {
    const group = simulate(['attended', 'no_show']);
    expect(group.sessions[0].calculatedSessionNumber).toBe(2);
  });

  it('la sesión de la inasistencia no cuenta como agendada', () => {
    const group = simulate(['attended', 'no_show']);
    expect(group.scheduledElsewhere).toBe(1);
    expect(group.isComplete).toBe(false);
  });

  it('con las tres ocupadas el paquete está completo', () => {
    expect(simulate(['attended', 'attended']).isComplete).toBe(true); // 2 ocupadas + la que se agenda
    expect(simulate(['attended', 'cancelled']).isComplete).toBe(false);
  });
});
