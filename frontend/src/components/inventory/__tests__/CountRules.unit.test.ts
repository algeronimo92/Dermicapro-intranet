// Importados para que el lint (que no declara los globales de jest) pase.
import { describe, expect, it } from '@jest/globals';
import {
  classifyDraftSaveError,
  countSaveProblem,
  daysAgoText,
  fitLossToShortage,
  isLostResponse,
  lastCountText,
  looksUnusual,
  progressAction,
  sanitizeCount,
  saveBlockedReason,
  staleEntries,
  validateLoss,
} from '../CountRules';
import { summarizeNotifications } from '../CountNotices';

const httpError = (status?: number, data: unknown = {}, headers: Record<string, string> = {}) =>
  ({ isAxiosError: true, response: status ? { status, data, headers } : undefined });

describe('sanitizeCount', () => {
  it('sólo dígitos y como mucho 6 (lo que acepta el servidor)', () => {
    expect(sanitizeCount('12a3')).toBe('123');
    // Un lector de códigos de barras disparado sobre la casilla.
    expect(sanitizeCount('3282770204681')).toBe('328277');
    expect(Number(sanitizeCount('9999999'))).toBeLessThanOrEqual(999_999);
  });
});

describe('classifyDraftSaveError', () => {
  it('sin respuesta o con un 5xx es falta de conexión: se reintenta', () => {
    expect(classifyDraftSaveError({ isAxiosError: true }, 8000)).toEqual({ kind: 'offline' });
    expect(classifyDraftSaveError(httpError(503), 8000)).toEqual({ kind: 'offline' });
    expect(classifyDraftSaveError(httpError(401), 8000)).toEqual({ kind: 'offline' });
  });

  it('un 4xx es un rechazo con su mensaje: no se reintenta sin fin', () => {
    expect(classifyDraftSaveError(httpError(400, { error: 'Lo contado debe ser un entero' }), 8000))
      .toEqual({ kind: 'rejected', message: 'Lo contado debe ser un entero' });
    expect(classifyDraftSaveError(httpError(403), 8000)).toMatchObject({ kind: 'rejected' });
  });

  it('un 429 espera lo que dice el servidor', () => {
    expect(classifyDraftSaveError(httpError(429, {}, { 'retry-after': '30' }), 8000)).toEqual({ kind: 'rate', retryInMs: 30_000 });
    expect(classifyDraftSaveError(httpError(429), 8000)).toEqual({ kind: 'rate', retryInMs: 8000 });
  });
});

describe('countSaveProblem', () => {
  it('sin respuesta no se sabe si se guardó', () => {
    expect(isLostResponse({ isAxiosError: true })).toBe(true);
    expect(countSaveProblem({ isAxiosError: true })).toBe('unknown-outcome');
    expect(countSaveProblem(httpError(504))).toBe('unknown-outcome');
  });

  it('distingue el stock que cambió, la lista que cambió y el resto', () => {
    expect(countSaveProblem(httpError(409, { conflicts: [{ productId: 'p1' }] }))).toBe('conflicts');
    expect(countSaveProblem(httpError(400, { duplicate: true }))).toBe('list-changed');
    expect(countSaveProblem(httpError(400, { missing: [] }))).toBe('list-changed');
    expect(countSaveProblem(httpError(400, { error: 'x' }))).toBe('other');
  });
});

describe('validateLoss', () => {
  const loss = (quantity: string, reason: '' | 'damaged' | 'other' = 'damaged', note = '') => ({ quantity, reason, note });

  it('acepta de 1 al faltante con motivo', () => {
    expect(validateLoss(loss('1'), 3)).toBeNull();
    expect(validateLoss(loss('3'), 3)).toBeNull();
  });

  it.each([
    ['sin cantidad', loss(''), 3],
    ['cantidad 0', loss('0'), 3],
    ['más que el faltante', loss('4'), 3],
    ['sin motivo', loss('1', ''), 3],
    ['«Otro» sin nota', loss('1', 'other', '  '), 3],
    ['nota larga', loss('1', 'damaged', 'x'.repeat(201)), 3],
  ])('rechaza %s', (_l, value, shortage) => {
    expect(validateLoss(value, shortage)).not.toBeNull();
  });

  it('«Otro» con nota es válido', () => {
    expect(validateLoss(loss('1', 'other', 'se usó en una demostración'), 3)).toBeNull();
  });
});

describe('fitLossToShortage', () => {
  const loss = { quantity: '3', reason: 'damaged' as const, note: '' };
  it('si el faltante baja, la baja se ajusta; si ya no hay faltante, se quita', () => {
    expect(fitLossToShortage(loss, 2)).toEqual({ ...loss, quantity: '2' });
    expect(fitLossToShortage(loss, 5)).toBe(loss);
    expect(fitLossToShortage(loss, 0)).toBeNull();
  });
});

describe('looksUnusual', () => {
  it('al menos 3 unidades y la mitad o más de lo que había, sin contar la baja anotada', () => {
    expect(looksUnusual(50, 5)).toBe(true);
    expect(looksUnusual(2, 0)).toBe(false);
    expect(looksUnusual(40, 25)).toBe(false);
    expect(looksUnusual(6, 0, 4)).toBe(false);
  });
});

