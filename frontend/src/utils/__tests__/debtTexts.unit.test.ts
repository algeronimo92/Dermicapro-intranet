import type { DebtCounters, DebtSession, DebtSummary, DebtTreatment, PatientDebt } from '../../services/debts.service';
import {
  actionAriaLabel,
  appointmentTreatmentLines,
  attentionChips,
  countersParts,
  daysSince,
  debtSignals,
  doneText,
  doneToast,
  emptyState,
  freedSessionsText,
  lastAppointmentNote,
  noShowText,
  nothingToResolve,
  pendingLines,
  pendingReason,
  percentPaid,
  sessionStatus,
  sessionsRef,
  shortDay,
  treatmentFull,
  treatmentsLine,
  treatmentsSummary,
} from '../debtTexts';

/**
 * Cómo se dice en «Deudas» lo que el servidor ya contó. Las reglas (qué es una
 * cita en la que falta registrar si asistió, qué «No asistió» no tiene nueva fecha) vienen resueltas en
 * `needsAction` y en los contadores; aquí sólo se comprueba el texto.
 */

const counters = (overrides: Partial<DebtCounters> = {}): DebtCounters => ({
  attended: 0,
  noShow: 0,
  cancelled: 0,
  unmarked: 0,
  rescheduled: 0,
  withoutNewDate: 0,
  ...overrides,
});

const session = (overrides: Partial<DebtSession> = {}): DebtSession => ({
  sessionNumber: 1,
  appointmentId: 'apt1',
  date: '2026-11-14T15:00:00.000Z',
  status: 'reserved',
  cancelledAt: null,
  cancelledBy: null,
  needsAction: null,
  rescheduledIn: null,
  ...overrides,
});

const treatment = (overrides: Partial<DebtTreatment> = {}): DebtTreatment => ({
  serviceInstanceId: 'si1',
  serviceName: 'HIFU facial',
  packageLabel: 'x4',
  totalSessions: 4,
  attendedSessions: 0,
  finalPrice: 800,
  soldBy: 'Grecia Ventas',
  concluded: false,
  counters: counters(),
  sessions: [],
  ...overrides,
});

const summary = (attention: Partial<Record<keyof DebtSummary['attention'], number>> = {}, patients = 91): DebtSummary => ({
  totalDebt: 34840,
  patients,
  unpaid: { patients: 40, debt: 20000 },
  partial: { patients: 51, debt: 14840 },
  attention: {
    unmarked: { patients: attention.unmarked ?? 0 },
    missed: { patients: attention.missed ?? 0 },
    attendedUnpaid: { patients: attention.attendedUnpaid ?? 0, amount: attention.attendedUnpaid ? 2300 : 0 },
    comingSoon: { patients: attention.comingSoon ?? 0 },
    noNextAppointment: { patients: attention.noNextAppointment ?? 0 },
  },
});

const debtor = (treatments: DebtTreatment[], overrides: Partial<PatientDebt> = {}): PatientDebt => ({
  patient: { id: 'p1', firstName: 'Ana', lastName: 'Pérez', dni: '12345678', phone: null },
  situation: 'unpaid',
  debt: 800,
  total: 800,
  paid: 0,
  oldestSince: '2026-10-01T15:00:00.000Z',
  daysOwing: 62,
  lastPaymentAt: null,
  attendedSessions: 0,
  totalSessions: 4,
  counters: counters(),
  pendingActions: { unmarked: 0, missed: 0 },
  attendedUnpaid: 0,
  lastAppointment: null,
  nextAppointment: null,
  accountBalance: 0,
  soldBy: ['Grecia Ventas'],
  items: [{
    kind: 'payment_order',
    id: 'po1',
    paymentOrderId: 'po1',
    since: '2026-10-01T15:00:00.000Z',
    total: 800,
    paid: 0,
    debt: 800,
    attendedUnpaid: 0,
    treatments,
  }],
  ...overrides,
});

