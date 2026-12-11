import {
  hourRange,
  isPastDay,
  monthGridDays,
  packColumns,
  shiftDate,
  snapMinutes,
  visibleRange,
  weekDays,
} from '../calendarGrid';

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);

describe('días que muestra cada vista', () => {
  it('la semana va de lunes a domingo', () => {
    const days = weekDays(day(2026, 12, 3)); // jueves
    expect(days).toHaveLength(7);
    expect(days[0]).toEqual(day(2026, 11, 30));
    expect(days[6]).toEqual(day(2026, 12, 6));
  });

  it('la semana de un domingo es la que termina ese domingo', () => {
    expect(weekDays(day(2026, 12, 6))[0]).toEqual(day(2026, 11, 30));
  });

  it('el mes se dibuja en semanas completas, de lunes a domingo', () => {
    const days = monthGridDays(day(2026, 12, 15));
    expect(days.length % 7).toBe(0);
    expect(days[0]).toEqual(day(2026, 11, 30));
    expect(days[days.length - 1]).toEqual(day(2027, 1, 3));
    expect(days[0].getDay()).toBe(1);
  });

  it('pide al servidor todos los días en pantalla, también los del otro mes', () => {
    // La semana entre noviembre y diciembre antes salía a medias: sólo se pedía un mes.
    expect(visibleRange('week', day(2026, 12, 3))).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(visibleRange('month', day(2026, 12, 3))).toEqual({ from: '2026-11-30', to: '2027-01-03' });
    expect(visibleRange('day', day(2026, 12, 3))).toEqual({ from: '2026-12-03', to: '2026-12-03' });
  });

  it('«siguiente» y «anterior» avanzan un día, una semana o un mes', () => {
    expect(shiftDate('day', day(2026, 12, 31), 1)).toEqual(day(2027, 1, 1));
    expect(shiftDate('week', day(2026, 12, 3), -1)).toEqual(day(2026, 11, 26));
    // Del 31 de enero, el mes siguiente es febrero (no marzo).
    expect(shiftDate('month', day(2026, 1, 31), 1)).toEqual(day(2026, 2, 1));
  });

  it('un día es pasado sólo si es anterior a hoy', () => {
    const now = new Date(2026, 11, 3, 15, 0);
    expect(isPastDay(day(2026, 12, 2), now)).toBe(true);
    expect(isPastDay(new Date(2026, 11, 3, 8, 0), now)).toBe(false);
    expect(isPastDay(day(2026, 12, 4), now)).toBe(false);
  });
});

describe('snapMinutes', () => {
  it('ajusta a pasos de 15 minutos', () => {
    expect(snapMinutes(608)).toBe(615);
    expect(snapMinutes(607)).toBe(600);
    expect(snapMinutes(614, 'floor')).toBe(600);
  });
});

describe('hourRange', () => {
  it('muestra el horario de la clínica cuando todo cae dentro', () => {
    expect(hourRange([{ start: 600, end: 660 }])).toEqual({ startHour: 8, endHour: 21 });
  });

  it('se amplía para no esconder una cita fuera de horario', () => {
    expect(hourRange([{ start: 420, end: 450 }, { start: 1290, end: 1350 }])).toEqual({ startHour: 7, endHour: 23 });
  });
});

describe('packColumns', () => {
  it('una cita sola ocupa todo el ancho', () => {
    expect(packColumns([{ id: 'a', start: 600, end: 660 }]).get('a')).toEqual({ column: 0, columns: 1 });
  });

  it('dos citas que se cruzan van lado a lado', () => {
    const layout = packColumns([
      { id: 'a', start: 600, end: 660 },
      { id: 'b', start: 630, end: 690 },
    ]);
    expect(layout.get('a')).toEqual({ column: 0, columns: 2 });
    expect(layout.get('b')).toEqual({ column: 1, columns: 2 });
  });

  it('dos citas que no se cruzan comparten columna aunque las dos se crucen con una tercera', () => {
    const layout = packColumns([
      { id: 'larga', start: 600, end: 720 },
      { id: 'primera', start: 600, end: 660 },
      { id: 'segunda', start: 660, end: 720 },
    ]);
    expect(layout.get('larga')).toEqual({ column: 0, columns: 2 });
    expect(layout.get('primera')).toEqual({ column: 1, columns: 2 });
    expect(layout.get('segunda')).toEqual({ column: 1, columns: 2 });
  });

  it('una cita que empieza cuando otra termina no se cruza con ella', () => {
    const layout = packColumns([
      { id: 'a', start: 600, end: 660 },
      { id: 'b', start: 660, end: 720 },
    ]);
    expect(layout.get('a')).toEqual({ column: 0, columns: 1 });
    expect(layout.get('b')).toEqual({ column: 0, columns: 1 });
  });
});
