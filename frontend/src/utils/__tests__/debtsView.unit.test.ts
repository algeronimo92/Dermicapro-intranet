import type { PatientDebt } from '../../services/debts.service';
import {
  defaultSortFor,
  displayRows,
  dropPendingAgain,
  isRowOpen,
  listScope,
  readDebtsView,
  toggleRow,
  withAttention,
  withNewList,
  writeDebtsView,
  type DoneAction,
} from '../debtsView';

/**
 * Lo que «Deudas» guarda en la dirección de la página y lo que se pinta después
 * de una acción. No hay reglas de negocio: se comprueba que la vista se lee y
 * se escribe igual, y que una fila resuelta queda en su sitio.
 */

const read = (query: string) => readDebtsView(new URLSearchParams(query));

const patient = (id: string) => ({ patient: { id } } as unknown as PatientDebt);

const doneAction = (overrides: Partial<DoneAction> = {}): DoneAction => ({
  patientId: 'p2',
  appointmentId: 'a1',
  pendingKind: 'unmarked',
  text: 'Listo: se registró que no asistió',
  scope: 'here',
  snapshot: patient('p2'),
  index: 1,
  ...overrides,
});

describe('la vista en la URL', () => {
  it('sin nada escrito, es la lista por defecto', () => {
    expect(read('')).toEqual({
      search: '', attention: '', situation: '', age: '', absence: { months: null, from: '', to: '' }, sort: 'debt', page: 1, limit: 20, open: [], closed: [], focus: null,
    });
    expect(writeDebtsView(read('')).toString()).toBe('');
  });

  it('lo que se escribe se vuelve a leer igual', () => {
    const view = read('q=ana&attention=unmarked&situation=partial&age=90%2B&sort=oldest&page=3&limit=50&closed=p1,p2&focus=p2');
    expect(view).toMatchObject({
      search: 'ana', attention: 'unmarked', situation: 'partial', age: '90+', sort: 'oldest', page: 3, limit: 50,
      closed: ['p1', 'p2'], focus: 'p2',
    });
    expect(readDebtsView(writeDebtsView(view))).toEqual(view);
  });

  it('clientes antiguos: meses o un rango de fechas, nunca los dos', () => {
    expect(read('months=3').absence).toEqual({ months: 3, from: '', to: '' });
    expect(read('months=3&from=2026-01-01&to=2026-03-31').absence).toEqual({ months: null, from: '2026-01-01', to: '2026-03-31' });
    expect(read('months=0').absence.months).toBeNull();
    expect(read('from=2026-05-01&to=2026-01-01').absence.from).toBe('');
    const view = read('from=2026-01-01&to=2026-03-31');
    expect(readDebtsView(writeDebtsView(view))).toEqual(view);
    expect(writeDebtsView(read('months=6')).toString()).toBe('months=6');
  });

  it('ignora lo que la API rechazaría', () => {
    expect(read('attention=comingsoon&sort=next&age=old&situation=x&page=-2&limit=7')).toMatchObject({
      attention: '', sort: 'debt', age: '', situation: '', page: 1, limit: 20,
    });
  });
});

describe('avisos', () => {
  it('cada aviso empieza con su orden', () => {
    expect(defaultSortFor('comingSoon')).toBe('nextAppointment');
    expect(defaultSortFor('attendedUnpaid')).toBe('attendedUnpaid');
    expect(defaultSortFor('unmarked')).toBe('debt');
    expect(defaultSortFor('')).toBe('debt');
  });

  it('activar un aviso vuelve a la primera página y olvida las filas abiertas', () => {
    const view = withAttention(read('page=4&open=p1&focus=p1&sort=oldest'), 'comingSoon');
    expect(view).toMatchObject({ attention: 'comingSoon', sort: 'nextAppointment', page: 1, open: [], closed: [], focus: null });
    expect(withAttention(view, '')).toMatchObject({ attention: '', sort: 'debt' });
  });

  it('cambiar de página conserva los filtros', () => {
    expect(withNewList(read('q=ana&attention=missed'), { page: 2 })).toMatchObject({ search: 'ana', attention: 'missed', page: 2 });
  });
});

describe('filas abiertas', () => {
  it('normalmente una fila se abre al pulsarla', () => {
    const view = read('');
    expect(isRowOpen(view, 'p1')).toBe(false);
    const opened = toggleRow(view, 'p1');
    expect(isRowOpen(opened, 'p1')).toBe(true);
    expect(opened.focus).toBe('p1');
    expect(isRowOpen(toggleRow(opened, 'p1'), 'p1')).toBe(false);
  });

  it('con «Falta registrar si asistieron» y «No asistieron…» se abren solas y se pueden cerrar', () => {
    for (const attention of ['unmarked', 'missed']) {
      const view = read(`attention=${attention}`);
      expect(isRowOpen(view, 'p1')).toBe(true);
      const closed = toggleRow(view, 'p1');
      expect(isRowOpen(closed, 'p1')).toBe(false);
      expect(isRowOpen(closed, 'p2')).toBe(true);
    }
    expect(isRowOpen(read('attention=comingSoon'), 'p1')).toBe(false);
  });
});

describe('filas después de una acción', () => {
  it('el paciente que sigue en la lista lleva su «Listo»', () => {
    const rows = displayRows([patient('p1'), patient('p2')], [doneAction()], 'here');
    expect(rows.map((row) => [row.debtor.patient.id, row.done.length, row.resolved]))
      .toEqual([['p1', 0, false], ['p2', 1, false]]);
  });

  it('el que ya no viene queda en su sitio, marcado como resuelto', () => {
    const rows = displayRows([patient('p1'), patient('p3')], [doneAction()], 'here');
    expect(rows.map((row) => [row.debtor.patient.id, row.resolved]))
      .toEqual([['p1', false], ['p2', true], ['p3', false]]);
    expect(rows[1].done[0].text).toBe('Listo: se registró que no asistió');
  });

  it('al cambiar de página, aviso o filtro deja de mostrarse', () => {
    const rows = displayRows([patient('p1')], [doneAction()], 'other');
    expect(rows.map((row) => row.debtor.patient.id)).toEqual(['p1']);
    expect(listScope(read('page=2'))).not.toBe(listScope(read('page=3')));
    expect(listScope(read('open=p1'))).toBe(listScope(read('')));
  });

  it('una cita que vuelve a venir por resolver por el mismo motivo pierde su «Listo»', () => {
    const withSession = (needsAction: string | null) => ({
      patient: { id: 'p2' },
      items: [{
        treatments: [{
          serviceName: 'HIFU facial',
          sessions: [{ appointmentId: 'a1', sessionNumber: 1, date: '2026-11-14T15:00:00.000Z', status: 'reserved', needsAction }],
        }],
      }],
    } as unknown as PatientDebt);
    const done = [doneAction()];
    // Sigue resuelta (o ahora pide otra cosa): el «Listo» se queda, y la lista es la misma.
    expect(dropPendingAgain(done, [withSession(null)])).toBe(done);
    expect(dropPendingAgain(done, [withSession('missed')])).toBe(done);
    // Otra vez falta registrar si asistió: su línea y sus botones deben volver a verse.
    expect(dropPendingAgain(done, [withSession('unmarked')])).toEqual([]);
    expect(dropPendingAgain([], [withSession('unmarked')])).toEqual([]);
  });
});
