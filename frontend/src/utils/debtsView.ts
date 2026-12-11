import type {
  DebtAgeBucket,
  DebtAttention,
  DebtSessionAction,
  DebtSituation,
  DebtSort,
  PatientDebt,
} from '../services/debts.service';
import { pendingLines } from './debtTexts';
import { hasAbsence, readAbsence, type AbsenceValue } from './leadTexts';

/**
 * Lo que «Deudas» recuerda en la dirección de la página (búsqueda, aviso,
 * filtros, orden, página y filas abiertas), para que al volver con «Atrás» la
 * lista esté como se dejó. Aquí no hay reglas de negocio: sólo se lee y se
 * escribe la URL, y se arma lo que se pinta después de una acción.
 */

export interface DebtsView {
  search: string;
  attention: DebtAttention | '';
  situation: DebtSituation | '';
  age: DebtAgeBucket | '';
  /** Clientes antiguos: por su última visita. */
  absence: AbsenceValue;
  sort: DebtSort;
  page: number;
  limit: number;
  /** Filas que la persona abrió (cuando la lista no las abre sola). */
  open: string[];
  /** Filas que la persona cerró (cuando la lista las abre solas). */
  closed: string[];
  /** La última fila que tocó: a ella se vuelve al regresar a la lista. */
  focus: string | null;
}

const ATTENTIONS: DebtAttention[] = ['comingSoon', 'unmarked', 'missed', 'attendedUnpaid', 'noNextAppointment'];
const SITUATIONS: DebtSituation[] = ['unpaid', 'partial'];
const AGES: DebtAgeBucket[] = ['0-30', '31-60', '61-90', '90+'];
const SORTS: DebtSort[] = ['debt', 'oldest', 'lastPayment', 'attendedUnpaid', 'nextAppointment'];
export const DEBT_PAGE_SIZES = [10, 20, 50, 100];
export const DEBT_DEFAULT_LIMIT = 20;

/** Con estos avisos el detalle empieza en «Por resolver»: las filas se abren solas. */
const AUTO_OPEN: ReadonlySet<DebtAttention | ''> = new Set<DebtAttention | ''>(['unmarked', 'missed']);

export const opensRowsByDefault = (attention: DebtAttention | '') => AUTO_OPEN.has(attention);

/** El orden con el que empieza cada aviso; el selector de orden sigue disponible. */
export function defaultSortFor(attention: DebtAttention | ''): DebtSort {
  if (attention === 'comingSoon') return 'nextAppointment';
  if (attention === 'attendedUnpaid') return 'attendedUnpaid';
  return 'debt';
}

const oneOf = <T extends string>(value: string | null, allowed: readonly T[]): T | '' =>
  (allowed.includes(value as T) ? (value as T) : '');

const idList = (value: string | null): string[] =>
  (value ? [...new Set(value.split(',').filter(Boolean))] : []);

/** Lee la vista de la URL. Un valor que no se reconoce se ignora (la API lo rechazaría). */
export function readDebtsView(params: URLSearchParams): DebtsView {
  const page = Number(params.get('page'));
  const limit = Number(params.get('limit'));
  return {
    search: (params.get('q') ?? '').trim(),
    attention: oneOf(params.get('attention'), ATTENTIONS),
    situation: oneOf(params.get('situation'), SITUATIONS),
    age: oneOf(params.get('age'), AGES),
    absence: readAbsence(params),
    sort: oneOf(params.get('sort'), SORTS) || 'debt',
    page: Number.isInteger(page) && page > 0 ? page : 1,
    limit: DEBT_PAGE_SIZES.includes(limit) ? limit : DEBT_DEFAULT_LIMIT,
    open: idList(params.get('open')),
    closed: idList(params.get('closed')),
    focus: params.get('focus') || null,
  };
}

/** Escribe la vista en la URL; lo que está en su valor por defecto no se escribe. */
export function writeDebtsView(view: DebtsView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.search) params.set('q', view.search);
  if (view.attention) params.set('attention', view.attention);
  if (view.situation) params.set('situation', view.situation);
  if (view.age) params.set('age', view.age);
  if (view.absence.months !== null) params.set('months', String(view.absence.months));
  if (view.absence.from) { params.set('from', view.absence.from); params.set('to', view.absence.to); }
  if (view.sort !== 'debt') params.set('sort', view.sort);
  if (view.page > 1) params.set('page', String(view.page));
  if (view.limit !== DEBT_DEFAULT_LIMIT) params.set('limit', String(view.limit));
  if (view.open.length > 0) params.set('open', view.open.join(','));
  if (view.closed.length > 0) params.set('closed', view.closed.join(','));
  if (view.focus) params.set('focus', view.focus);
  return params;
}

