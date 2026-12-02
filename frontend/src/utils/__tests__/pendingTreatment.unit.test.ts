import {
  canConcludeTreatments,
  packageFacts,
  packageName,
  pendingTreatmentFacts,
  pendingTreatmentProgress,
  pendingTreatmentReason as reasonWithLocaleDots,
  seesCommissionNote,
  stopTreatmentLabel,
  treatmentStoppedText,
  withoutAppointmentQuestion,
} from '../pendingTreatment';

/**
 * Por qué un tratamiento sigue en «Sesiones pendientes» y la pregunta que se
 * hace cuando una cancelación lo deja sin cita. Sólo textos: los hechos vienen
 * del servidor.
 */

const NOW = new Date(2026, 11, 2, 10, 0);

// Según el motor, el mes abreviado sale «dic» o «dic.»: aquí da igual.
const pendingTreatmentReason = (...args: Parameters<typeof reasonWithLocaleDots>) =>
  reasonWithLocaleDots(...args).replace(/\b([a-z]{3,4})\./g, '$1');
const at = (month: number, day: number) => new Date(2026, month - 1, day, 15, 0).toISOString();

const session = (sessionNumber: number | null, status: string, scheduledDate: string) => ({
  sessionNumber,
  appointment: { status, scheduledDate },
});

const x3 = (appointmentServices: ReturnType<typeof session>[] | undefined) => ({
  totalSessions: 3,
  createdAt: at(11, 30),
  appointmentServices,
});

describe('por qué el tratamiento sigue pendiente', () => {
  it('sin ninguna cita (la cancelada no llega del servidor): dice cuándo se vendió', () => {
    expect(pendingTreatmentReason(x3([]), NOW)).toBe('Sin cita agendada · se vendió el 30 nov');
    expect(pendingTreatmentReason(x3(undefined), NOW)).toBe('Sin cita agendada · se vendió el 30 nov');
    expect(pendingTreatmentReason({ totalSessions: 3 }, NOW)).toBe('Sin cita agendada');
  });

  it('faltó y esa sesión no tiene nueva fecha', () => {
    const order = x3([session(1, 'attended', at(11, 20)), session(2, 'no_show', at(11, 28))]);
    expect(pendingTreatmentReason(order, NOW)).toBe('Faltó a su cita del 28 nov y no tiene nueva fecha');
  });

  it('una falta ya reagendada no cuenta: manda la cita que tiene', () => {
    const order = x3([session(1, 'no_show', at(11, 28)), session(1, 'reserved', at(12, 5))]);
    expect(pendingTreatmentFacts(order).missedDate).toBeNull();
    expect(pendingTreatmentReason(order, NOW)).toBe('Tiene cita el 5 dic');
  });

  it('una cita cancelada sin nueva fecha dice para cuándo era y cuándo se canceló', () => {
    const order = { ...x3([]), lastCancelledAppointment: { scheduledDate: at(12, 7), cancelledAt: at(12, 1) } };
    expect(pendingTreatmentReason(order, NOW)).toBe('Sin cita agendada · su cita del 7 dic se canceló el 1 dic');
  });

  it('una cancelación hecha antes de su última sesión hecha ya es historia (aunque la cita fuera para después)', () => {
    const order = {
      ...x3([session(1, 'attended', at(12, 1))]),
      lastCancelledAppointment: { scheduledDate: at(12, 20), cancelledAt: at(11, 29) },
    };
    expect(pendingTreatmentReason(order, NOW)).toBe('Sin cita agendada · su última sesión fue el 1 dic');
  });

  it('una cita agendada de un día que ya pasó no es «tiene cita»: quedó sin marcar', () => {
    expect(pendingTreatmentReason(x3([session(1, 'reserved', at(11, 27))]), NOW))
      .toBe('Su cita del 27 nov quedó sin marcar: no se registró si vino');
    expect(pendingTreatmentReason(x3([session(1, 'reserved', at(11, 20)), session(2, 'reserved', at(11, 27))]), NOW))
      .toBe('2 citas pasadas sin marcar si vino · la última, el 27 nov');
    // Si además tiene una próxima, manda la próxima.
    expect(pendingTreatmentReason(x3([session(1, 'reserved', at(11, 27)), session(2, 'reserved', at(12, 9))]), NOW))
      .toBe('Tiene cita el 9 dic');
    // La de hoy, aunque su hora ya pasó, sigue siendo «tiene cita».
    expect(pendingTreatmentReason(x3([session(1, 'reserved', new Date(2026, 11, 2, 8, 0).toISOString())]), NOW))
      .toBe('Tiene cita el 2 dic');
  });

  it('con varias citas agendadas dice cuántas y la más próxima', () => {
    const order = x3([session(2, 'reserved', at(12, 12)), session(1, 'in_progress', at(12, 2))]);
    expect(pendingTreatmentReason(order, NOW)).toBe('Tiene 2 citas agendadas · la próxima, el 2 dic');
  });

  it('una cancelación antigua que sí llega: dice de qué cita', () => {
    expect(pendingTreatmentReason(x3([session(1, 'cancelled', at(12, 1))]), NOW))
      .toBe('Sin cita agendada · su cita del 1 dic se canceló');
  });

  it('con sesiones hechas y sin cita: dice cuándo fue la última', () => {
    const order = x3([session(1, 'attended', at(10, 3)), session(2, 'attended', at(11, 14))]);
    expect(pendingTreatmentReason(order, NOW)).toBe('Sin cita agendada · su última sesión fue el 14 nov');
  });

  it('una fecha de otro año lleva el año', () => {
    const order = { totalSessions: 3, createdAt: new Date(2025, 5, 9, 12).toISOString(), appointmentServices: [] };
    expect(pendingTreatmentReason(order, NOW)).toContain('2025');
  });
});

