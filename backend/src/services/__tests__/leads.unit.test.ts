import { AppError } from '../../middlewares/errorHandler';
import {
  ageOn,
  buildLeads,
  doneTreatmentText,
  filterLeads,
  leadTotals,
  parseLeadQuery,
  monthsAgoKey,
  matchesAbsence,
  absenceText,
  recencyOf,
  serviceOptions,
  sortLeads,
  summarizeLeads,
  timeAgoText,
  tierOf,
  parseSpendTiers,
  loadSpendTiers,
  DEFAULT_SPEND_TIERS,
  type LeadSources,
} from '../leads.service';
import { buildLeadsPdf, buildLeadsWorkbook, soles, tierRangesText } from '../../controllers/leads.controller';

/** Leads, sin base de datos: qué se hizo cada paciente, hace cuánto, filtros, orden y descargas. */

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const NOW = new Date('2026-12-03T15:00:00Z'); // 10:00 en la clínica
const SVC_HIFU = '11111111-1111-1111-1111-111111111111';
const SVC_LASER = '22222222-2222-2222-2222-222222222222';

const patient = (id: string, firstName: string, extra: Record<string, unknown> = {}) => ({
  id, firstName, lastName: 'Pérez', dni: `dni-${id}`, phone: '999111222', email: null as string | null,
  sex: 'F', dateOfBirth: new Date('1990-06-15T00:00:00Z'), createdAt: new Date('2026-01-10T15:00:00Z'), ...extra,
});

const pkg = (id: string, patientId: string, serviceId: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, patientId, serviceId, totalSessions: 6, concludedAt: null as Date | null, createdAt: new Date('2026-02-01T15:00:00Z'),
  service: { name }, servicePackage: { label: 'x6' as string | null }, ...extra,
});

function sources(): LeadSources {
  return {
    patients: [patient('p1', 'Ana'), patient('p2', 'Beto'), patient('p3', 'Carla')],
    packages: [
      pkg('i1', 'p1', SVC_HIFU, 'HIFU facial'),
      pkg('i2', 'p1', SVC_LASER, 'Láser'),
      pkg('i3', 'p2', SVC_LASER, 'Láser', { servicePackage: { label: null }, totalSessions: 1 }),
    ],
    attendedSessions: [
      { serviceInstanceId: 'i1', appointmentDate: new Date('2026-10-01T15:00:00Z') },
      { serviceInstanceId: 'i1', appointmentDate: new Date('2026-11-23T15:00:00Z') },
      { serviceInstanceId: 'i3', appointmentDate: new Date('2025-06-01T15:00:00Z') },
    ],
    attendedAppointments: [
      { patientId: 'p1', scheduledDate: new Date('2026-10-01T15:00:00Z') },
      { patientId: 'p1', scheduledDate: new Date('2026-11-23T15:00:00Z') },
      { patientId: 'p2', scheduledDate: new Date('2025-06-01T15:00:00Z') },
    ],
    orderPayments: [],
    refunds: [],
    productSales: [],
    tiers: { ...DEFAULT_SPEND_TIERS },
  };
}

describe('buildLeads', () => {
  const leads = buildLeads(sources(), NOW);
  const byId = (id: string) => leads.find((l) => l.patient.id === id)!;

  it('incluye a todos los pacientes, también a los que nunca vinieron', () => {
    expect(leads).toHaveLength(3);
    expect(byId('p3')).toMatchObject({ visits: 0, lastVisitAt: null, daysSinceLastVisit: null, recency: 'never', treatments: [] });
  });

  it('cuenta las sesiones hechas y hace cuánto fue la última', () => {
    const ana = byId('p1');
    expect(ana.visits).toBe(2);
    expect(ana.daysSinceLastVisit).toBe(10);
    expect(ana.recency).toBe('0-30');
    expect(ana.treatments.map((t) => [t.serviceName, t.attendedSessions, t.daysSinceLastSession])).toEqual([
      ['HIFU facial', 2, 10],
      ['Láser', 0, null], // comprado sin sesiones hechas: al final
    ]);
    expect(ana.treatments[0].firstSessionAt).toEqual(new Date('2026-10-01T15:00:00Z'));
    expect(byId('p2').recency).toBe('365+');
  });

  it('cuenta los tratamientos pedidos y los concluidos (todas las sesiones hechas o concluido antes)', () => {
    const src = sources();
    src.packages.push(pkg('i4', 'p2', SVC_HIFU, 'HIFU facial', { concludedAt: new Date('2026-05-01T15:00:00Z') }));
    const built = buildLeads(src, NOW);
    const ana = built.find((l) => l.patient.id === 'p1')!;
    const beto = built.find((l) => l.patient.id === 'p2')!;
    expect([ana.requestedTreatments, ana.completedTreatments]).toEqual([2, 0]); // 2 de 6 y 0 de 6
    expect([beto.requestedTreatments, beto.completedTreatments]).toEqual([2, 2]); // 1 de 1, y uno concluido antes
    expect(leadTotals(built)).toEqual({
      patients: 3, requestedTreatments: 4, completedTreatments: 2, spent: 0, debtors: 0, debt: 0,
    });
  });

  it('calcula la edad', () => {
    expect(byId('p1').patient.age).toBe(36);
    expect(ageOn(new Date('1990-12-04T00:00:00Z'), NOW)).toBe(35);
    expect(ageOn(null, NOW)).toBeNull();
  });
});

