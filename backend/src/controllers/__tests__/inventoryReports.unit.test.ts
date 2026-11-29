import type { Request, Response } from 'express';
import prisma from '../../config/database';
import { buildRotationWorkbook, exportCount, movementReference, productsWhere } from '../inventoryReports.controller';

jest.mock('../../config/database', () => ({ __esModule: true, default: {
  stockCount: { findUnique: jest.fn() },
} }));

const db = prisma as unknown as { stockCount: Record<string, jest.Mock> };

function mockRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    attachment(name: string) { this.headers['content-disposition'] = name; return this; },
    type(t: string) { this.headers['content-type'] = t; return this; },
    send(body: unknown) { this.body = body; return this; },
  };
  return res;
}

beforeEach(() => jest.resetAllMocks());

describe('exportCount', () => {
  it('un conteo que no existe responde 404 en JSON, no un archivo', async () => {
    db.stockCount.findUnique.mockResolvedValue(null);
    const res = mockRes();
    await exportCount({ params: { id: 'x' } } as unknown as Request, res as unknown as Response);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Conteo no encontrado' });
    expect(res.headers['content-disposition']).toBeUndefined();
  });

  it('el archivo trae sistema, contado, diferencia y la baja con su motivo', async () => {
    db.stockCount.findUnique.mockResolvedValue({
      createdAt: new Date('2026-11-28T14:30:00Z'),
      note: null,
      createdBy: { firstName: 'Ana', lastName: 'Pérez' },
      items: [
        { expectedStock: 10, countedStock: 6, lossQuantity: 1, lossReason: 'expired', lossNote: null, product: { name: 'Sérum', brand: 'B', presentation: '30 ml' } },
        { expectedStock: 3, countedStock: 3, lossQuantity: null, lossReason: null, lossNote: null, product: { name: 'Gel', brand: 'A', presentation: null } },
      ],
    });
    const res = mockRes();
    await exportCount({ params: { id: 'c1' } } as unknown as Request, res as unknown as Response);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toBe('conteo-2026-11-28-0930.xlsx');

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as never);
    const values = wb.worksheets[0].getSheetValues().filter(Boolean).map(r => (r as unknown[]).slice(1));
    expect(values[0]).toEqual(['Conteo de inventario del 28/11/2026 09:30']);
    expect(values[1]).toEqual(['Registrado por Ana Pérez · 2 productos · faltaron 4 unidades']);
    // Ordenado por marca: A antes que B.
    expect(values[3].slice(0, 6)).toEqual(['Gel', 'A', '', 3, 3, 0]);
    expect(values[4].slice(0, 8)).toEqual(['Sérum', 'B', '30 ml', 10, 6, -4, 1, 'Vencido']);
  });
});

describe('movementReference', () => {
  it('dice de dónde salió cada movimiento', () => {
    expect(movementReference({ purchaseItem: { purchaseId: 'p' } })).toBe('Compra');
    expect(movementReference({ supplierReturnItem: { reason: null, supplierReturn: { reason: 'expired' } } }))
      .toBe('Devolución: Vencido o por vencer');
    expect(movementReference({ supplierReturnItem: { reason: 'damaged', supplierReturn: { reason: 'expired' } } }))
      .toBe('Devolución: Dañado o en mal estado');
    expect(movementReference({ stockCountItem: { lossQuantity: 2, lossReason: 'gift' } })).toBe('Conteo: 2 de baja (Regalo o muestra)');
    expect(movementReference({ stockCountItem: { lossQuantity: null, lossReason: null } })).toBe('Conteo');
    // Sin acceso a esas pestañas no llega el vínculo.
    expect(movementReference({})).toBe('');
  });
});

describe('productsWhere', () => {
  it('aplica los mismos filtros que la lista de Productos', () => {
    expect(productsWhere({ kind: 'supply', category: 'disposable', search: ' guante ' })).toEqual({
      isActive: true,
      kind: 'supply',
      category: 'disposable',
      OR: [
        { name: { contains: 'guante', mode: 'insensitive' } },
        { brand: { contains: 'guante', mode: 'insensitive' } },
        { presentation: { contains: 'guante', mode: 'insensitive' } },
        { barcode: 'guante' },
      ],
    });
    expect(productsWhere({ includeInactive: 'true' })).toEqual({});
    expect(() => productsWhere({ category: 'nada' })).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('buildRotationWorkbook', () => {
  it('avisa cuando no hubo conteos y cuando las bajas no se pueden separar', () => {
    const { workbook, filename } = buildRotationWorkbook({
      from: '2026-11-01', to: '2026-11-29', rows: [], countsInPeriod: 0, lastCountAt: null,
    }, false);
    expect(filename).toBe('rotacion-2026-11-01-a-2026-11-29.xlsx');
    const lines = workbook.worksheets[0].getColumn(1).values.filter(Boolean);
    expect(lines).toEqual(expect.arrayContaining([
      'No hubo conteos en el periodo: no se sabe qué salió.',
      'Las bajas con motivo están incluidas en «Salió»: ver el detalle requiere acceso a Conteos.',
    ]));
  });
});