describe('sesiones hechas y por hacer', () => {
  it('cuenta sólo las atendidas como hechas', () => {
    const order = x3([session(1, 'attended', at(11, 20)), session(2, 'reserved', at(12, 5))]);
    expect(pendingTreatmentFacts(order)).toMatchObject({ attended: 1, scheduled: 1, toDo: 2, total: 3 });
    expect(pendingTreatmentProgress(order)).toBe('Sesiones hechas: 1 de 3 · 2 por hacer');
    expect(pendingTreatmentProgress(x3([]))).toBe('Sesiones hechas: 0 de 3 · 3 por hacer');
  });
});

describe('acción para sacar el tratamiento', () => {
  it('sin sesiones hechas se cancela; con alguna, se concluye', () => {
    expect(stopTreatmentLabel(0)).toBe('Ya no lo quiere');
    expect(stopTreatmentLabel(1)).toBe('Concluir tratamiento');
  });

  it('pueden concluir administración, ventas, médicos y asistentes', () => {
    expect(['admin', 'sales', 'medical_staff', 'assistant'].every(canConcludeTreatments)).toBe(true);
    expect(['accountant', 'inventory', undefined, null, ''].some(canConcludeTreatments)).toBe(false);
  });

  it('la comisión sólo la ven administración y ventas', () => {
    expect(seesCommissionNote('admin')).toBe(true);
    expect(seesCommissionNote('sales')).toBe(true);
    expect(seesCommissionNote('assistant')).toBe(false);
  });
});

describe('pregunta al cancelar una cita', () => {
  const peel = { id: 'a', serviceName: 'Hollywood Peel', packageLabel: 'x3', totalSessions: 3, finalPrice: 400 };
  const hifu = { id: 'b', serviceName: 'HIFU', packageLabel: null, totalSessions: 1, finalPrice: 1200.5 };

  it('nombra el tratamiento con su paquete', () => {
    expect(packageName(peel)).toBe('Hollywood Peel (x3)');
    expect(packageName(hifu)).toBe('HIFU');
    expect(packageFacts(peel)).toBe('3 sesiones · S/ 400.00');
    expect(packageFacts(hifu)).toBe('1 sesión · S/ 1,200.50');
  });

  it('uno solo: pregunta por él; varios: una sola pregunta para todos', () => {
    expect(withoutAppointmentQuestion([peel]))
      .toBe('Hollywood Peel (x3) quedó sin cita. ¿El paciente va a reagendar o ya no quiere el tratamiento?');
    expect(withoutAppointmentQuestion([peel, hifu]))
      .toBe('2 tratamientos quedaron sin cita. Para cada uno: ¿el paciente va a reagendar o ya no lo quiere?');
  });

  it('avisa qué pasó y, si hubo, cuánto se sumó a su saldo a favor', () => {
    expect(treatmentStoppedText('Hollywood Peel (x3)', 0, 0)).toBe('Hollywood Peel (x3): tratamiento cancelado.');
    expect(treatmentStoppedText('HIFU', 2, 150))
      .toBe('HIFU: tratamiento concluido. Se sumaron S/ 150.00 a su saldo a favor.');
  });
});