describe('sessionStatus', () => {
  it('dice el estado de la cita en palabras', () => {
    expect(sessionStatus(session({ status: 'attended' }))).toEqual({ text: 'Asistió', tone: 'attended' });
    expect(sessionStatus(session({ status: 'no_show' }))).toEqual({ text: 'No asistió', tone: 'missed' });
    expect(sessionStatus(session({ status: 'reserved' }))).toEqual({ text: 'Agendada', tone: 'neutral' });
    expect(sessionStatus(session({ status: 'in_progress' }))).toEqual({ text: 'En atención', tone: 'neutral' });
  });

  it('una cita que el servidor marcó como pendiente es «Falta registrar si asistió»', () => {
    expect(sessionStatus(session({ status: 'reserved', needsAction: 'unmarked' })))
      .toEqual({ text: 'Falta registrar si asistió', tone: 'unmarked' });
    expect(sessionStatus(session({ status: 'in_progress', needsAction: 'unmarked' })).text).toBe('Falta registrar si asistió');
  });

  it('una cancelada dice cuándo y quién la canceló, si se sabe', () => {
    const cancelled = sessionStatus(session({
      status: 'cancelled',
      cancelledAt: '2026-11-13T15:00:00.000Z',
      cancelledBy: 'Ana Admin',
    }));
    expect(cancelled.tone).toBe('cancelled');
    expect(cancelled.text).toMatch(/^Cancelada el .+ por Ana Admin$/);
    expect(sessionStatus(session({ status: 'cancelled' })).text).toBe('Cancelada');
  });
});

describe('countersParts', () => {
  it('omite los ceros y usa los nombres del Excel', () => {
    expect(countersParts(counters({ attended: 3, noShow: 2, cancelled: 1, rescheduled: 1 })))
      .toEqual(['Asistió 3', 'No asistió 2', 'Canceladas 1', 'Cambios de fecha 1']);
    expect(countersParts(counters({ unmarked: 1 }))).toEqual(['Falta registrar 1']);
    expect(countersParts(counters())).toEqual([]);
  });
});

describe('tratamientos de la deuda', () => {
  it('nombra el tratamiento con su paquete y tamaño', () => {
    expect(treatmentFull(treatment())).toBe('HIFU facial · x4 · 4 sesiones');
    expect(treatmentFull(treatment({ packageLabel: null, totalSessions: 1 }))).toBe('HIFU facial · 1 sesión');
  });

  it('resume los dos primeros y cuenta el resto', () => {
    const summary = treatmentsSummary(debtor([
      treatment(),
      treatment({ serviceInstanceId: 'si2', serviceName: 'Láser', totalSessions: 1 }),
      treatment({ serviceInstanceId: 'si3', serviceName: 'Peeling' }),
    ]));
    expect(summary).toEqual({ shown: ['HIFU facial · 4 sesiones', 'Láser · 1 sesión'], more: 1 });
  });

  it('junta lo que una cita tiene de cada tratamiento que se debe', () => {
    const lines = appointmentTreatmentLines(debtor([
      treatment({ sessions: [session({ sessionNumber: 2 }), session({ appointmentId: 'apt2', sessionNumber: 3 })] }),
      treatment({ serviceInstanceId: 'si2', serviceName: 'Láser', packageLabel: null, totalSessions: 1, sessions: [session()] }),
    ]), 'apt1');
    expect(lines).toEqual([
      { serviceInstanceId: 'si1', serviceName: 'HIFU facial', packageLabel: 'x4', sessionNumber: 2, totalSessions: 4 },
      { serviceInstanceId: 'si2', serviceName: 'Láser', packageLabel: null, sessionNumber: 1, totalSessions: 1 },
    ]);
  });
});