describe('gasto y categorías', () => {
  const at = (iso: string) => new Date(iso);
  function withMoney(): LeadSources {
    const src = sources();
    src.orderPayments = [
      { patientId: 'p1', amount: '2500.00', date: at('2026-11-01T15:00:00Z') },
      { patientId: 'p1', amount: 1000, date: at('2025-01-01T15:00:00Z') }, // hace más de un año
      { patientId: 'p2', amount: '400.50', date: at('2025-06-01T15:00:00Z') },
    ];
    // Devuelto a saldo al concluir: resta. Una conclusión deshecha (negativo) vuelve a sumar.
    src.refunds = [
      { patientId: 'p1', amount: '300', date: at('2026-11-20T15:00:00Z') },
      { patientId: 'p2', amount: '100', date: at('2025-07-01T15:00:00Z') },
      { patientId: 'p2', amount: '-100', date: at('2025-07-02T15:00:00Z') },
    ];
    src.productSales = [{ patientId: 'p3', amount: '120.00', date: at('2026-12-01T15:00:00Z') }];
    return src;
  }
  const leads = buildLeads(withMoney(), NOW);
  const byId = (id: string) => leads.find((l) => l.patient.id === id)!;

  it('suma lo pagado de tratamientos menos lo devuelto, más productos', () => {
    expect(byId('p1').spent).toEqual({ treatments: 3200, products: 0, total: 3200, last12Months: 2200 });
    expect(byId('p2').spent).toEqual({ treatments: 400.5, products: 0, total: 400.5, last12Months: 0 });
    expect(byId('p3').spent).toEqual({ treatments: 0, products: 120, total: 120, last12Months: 120 });
  });

  it('ticket promedio = gastado entre citas atendidas; sin visitas, null', () => {
    expect(byId('p1').averageTicket).toBe(1600);
    expect(byId('p3').averageTicket).toBeNull();
  });

  it('clasifica por montos fijos', () => {
    expect(leads.map((l) => [l.patient.firstName, l.tier])).toEqual([
      ['Ana', 'vip'], ['Beto', 'medium'], ['Carla', 'low'],
    ]);
    const tiers = { vip: 3000, high: 1000, medium: 300 };
    expect([0, -5, 0.01, 299.99, 300, 999.99, 1000, 2999.99, 3000].map((v) => tierOf(v, tiers))).toEqual([
      'none', 'none', 'low', 'low', 'medium', 'medium', 'high', 'high', 'vip',
    ]);
  });

  it('una devolución mayor que lo pagado no deja el gasto en negativo', () => {
    const src = sources();
    src.refunds = [{ patientId: 'p1', amount: 50, date: NOW }];
    expect(buildLeads(src, NOW).find((l) => l.patient.id === 'p1')!.spent.total).toBe(0);
  });

  it('ordena por más gastado, filtra por categoría y cuenta cada categoría', () => {
    expect(sortLeads(leads, 'spent').map((l) => l.patient.firstName)).toEqual(['Ana', 'Beto', 'Carla']);
    expect(filterLeads(leads, { tier: 'vip' }).map((l) => l.patient.firstName)).toEqual(['Ana']);
    // Los chips de categoría no miran el filtro de categoría, pero sí el de última visita.
    const summary = summarizeLeads(leads, { tier: 'vip', recency: '0-30' });
    expect(summary.byTier).toEqual({ vip: 1, high: 0, medium: 0, low: 0, none: 0 });
    expect(summary.byRecency).toMatchObject({ '0-30': 1, '365+': 0, never: 0 });
    expect(leadTotals(leads).spent).toBe(3720.5);
  });

  it('valida los montos de las categorías', () => {
    expect(parseSpendTiers({ vip: '5000', high: 2000, medium: '500.50' })).toEqual({ vip: 5000, high: 2000, medium: 500.5 });
    expect(() => parseSpendTiers({ vip: 1000, high: 2000, medium: 300 })).toThrow(/menor a mayor/);
    expect(() => parseSpendTiers({ vip: 3000, high: 1000, medium: 0 })).toThrow(AppError);
    expect(() => parseSpendTiers({ vip: 3000, high: 1000, medium: '1.234' })).toThrow(/2 decimales/);
    expect(() => parseSpendTiers({ vip: 3000, high: 1000 })).toThrow(/Medio/);
  });

  it('lee los montos guardados; si faltan o están desordenados usa los de por defecto', async () => {
    const db = (rows: { key: string; value: string }[]) =>
      ({ systemSetting: { findMany: async () => rows } }) as unknown as Parameters<typeof loadSpendTiers>[0];
    expect(await loadSpendTiers(db([]))).toEqual(DEFAULT_SPEND_TIERS);
    expect(await loadSpendTiers(db([{ key: 'lead_tier_vip_min', value: '5000' }]))).toEqual({ vip: 5000, high: 1000, medium: 300 });
    expect(await loadSpendTiers(db([{ key: 'lead_tier_medium_min', value: '2000' }]))).toEqual(DEFAULT_SPEND_TIERS);
  });

  it('parseLeadQuery acepta tier y sort=spent', () => {
    expect(parseLeadQuery({ tier: 'vip', sort: 'spent' })).toMatchObject({ tier: 'vip', sort: 'spent' });
    expect(() => parseLeadQuery({ tier: 'oro' })).toThrow(AppError);
  });
});