describe('progressAction y saveBlockedReason', () => {
  it('primero lo que hay que corregir, luego guardar, luego lo que falta', () => {
    expect(progressAction({ toFix: 2, pending: 5, counted: 3, canSave: false })).toEqual({ kind: 'review', label: 'Ver los 2 por corregir' });
    expect(progressAction({ toFix: 0, pending: 0, counted: 8, canSave: true })).toEqual({ kind: 'save', label: 'Revisar y guardar' });
    expect(progressAction({ toFix: 0, pending: 1, counted: 7, canSave: false })).toEqual({ kind: 'pending', label: 'Ver el que falta' });
    expect(progressAction({ toFix: 0, pending: 8, counted: 0, canSave: false })).toBeNull();
  });

  it('el motivo del botón apagado se dice con palabras', () => {
    expect(saveBlockedReason({ total: 8, pending: 3, toFix: 0 })).toBe('Faltan contar 3 productos.');
    expect(saveBlockedReason({ total: 8, pending: 0, toFix: 1 })).toBe('Hay 1 producto por corregir.');
    expect(saveBlockedReason({ total: 0, pending: 0, toFix: 0 })).toBe('No hay productos activos que contar.');
    expect(saveBlockedReason({ total: 8, pending: 0, toFix: 0 })).toBeNull();
  });
});

describe('staleEntries', () => {
  it('marca sólo las filas contadas cuyo stock cambió, sin tocar lo escrito', () => {
    const entries = { p1: { expected: 5 }, p2: { expected: 3 }, p3: { expected: 1 } };
    expect(staleEntries(entries, new Map([['p1', 15], ['p2', 3]]))).toEqual(['p1']);
  });
});

describe('daysAgoText y lastCountText', () => {
  const now = new Date(2026, 10, 29, 10, 0);
  it('por días de calendario', () => {
    expect(daysAgoText(new Date(2026, 10, 29, 0, 5), now)).toBe('hoy');
    expect(daysAgoText(new Date(2026, 10, 28, 23, 50), now)).toBe('ayer');
    expect(daysAgoText(new Date(2026, 10, 25, 18, 0), now)).toBe('hace 4 días');
  });

  it('«Último conteo: hace N días, por X»', () => {
    expect(lastCountText(new Date(2026, 10, 26, 18, 0), 'Ana Ruiz', now)).toBe('Último conteo: hace 3 días, por Ana Ruiz.');
    expect(lastCountText(null, null, now)).toBe('Todavía no hay conteos registrados.');
  });
});

describe('summarizeNotifications (campana)', () => {
  const now = new Date(2026, 10, 29, 10, 0);
  const lastAt = new Date(2026, 10, 27, 18, 0).toISOString();

  it('sin ningún bloque no hay campana', () => {
    expect(summarizeNotifications({ lowStock: null, dailyCount: null }, now).visible).toBe(false);
    expect(summarizeNotifications(null, now).visible).toBe(false);
  });

  it('a quien sólo cuenta se le dibuja la campana con el conteo pendiente, sin bloque de stock', () => {
    const s = summarizeNotifications({ lowStock: null, dailyCount: { doneToday: false, lastAt, lastBy: 'Ana Ruiz' } }, now);
    expect(s.visible).toBe(true);
    expect(s.badge).toBe('!');
    expect(s.countTask).toEqual({ title: 'Falta el conteo de inventario de hoy', detail: 'Último conteo: hace 2 días, por Ana Ruiz.' });
  });

  it('si alguien está contando, lo dice en vez de «falta»', () => {
    const s = summarizeNotifications({ lowStock: null, dailyCount: { doneToday: false, lastAt, lastBy: 'Ana', inProgressBy: ['Estefany Ruiz'] } }, now);
    expect(s.countTask?.title).toBe('Conteo de hoy en curso (Estefany Ruiz)');
  });

  it('bajas inusuales para el admin, con enlace al conteo más reciente', () => {
    const s = summarizeNotifications({
      lowStock: { count: 0, items: [] },
      dailyCount: { doneToday: true, lastAt, lastBy: 'Ana' },
      unusualDrops: { count: 2, latest: { countId: 'c9', createdAt: lastAt } },
    }, now);
    expect(s.unusual).toEqual({ title: '2 conteos recientes tienen bajas fuera de lo normal', countId: 'c9' });
    expect(s.countTask).toBeNull();
    expect(s.hasAlerts).toBe(true);
  });

  it('el globo muestra los productos en alerta', () => {
    const s = summarizeNotifications({ lowStock: { count: 120, items: [] }, dailyCount: null }, now);
    expect(s.badge).toBe('99+');
    expect(s.label).toBe('Notificaciones: 120 productos en alerta de stock');
  });

  it('todo en orden: campana sin globo', () => {
    const s = summarizeNotifications({ lowStock: { count: 0, items: [] }, dailyCount: { doneToday: true, lastAt, lastBy: 'Ana' } }, now);
    expect(s).toMatchObject({ visible: true, hasAlerts: false, badge: null, label: 'Notificaciones: sin avisos' });
  });
});