describe('lastAppointmentNote', () => {
  const now = new Date(2026, 11, 2, 10, 0);

  it('si asistió, dice hace cuánto', () => {
    const date = new Date(2026, 10, 20, 9, 0).toISOString();
    const note = lastAppointmentNote(debtor([treatment()]), { id: 'apt1', scheduledDate: date, status: 'attended' }, now);
    expect(note).toEqual({ text: 'Asistió · hace 12 días', tone: 'attended' });
  });

  it('si no asistió, lo dice con la fecha', () => {
    const date = new Date(2026, 10, 14, 9, 0).toISOString();
    const note = lastAppointmentNote(debtor([treatment()]), { id: 'apt1', scheduledDate: date, status: 'no_show' }, now);
    expect(note.tone).toBe('missed');
    expect(note.text).toMatch(/^No asistió · /);
  });

  it('sólo es «Falta registrar» si el servidor la marcó como pendiente', () => {
    const date = new Date(2026, 10, 14, 9, 0).toISOString();
    const last = { id: 'apt1', scheduledDate: date, status: 'reserved' as const };
    const pending = debtor([treatment({ sessions: [session({ needsAction: 'unmarked' })] })]);
    expect(lastAppointmentNote(pending, last, now).tone).toBe('unmarked');
    expect(lastAppointmentNote(pending, last, now).text).toMatch(/^Falta registrar · 14 /);

    // Una cita de hoy más temprano sigue reservada, pero todavía no es un pendiente.
    const today = debtor([treatment({ sessions: [session()] })]);
    expect(lastAppointmentNote(today, last, now)).toMatchObject({ tone: 'neutral' });
    expect(lastAppointmentNote(today, last, now).text).toMatch(/^Agendada · /);
  });
});

describe('daysSince', () => {
  it('cuenta días de calendario, nunca negativos', () => {
    const now = new Date(2026, 11, 2, 8, 0);
    expect(daysSince(new Date(2026, 11, 1, 23, 0).toISOString(), now)).toBe(1);
    expect(daysSince(new Date(2026, 11, 2, 7, 0).toISOString(), now)).toBe(0);
    expect(daysSince(new Date(2026, 11, 5, 7, 0).toISOString(), now)).toBe(0);
  });
});

describe('fechas cortas', () => {
  const now = new Date(2026, 11, 2, 10, 0);

  it('omite el año si es el año en curso', () => {
    expect(shortDay(new Date(2026, 10, 14, 9, 0), now)).not.toMatch(/2026/);
    expect(shortDay(new Date(2026, 10, 14, 9, 0), now)).toMatch(/^14 /);
    expect(shortDay(new Date(2025, 10, 14, 9, 0), now)).toMatch(/2025/);
  });
});

describe('la fila: una sola señal y un renglón de tratamientos', () => {
  it('ordena las señales de la más urgente a la menos', () => {
    const all = debtor([treatment()], {
      counters: counters({ unmarked: 1, withoutNewDate: 1 }),
      pendingActions: { unmarked: 1, missed: 1 },
      attendedUnpaid: 300,
    });
    expect(debtSignals(all).map((signal) => signal.label))
      .toEqual(['Falta registrar si asistió', 'No asistió y sin nueva fecha', 'Sesiones hechas sin pagar']);
    expect(debtSignals(debtor([treatment()]))).toEqual([]);
  });

  it('sólo dice «No asistió» si el servidor marcó una falta sin nueva fecha', () => {
    // La sesión quedó libre por una cancelación: no es una falta del paciente.
    const cancelled = debtor([treatment()], { counters: counters({ withoutNewDate: 1 }) });
    expect(debtSignals(cancelled)).toEqual([{ kind: 'withoutNewDate', label: 'Sesión sin nueva fecha' }]);
  });

  it('nombra el primer tratamiento y cuenta el resto', () => {
    expect(treatmentsLine(debtor([treatment()])).text).toBe('HIFU facial · 4 sesiones');
    const two = treatmentsLine(debtor([treatment(), treatment({ serviceInstanceId: 'si2', serviceName: 'Láser', totalSessions: 1 })]));
    expect(two.text).toBe('HIFU facial · 4 sesiones +1 más');
    expect(two.title).toBe('HIFU facial · 4 sesiones\nLáser · 1 sesión');
  });

  it('las faltas sólo se dicen si las hay', () => {
    expect(noShowText(0)).toBeNull();
    expect(noShowText(1)).toBe('No asistió 1 vez');
    expect(noShowText(2)).toBe('No asistió 2 veces');
  });

  it('la barra de pagado va de 0 a 100', () => {
    expect(percentPaid(200, 800)).toBe(25);
    expect(percentPaid(900, 800)).toBe(100);
    expect(percentPaid(0, 0)).toBe(0);
  });
});

