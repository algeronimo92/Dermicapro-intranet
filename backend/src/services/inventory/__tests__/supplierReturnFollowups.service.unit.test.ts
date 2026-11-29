import { Prisma } from '@prisma/client';
import {
  isUniqueViolation,
  parseClientRequestId,
  parseFollowupInput,
  parseReturnListFilters,
  registerSupplierReturn,
  returnListWhere,
  returnStatus,
} from '../supplierReturns.service';

describe('parseClientRequestId', () => {
  it('es opcional (pantallas antiguas)', () => {
    expect(parseClientRequestId(undefined)).toBeNull();
    expect(parseClientRequestId('')).toBeNull();
  });

  it('acepta un UUID', () => {
    expect(parseClientRequestId('0b6a1c4e-5f7d-4c38-9a1e-2f3b4c5d6e7f')).toBe('0b6a1c4e-5f7d-4c38-9a1e-2f3b4c5d6e7f');
  });

  it.each(['corto', 'x'.repeat(65), 'con espacios 123', 42])('rechaza %p', value => {
    expect(() => parseClientRequestId(value)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('isUniqueViolation', () => {
  it('reconoce el P2002 de Prisma y nada más', () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
    const p2025 = new Prisma.PrismaClientKnownRequestError('nf', { code: 'P2025', clientVersion: 'x' });
    expect(isUniqueViolation(p2002)).toBe(true);
    expect(isUniqueViolation(p2025)).toBe(false);
    expect(isUniqueViolation(new Error('x'))).toBe(false);
  });
});

describe('registerSupplierReturn guarda el identificador del intento', () => {
  it('lo guarda en la devolución', async () => {
    const tx = {
      product: {
        findMany: jest.fn().mockResolvedValue([{ id: 'p1', name: 'Sérum' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ stock: 1 }),
      },
      supplierReturn: { create: jest.fn().mockResolvedValue({ id: 'r1' }) },
      supplierReturnItem: { create: jest.fn().mockResolvedValue({ id: 'ri1' }) },
      inventoryMovement: { create: jest.fn() },
    };
    await registerSupplierReturn(tx as unknown as Prisma.TransactionClient, {
      returnDate: new Date('2026-11-20T00:00:00.000Z'),
      reason: 'expired',
      supplierName: null,
      note: null,
      items: [{ productId: 'p1', quantity: 1 }],
      clientRequestId: 'abcdef123456',
    }, 'u1');
    expect(tx.supplierReturn.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ clientRequestId: 'abcdef123456', createdById: 'u1' }),
    });
  });
});

describe('returnStatus', () => {
  it('sin respuestas está pendiente', () => {
    expect(returnStatus([])).toBe('pending');
  });

  it('manda la anotación más reciente (la primera)', () => {
    expect(returnStatus([{ outcome: 'replaced' }, { outcome: 'rejected' }])).toBe('replaced');
  });
});

describe('parseFollowupInput', () => {
  // 29 nov 2026, 21:00 en Trujillo = 30 nov 02:00 UTC.
  const evening = new Date('2026-11-30T02:00:00.000Z');

  it('acepta la respuesta con fecha y nota', () => {
    expect(parseFollowupInput({ outcome: 'credit_note', followupDate: '2026-11-29', note: '  NC F001-23 ' }, evening)).toEqual({
      outcome: 'credit_note',
      followupDate: new Date('2026-11-29T00:00:00.000Z'),
      note: 'NC F001-23',
    });
  });

  it('el día de hoy se mide en la hora de la clínica, no en UTC', () => {
    // En UTC ya es 30, pero en la clínica todavía es 29: el 30 es futuro.
    expect(() => parseFollowupInput({ outcome: 'replaced', followupDate: '2026-11-30' }, evening))
      .toThrow(/no puede ser futura/);
  });

  it.each([
    ['sin respuesta', { followupDate: '2026-11-20' }],
    ['respuesta desconocida', { outcome: 'refund', followupDate: '2026-11-20' }],
    ['sin fecha', { outcome: 'replaced' }],
    ['fecha imposible', { outcome: 'replaced', followupDate: '2026-02-30' }],
    ['nota muy larga', { outcome: 'replaced', followupDate: '2026-11-20', note: 'x'.repeat(301) }],
    ['nota que no es texto', { outcome: 'replaced', followupDate: '2026-11-20', note: 5 }],
  ])('rechaza %s', (_label, body) => {
    expect(() => parseFollowupInput(body, evening)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('una nota vacía queda en null', () => {
    expect(parseFollowupInput({ outcome: 'rejected', followupDate: '2026-11-20', note: '   ' }, evening).note).toBeNull();
  });
});

describe('filtros de la lista de devoluciones', () => {
  it('sin filtros no restringe nada', () => {
    expect(returnListWhere(parseReturnListFilters({}))).toEqual({});
  });

  it('fechas, persona y estado pendiente', () => {
    const where = returnListWhere(parseReturnListFilters({
      from: '2026-11-01', to: '2026-11-30', createdById: 'u1', status: 'pending',
    }));
    expect(where.AND).toEqual(expect.arrayContaining([
      { returnDate: { gte: new Date('2026-11-01T00:00:00.000Z'), lte: new Date('2026-11-30T00:00:00.000Z') } },
      { createdById: 'u1' },
      { followups: { none: {} } },
    ]));
  });

  it('cerradas = con alguna respuesta del proveedor', () => {
    expect(returnListWhere(parseReturnListFilters({ status: 'closed' }))).toEqual({ AND: [{ followups: { some: {} } }] });
  });

  it('el motivo mira cada producto y, en las antiguas, el motivo general', () => {
    expect(returnListWhere(parseReturnListFilters({ reason: 'expired' }))).toEqual({ AND: [{ OR: [
      { items: { some: { reason: 'expired' } } },
      { reason: 'expired', items: { some: { reason: null } } },
    ] }] });
  });

  it('la búsqueda se combina con los demás filtros', () => {
    const where = returnListWhere(parseReturnListFilters({ search: ' sérum ', reason: 'damaged' }));
    expect(where.AND).toHaveLength(2);
  });

  it.each([
    ['fecha inválida', { from: '2026-13-01' }],
    ['rango al revés', { from: '2026-11-30', to: '2026-11-01' }],
    ['motivo desconocido', { reason: 'sale' }],
    ['estado desconocido', { status: 'open' }],
  ])('rechaza %s', (_label, query) => {
    expect(() => parseReturnListFilters(query)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});