describe('filtros, orden y resumen', () => {
  const leads = buildLeads(sources(), NOW);
  const names = (list: { patient: { firstName: string } }[]) => list.map((l) => l.patient.firstName);

  it('filtra por servicio hecho (no sólo comprado)', () => {
    expect(names(filterLeads(leads, { serviceId: SVC_LASER }))).toEqual(['Beto']);
    expect(names(filterLeads(leads, { serviceId: SVC_HIFU }))).toEqual(['Ana']);
  });

  it('filtra por última visita y busca sin tildes', () => {
    expect(names(filterLeads(leads, { recency: 'never' }))).toEqual(['Carla']);
    expect(names(filterLeads(leads, { search: 'perez carla' }))).toEqual(['Carla']);
  });

  it('ordena por última visita', () => {
    expect(names(sortLeads(leads, 'recent'))).toEqual(['Ana', 'Beto', 'Carla']);
    expect(names(sortLeads(leads, 'oldest'))).toEqual(['Carla', 'Beto', 'Ana']);
    expect(names(sortLeads(leads, 'name'))).toEqual(['Ana', 'Beto', 'Carla']);
  });

  it('resume por última visita y lista los servicios hechos', () => {
    expect(summarizeLeads(leads).byRecency).toMatchObject({ '0-30': 1, '365+': 1, never: 1 });
    expect(serviceOptions(leads)).toEqual([{ id: SVC_HIFU, name: 'HIFU facial' }, { id: SVC_LASER, name: 'Láser' }]);
  });
});

describe('textos', () => {
  it('dice hace cuánto en palabras', () => {
    expect([0, 1, 12, 45, 400, 730].map(timeAgoText)).toEqual(['Hoy', '1 día', '12 días', '1 mes', '1 año y 1 mes', '2 años']);
    expect(timeAgoText(null)).toBe('');
    expect(recencyOf(31)).toBe('31-90');
  });

  it('describe el tratamiento hecho', () => {
    const ana = buildLeads(sources(), NOW).find((l) => l.patient.id === 'p1')!;
    expect(doneTreatmentText(ana.treatments[0])).toBe('HIFU facial x6: 2 de 6 sesiones, la última hace 10 días');
  });
});