describe('por resolver', () => {
  const pending = debtor([
    treatment({
      sessions: [
        session({ appointmentId: 'a1', status: 'attended' }),
        session({ appointmentId: 'a3', sessionNumber: 2, date: '2026-11-14T21:30:00.000Z', needsAction: 'unmarked' }),
      ],
    }),
    treatment({
      serviceInstanceId: 'si2',
      serviceName: 'Láser CO2',
      sessions: [
        session({ appointmentId: 'a2', date: '2026-11-02T15:00:00.000Z', status: 'no_show', needsAction: 'missed' }),
        session({ appointmentId: 'a3', sessionNumber: 3, date: '2026-11-14T21:30:00.000Z', needsAction: 'unmarked' }),
      ],
    }),
  ]);

  it('una línea por cita con algo por hacer, de la más antigua a la más nueva', () => {
    const lines = pendingLines(pending);
    expect(lines.map((line) => [line.appointmentId, line.kind])).toEqual([['a2', 'missed'], ['a3', 'unmarked']]);
    // Una cita con dos tratamientos es una sola línea: los botones actúan sobre la cita entera.
    expect(lines[1].what).toEqual(['HIFU facial · Sesión 2', 'Láser CO2 · Sesión 3']);
    expect(lines[1].spoken).toBe('la sesión 2 de HIFU facial y la sesión 3 de Láser CO2');
    expect(pendingLines(debtor([treatment({ sessions: [session()] })]))).toEqual([]);
  });

  it('dice por qué está por resolver', () => {
    expect(pendingReason('unmarked')).toBe('falta registrar si asistió');
    expect(pendingReason('missed')).toBe('no asistió y no tiene nueva fecha');
  });

  it('el nombre accesible de un botón dice sesión, tratamiento, paciente y cita', () => {
    const [missed] = pendingLines(pending);
    const label = actionAriaLabel('Reagendar', missed, 'María Pérez');
    expect(label).toMatch(/^Reagendar la sesión 1 de Láser CO2 de María Pérez, cita del 2 de noviembre$/);
  });
});

describe('después de actuar', () => {
  const now = new Date(2026, 11, 2, 10, 0);
  const newDate = new Date(2026, 11, 9, 16, 0).toISOString();
  const oldDate = new Date(2026, 10, 14, 16, 30).toISOString();

  it('la línea «Listo» dice lo que se hizo', () => {
    expect(doneText('noShow')).toBe('Listo: se registró que no asistió');
    expect(doneText('cancel')).toBe('Listo: cita cancelada');
    expect(doneText('reschedule', newDate, now)).toMatch(/^Listo: reagendada para el 9 dic/);
  });

  it('el aviso lleva el dato concreto', () => {
    expect(doneToast('noShow', oldDate, undefined, now)).toMatch(/^Cita del 14 nov\.?: se registró que no asistió$/);
    expect(doneToast('cancel', oldDate, undefined, now)).toMatch(/^Cita del 14 nov\.? cancelada$/);
    expect(doneToast('reschedule', oldDate, { newDate, created: false }, now)).toMatch(/^Cita del 14 nov\.? reagendada para el 9 dic/);
    expect(doneToast('reschedule', oldDate, { newDate, created: true }, now)).toMatch(/^Se creó una cita nueva para el 9 dic/);
  });

  it('al reagendar una falta dice cuántas sesiones pasaron y cuántas no', () => {
    const all = doneToast('reschedule', oldDate, { newDate, created: true, carriedSessions: 2, skippedSessions: 0 }, now);
    expect(all).toMatch(/^Se creó una cita nueva para el 9 dic/);
    expect(all).not.toMatch(/no pas/);
    expect(doneToast('reschedule', oldDate, { newDate, created: true, carriedSessions: 1, skippedSessions: 1 }, now))
      .toMatch(/con 1 sesión\. 1 sesión no se incluyó porque ya tenía otra cita$/);
    expect(doneToast('reschedule', oldDate, { newDate, created: true, carriedSessions: 2, skippedSessions: 2 }, now))
      .toMatch(/con 2 sesiones\. 2 sesiones no se incluyeron porque ya tenían otra cita$/);
    // Una cita reservada que se mueve lleva todas sus sesiones: el aviso no cambia.
    expect(doneToast('reschedule', oldDate, { newDate, created: false, carriedSessions: 2, skippedSessions: 0 }, now))
      .toMatch(/^Cita del 14 nov\.? reagendada para el 9 dic/);
  });
});