/** Al cambiar lo que se lista se vuelve a la primera página y se olvidan las filas abiertas. */
export const withNewList = (view: DebtsView, change: Partial<DebtsView>): DebtsView => ({
  ...view,
  page: 1,
  open: [],
  closed: [],
  focus: null,
  ...change,
});

/** Activar (o quitar) un aviso: aplica su filtro y su orden de partida. */
export const withAttention = (view: DebtsView, attention: DebtAttention | ''): DebtsView =>
  withNewList(view, { attention, sort: defaultSortFor(attention) });

export const isRowOpen = (view: DebtsView, patientId: string): boolean =>
  (opensRowsByDefault(view.attention) ? !view.closed.includes(patientId) : view.open.includes(patientId));

const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);

/** Abre o cierra una fila y la recuerda como la última que se tocó. */
export function toggleRow(view: DebtsView, patientId: string): DebtsView {
  return opensRowsByDefault(view.attention)
    ? { ...view, closed: toggled(view.closed, patientId), focus: patientId }
    : { ...view, open: toggled(view.open, patientId), focus: patientId };
}

/** Lo que identifica la lista que se está viendo (sin las filas abiertas). */
export const listScope = (view: DebtsView): string =>
  JSON.stringify([view.search, view.situation, view.age, view.attention, view.absence, view.sort, view.page, view.limit]);

/** Los filtros que deciden quién está en la lista (sin orden ni página): al cambiar, la selección se olvida. */
export const filterScope = (view: DebtsView): string =>
  JSON.stringify([view.search, view.situation, view.age, view.attention, view.absence]);

export const viewHasAbsence = (view: DebtsView): boolean => hasAbsence(view.absence);

/** Una cita que se acaba de resolver desde la lista. */
export interface DoneAction {
  patientId: string;
  appointmentId: string;
  /** Por qué la cita estaba por resolver: esa línea deja de pedirse; otra nueva de la misma cita, no. */
  pendingKind: DebtSessionAction;
  /** «Listo: se registró que no asistió». */
  text: string;
  /** La lista en la que se resolvió: al cambiar de página, aviso o filtro se olvida (no vuelve al regresar). */
  scope: string;
  /** El paciente y su lugar en pantalla cuando se resolvió, por si ya no viene en la lista. */
  snapshot: PatientDebt;
  index: number;
}

/**
 * Los «Listo» que siguen valiendo después de cargar la lista: se quita el de
 * una cita que el servidor vuelve a traer por resolver por el mismo motivo
 * (por ejemplo, se reagendó y la nueva fecha ya pasó sin registrarse si asistió), para que
 * su línea y sus botones se vean otra vez. Si no cambia nada devuelve la misma
 * lista.
 */
export function dropPendingAgain(done: DoneAction[], debtors: PatientDebt[]): DoneAction[] {
  if (done.length === 0) return done;
  const pending = new Set(
    debtors.flatMap((debtor) => pendingLines(debtor).map((line) => `${line.appointmentId}-${line.kind}`)),
  );
  const kept = done.filter((action) => !pending.has(`${action.appointmentId}-${action.pendingKind}`));
  return kept.length === done.length ? done : kept;
}

export interface DebtDisplayRow {
  debtor: PatientDebt;
  /** Lo resuelto en este paciente desde que se cargó esta lista. */
  done: DoneAction[];
  /** El paciente ya no viene en la lista (dejó de cumplir el aviso): se muestra atenuado y sin botones. */
  resolved: boolean;
}

/**
 * Lo que se pinta: los pacientes que devolvió el servidor, en su orden, y en el
 * lugar que tenían los que se resolvieron y ya no vienen. No calcula nada del
 * paciente: el que ya no viene se muestra tal como estaba.
 */
export function displayRows(debtors: PatientDebt[], done: DoneAction[], scope: string): DebtDisplayRow[] {
  const current = done.filter((action) => action.scope === scope);
  const rows: DebtDisplayRow[] = debtors.map((debtor) => ({
    debtor,
    done: current.filter((action) => action.patientId === debtor.patient.id),
    resolved: false,
  }));
  const listed = new Set(debtors.map((debtor) => debtor.patient.id));
  const gone = new Map<string, DoneAction[]>();
  for (const action of current) {
    if (listed.has(action.patientId)) continue;
    gone.set(action.patientId, [...(gone.get(action.patientId) ?? []), action]);
  }
  [...gone.values()]
    .sort((a, b) => a[0].index - b[0].index)
    .forEach((actions) => {
      const last = actions[actions.length - 1];
      rows.splice(Math.min(actions[0].index, rows.length), 0, { debtor: last.snapshot, done: actions, resolved: true });
    });
  return rows;
}