describe('parseLeadQuery', () => {
  it('usa valores por defecto y rechaza lo inválido', () => {
    expect(parseLeadQuery({})).toEqual({ search: undefined, serviceId: undefined, recency: undefined, sort: 'recent', page: 1, limit: 25 });
    expect(parseLeadQuery({ limit: '1000' }).limit).toBe(100);
    expect(() => parseLeadQuery({ recency: 'ayer' })).toThrow(AppError);
    expect(() => parseLeadQuery({ serviceId: 'x' })).toThrow(AppError);
  });
});

describe('descargas', () => {
  const leads = buildLeads(sources(), NOW);

  it('arma el Excel con una hoja por paciente y otra por tratamiento', async () => {
    const workbook = buildLeadsWorkbook(leads, ['Leads al 03/12/2026 10:00']);
    expect(workbook.worksheets.map((s) => s.name)).toEqual(['Leads', 'Tratamientos']);
    const header = workbook.getWorksheet('Leads')!.getRow(3).values as unknown[];
    expect(header).toContain('Tratamientos realizados');
    expect(header).toEqual(expect.arrayContaining(['Categoría', 'Total gastado', 'Gastado últimos 12 meses', 'Ticket promedio por visita']));
    expect(workbook.getWorksheet('Tratamientos')!.rowCount).toBe(3 + 3); // título, vacía, cabecera + 3 tratamientos
  });

  const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

  it('no agrega páginas en blanco por el número de página del pie', async () => {
    expect(pageCount(await buildLeadsPdf(leads, ['Leads', '3 pacientes']))).toBe(1);
    // ~300 filas de una línea o dos entran en pocas hojas; antes salía el doble (una en blanco por cada una).
    const many = Array.from({ length: 100 }, () => leads).flat();
    const pages = pageCount(await buildLeadsPdf(many, ['Leads', '300 pacientes']));
    expect(pages).toBeGreaterThan(1);
    expect(pages).toBeLessThan(20) // hoy ~17; con el error salían ~34;
  });

  it('arma un PDF válido, también con muchas filas (varias páginas)', async () => {
    const many = Array.from({ length: 120 }, () => leads).flat();
    const pdf = await buildLeadsPdf(many, ['Leads', '360 pacientes']);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(1);
    const empty = await buildLeadsPdf([], ['Leads']);
    expect(empty.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('montos en texto', () => {
  it('formatea soles y los rangos de categoría', () => {
    expect(soles(1234567.5)).toBe('S/ 1,234,567.50');
    expect(soles(0)).toBe('S/ 0.00');
    expect(tierRangesText(DEFAULT_SPEND_TIERS)).toBe(
      'VIP desde S/ 3,000.00 · Alto desde S/ 1,000.00 · Medio desde S/ 300.00 · Bajo menos de S/ 300.00 · Sin compras: S/ 0',
    );
  });
});

describe('antigüedad de la última visita (reactivación)', () => {
  // Ana vino el 23/11/2026, Beto el 01/06/2025, Carla nunca. Hoy: 03/12/2026.
  const leads = buildLeads(sources(), NOW);
  const ids = (query: Parameters<typeof filterLeads>[1]) => filterLeads(leads, query).map((l) => l.patient.id);

  it('«hace N meses o más» llega hasta hoy menos N meses de calendario', () => {
    expect(parseLeadQuery({ months: '3' }, NOW).absence).toEqual({ fromKey: null, toKey: '2026-09-03', months: 3 });
    expect(parseLeadQuery({ months: '4' }, NOW).absence).toMatchObject({ toKey: '2026-08-03', months: 4 });
    expect(monthsAgoKey('2026-05-31', 3)).toBe('2026-02-28');
    expect(monthsAgoKey('2026-01-15', 2)).toBe('2025-11-15');
    expect(parseLeadQuery({}, NOW).absence).toBeUndefined();
  });

  it('acepta fechas a mano y rechaza lo inválido', () => {
    expect(parseLeadQuery({ from: '2025-01-01', to: '2025-12-31' }, NOW).absence)
      .toEqual({ fromKey: '2025-01-01', toKey: '2025-12-31', months: null });
    for (const raw of [
      { months: '0' }, { months: '61' }, { months: 'x' }, { months: '3', from: '2026-01-01', to: '2026-02-01' },
      { from: '2026-01-01' }, { to: '2026-01-01' }, { from: '2026-02-31', to: '2026-03-01' },
      { from: '2026-03-02', to: '2026-03-01' },
    ]) expect(() => parseLeadQuery(raw, NOW)).toThrow(AppError);
  });

  it('trae a quien no viene hace N meses o más; quien nunca asistió no entra', () => {
    expect(ids({ absence: parseLeadQuery({ months: '3' }, NOW).absence })).toEqual(['p2']);
    expect(ids({ absence: parseLeadQuery({ months: '24' }, NOW).absence })).toEqual([]);
    // El día límite cuenta: última visita justo hace N meses entra.
    expect(matchesAbsence(new Date('2026-09-03T15:00:00Z'), { fromKey: null, toKey: '2026-09-03', months: 3 })).toBe(true);
    expect(matchesAbsence(new Date('2026-09-04T15:00:00Z'), { fromKey: null, toKey: '2026-09-03', months: 3 })).toBe(false);
    // Una visita de las 8 p. m. en la clínica (01:00 UTC del día siguiente) es de su día en la clínica.
    expect(matchesAbsence(new Date('2026-09-04T01:00:00Z'), { fromKey: null, toKey: '2026-09-03', months: 3 })).toBe(true);
    expect(matchesAbsence(null, { fromKey: null, toKey: '2026-09-03', months: 3 })).toBe(false);
  });

  it('con fechas a mano, la última visita debe caer entre las dos (incluidas)', () => {
    expect(ids({ absence: { fromKey: '2025-06-01', toKey: '2025-06-01', months: null } })).toEqual(['p2']);
    expect(ids({ absence: { fromKey: '2026-11-01', toKey: '2026-11-30', months: null } })).toEqual(['p1']);
    expect(ids({ absence: { fromKey: '2026-01-01', toKey: '2026-06-30', months: null } })).toEqual([]);
  });

  it('los grupos de última visita no miran la antigüedad; los de categoría sí', () => {
    const absence = parseLeadQuery({ months: '3' }, NOW).absence;
    const summary = summarizeLeads(leads, { absence });
    expect(summary.byRecency).toMatchObject({ '0-30': 1, '365+': 1, never: 1 });
    expect(Object.values(summary.byTier).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('lo dice en palabras (va en el Excel y el PDF)', () => {
    expect(absenceText({ fromKey: null, toKey: '2026-09-03', months: 3 }))
      .toBe('no vienen hace 3 meses o más (última visita hasta el 03/09/2026)');
    expect(absenceText({ fromKey: null, toKey: '2025-12-03', months: 12 })).toContain('hace 1 año o más');
    expect(absenceText({ fromKey: '2025-01-01', toKey: '2025-12-31', months: null }))
      .toBe('última visita del 01/01/2025 al 31/12/2025');
  });
});

describe('deuda pendiente', () => {
  const leads = buildLeads({ ...sources(), debtByPatient: new Map([['p1', 350.5]]) }, NOW);

  it('cada paciente trae su deuda (0 si no debe) y los totales la suman', () => {
    expect(leads.map((l) => [l.patient.id, l.debt])).toEqual([['p1', 350.5], ['p2', 0], ['p3', 0]]);
    expect(leadTotals(leads)).toMatchObject({ debtors: 1, debt: 350.5 });
  });

  it('filtra con deuda y sin deuda; los grupos cuentan sobre ese filtro', () => {
    expect(filterLeads(leads, { debt: 'with' }).map((l) => l.patient.id)).toEqual(['p1']);
    expect(filterLeads(leads, { debt: 'without' }).map((l) => l.patient.id)).toEqual(['p2', 'p3']);
    expect(summarizeLeads(leads, { debt: 'with' })).toMatchObject({ patients: 1, byRecency: { '0-30': 1, never: 0 } });
    expect(parseLeadQuery({ debt: 'with' }, NOW).debt).toBe('with');
    expect(() => parseLeadQuery({ debt: 'x' }, NOW)).toThrow(AppError);
  });
});