describe('avisos «Por resolver»', () => {
  it('salen todos, también los que están en cero, y «Todos» al final', () => {
    const chips = attentionChips(summary({ unmarked: 5, attendedUnpaid: 9 }));
    expect(chips.map((chip) => [chip.value, chip.count])).toEqual([
      ['comingSoon', 0], ['unmarked', 5], ['missed', 0], ['attendedUnpaid', 9], ['noNextAppointment', 0], ['', 91],
    ]);
    expect(chips[1].label).toBe('Falta registrar si asistieron');
    expect(chips[2].label).toBe('No asistieron y no tienen nueva fecha');
    expect(chips[3].label).toBe('Sesiones hechas sin pagar · S/ 2,300.00');
    expect(chips[5].label).toBe('Todos');
  });

  it('sabe cuándo no queda nada por resolver', () => {
    expect(nothingToResolve(summary())).toBe(true);
    expect(nothingToResolve(summary({ noNextAppointment: 1 }))).toBe(false);
  });
});

describe('lista vacía', () => {
  const none = { search: '', attention: '' as const, otherFilters: false };

  it('nadie debe', () => {
    expect(emptyState(none, summary({}, 0))).toEqual({
      message: 'Nadie debe: todos los tratamientos están pagados.',
      action: null,
    });
  });

  it('con búsqueda, ofrece quitarla', () => {
    expect(emptyState({ ...none, search: 'zzz', attention: 'unmarked' }, summary())).toEqual({
      message: 'Ningún paciente coincide con “zzz”.',
      action: { kind: 'clearSearch', label: 'Quitar búsqueda' },
    });
  });

  it('cada aviso tiene su texto', () => {
    expect(emptyState({ ...none, attention: 'unmarked' }, summary({ missed: 8 }))).toEqual({
      message: 'Todas las citas pasadas ya tienen registrado si asistieron. Todo al día.',
      action: { kind: 'attention', value: 'missed', label: 'Ver los que no asistieron y no tienen nueva fecha (8)' },
    });
    expect(emptyState({ ...none, attention: 'unmarked' }, summary()).action).toBeNull();
    expect(emptyState({ ...none, attention: 'comingSoon' }, summary()).message)
      .toBe('Nadie que venga hoy o mañana tiene deuda.');
    expect(emptyState({ ...none, attention: 'missed' }, summary()).message)
      .toBe('Todos los que no asistieron ya tienen nueva fecha.');
  });

  it('con otro filtro encima no afirma nada del aviso', () => {
    expect(emptyState({ ...none, attention: 'unmarked', otherFilters: true }, summary())).toEqual({
      message: 'Ningún paciente con deuda cumple esos filtros.',
      action: { kind: 'clearFilters', label: 'Quitar filtros' },
    });
  });
});

describe('textos de las ventanas', () => {
  const line = { serviceInstanceId: 'si1', serviceName: 'HIFU facial', packageLabel: 'x4', sessionNumber: 2 as number | null, totalSessions: 4 };

  it('dice a qué sesión se le podrá dar nueva fecha', () => {
    expect(freedSessionsText([line])).toBe('A la sesión 2 se le podrá dar nueva fecha.');
    expect(freedSessionsText([{ ...line, sessionNumber: null }])).toBe('A la sesión se le podrá dar nueva fecha.');
    expect(freedSessionsText([line, { ...line, serviceInstanceId: 'si2' }]))
      .toBe('A las sesiones de esta cita se les podrá dar nueva fecha.');
  });

  it('dice para qué sesión es la cita nueva', () => {
    expect(sessionsRef([line])).toBe('para la sesión 2');
    expect(sessionsRef([{ ...line, sessionNumber: null }])).toBe('para la misma sesión');
    // Con varias sesiones sólo pasan las que siguen sin fecha.
    expect(sessionsRef([line, { ...line, serviceInstanceId: 'si2' }]))
      .toBe('solo para las sesiones que todavía no tienen nueva fecha');
  });
});
