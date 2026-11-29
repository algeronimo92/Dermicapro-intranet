import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { dbRoleContext } from '../../config/dbRoleContext';
import {
  getProduct,
  listMovements,
  listProductChanges,
  listProducts,
  productChangeRows,
  productChangeText,
  updateProduct,
  updateStockAlerts,
  uploadProductPhoto,
} from '../inventory.controller';

jest.mock('../../config/database', () => ({ __esModule: true, default: {
  product: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn(), fields: { minStock: 'min' } },
  productChange: { createMany: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  stockCount: { findFirst: jest.fn() },
  stockCountItem: { findFirst: jest.fn() },
  inventoryMovement: { findMany: jest.fn(), count: jest.fn() },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
} }));

const db = prisma as unknown as Record<string, Record<string, jest.Mock>> & { $transaction: jest.Mock; $queryRaw: jest.Mock };

function request(body: unknown = {}, params: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return {
    body, params, query: {}, user: { id: 'user-1' },
    moduleAccess: { inventory: { view: true, edit: true, counts: true, returns: true, purchases: false } },
    ...extra,
  } as unknown as Request;
}
function response() {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { json: jest.Mock; status: jest.Mock };
}

const saved = {
  id: 'p1', name: 'Sérum', brand: 'Avène', kind: 'retail', category: 'serum', presentation: '30 ml',
  salePrice: new Prisma.Decimal('90.00'), minStock: 2, targetStock: null, barcode: null, isActive: true, photoUrl: null,
};

beforeEach(() => {
  jest.resetAllMocks();
  db.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
  db.$queryRaw.mockResolvedValue([]);
});

describe('productChangeRows', () => {
  it('no deja cambios que no ocurrieron (la pantalla manda todos los campos)', () => {
    expect(productChangeRows(saved, {
      name: 'Sérum', brand: 'Avène', kind: 'retail', category: 'serum', presentation: '30 ml',
      salePrice: 90, minStock: 2, targetStock: null, barcode: null, isActive: true,
    })).toEqual([]);
  });

  it('un registro por campo cambiado, como texto', () => {
    expect(productChangeRows(saved, { minStock: 0, salePrice: 95.5, isActive: false, targetStock: 10, brand: null })).toEqual([
      { field: 'brand', oldValue: 'Avène', newValue: null },
      { field: 'salePrice', oldValue: '90.00', newValue: '95.50' },
      { field: 'minStock', oldValue: '2', newValue: '0' },
      { field: 'targetStock', oldValue: null, newValue: '10' },
      { field: 'isActive', oldValue: 'true', newValue: 'false' },
    ]);
  });

  it('ignora los campos que no vienen', () => {
    expect(productChangeRows(saved, {})).toEqual([]);
  });

  it('vacío y null son lo mismo', () => {
    expect(productChangeText('presentation', '  ')).toBeNull();
    expect(productChangeText('salePrice', '')).toBeNull();
    expect(productChangeText('salePrice', new Prisma.Decimal('7'))).toBe('7.00');
  });
});

describe('historial de cambios en la misma transacción', () => {
  it('editar la ficha bloquea la fila y guarda sólo lo que cambió', async () => {
    db.product.findUnique.mockResolvedValue(saved);
    db.product.update.mockResolvedValue({ ...saved, minStock: 0 });
    const res = response();
    await updateProduct(request({ name: 'Sérum', minStock: 0, salePrice: '90' }, { id: 'p1' }), res);
    expect(db.$transaction).toHaveBeenCalled();
    expect(db.$queryRaw).toHaveBeenCalled();
    expect(db.productChange.createMany).toHaveBeenCalledWith({ data: [
      { field: 'minStock', oldValue: '2', newValue: '0', productId: 'p1', changedById: 'user-1' },
    ] });
    expect(res.json.mock.calls[0][0].message).toBe('Producto actualizado');
  });

  it('sin cambios reales no escribe historial', async () => {
    db.product.findUnique.mockResolvedValue(saved);
    db.product.update.mockResolvedValue(saved);
    await updateProduct(request({ minStock: 2 }, { id: 'p1' }), response());
    expect(db.productChange.createMany).not.toHaveBeenCalled();
  });

  it('desactivar deja rastro de quién lo hizo', async () => {
    db.product.findUnique.mockResolvedValue(saved);
    db.product.update.mockResolvedValue({ ...saved, isActive: false });
    await updateProduct(request({ isActive: false }, { id: 'p1' }), response());
    expect(db.productChange.createMany.mock.calls[0][0].data[0]).toMatchObject({ field: 'isActive', oldValue: 'true', newValue: 'false', changedById: 'user-1' });
  });

  it('404 si el producto no existe', async () => {
    db.product.findUnique.mockResolvedValue(null);
    const res = response();
    await updateProduct(request({ minStock: 1 }, { id: 'x' }), res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('las alertas en lote registran el mínimo y el objetivo de cada producto', async () => {
    db.product.findMany.mockResolvedValue([
      { id: 'p1', minStock: 2, targetStock: null },
      { id: 'p2', minStock: 3, targetStock: 8 },
    ]);
    db.product.updateMany.mockResolvedValue({ count: 1 });
    const res = response();
    await updateStockAlerts(request({ rows: [
      { productId: 'p1', minStock: 0, targetStock: '' },
      { productId: 'p2', minStock: 3, targetStock: 8 },
    ] }), res);
    expect(db.productChange.createMany).toHaveBeenCalledTimes(1);
    expect(db.productChange.createMany).toHaveBeenCalledWith({ data: [
      { field: 'minStock', oldValue: '2', newValue: '0', productId: 'p1', changedById: 'user-1' },
    ] });
    expect(res.json.mock.calls[0][0].data).toEqual({ updated: 2 });
  });

  it('las alertas fallan con 404 si un producto ya no existe', async () => {
    db.product.findMany.mockResolvedValue([]);
    const res = response();
    await updateStockAlerts(request({ rows: [{ productId: 'p1', minStock: 1 }] }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(db.product.updateMany).not.toHaveBeenCalled();
  });

  it('cambiar la foto también queda en el historial', async () => {
    db.product.findUnique.mockResolvedValue({ id: 'p1', photoUrl: '/uploads/a.jpg' });
    db.product.update.mockResolvedValue({ id: 'p1', photoUrl: '/uploads/b.jpg' });
    await uploadProductPhoto(request({}, { id: 'p1' }, { file: { filename: 'b.jpg' } }), response());
    expect(db.productChange.createMany).toHaveBeenCalledWith({ data: [
      { field: 'photoUrl', oldValue: '/uploads/a.jpg', newValue: '/uploads/b.jpg', productId: 'p1', changedById: 'user-1' },
    ] });
  });
});

describe('lista y ficha de productos', () => {
  it('orden estable (el id desempata) y último conteo leído como dueño', async () => {
    const roles: (string | null | undefined)[] = [];
    db.stockCount.findFirst.mockImplementation(async () => {
      roles.push(dbRoleContext.getStore()?.dbRole);
      return { id: 'c1', createdAt: new Date(), createdBy: { id: 'u2', firstName: 'Ana', lastName: 'Ruiz' } };
    });
    db.product.findMany.mockResolvedValue([]);
    db.product.count.mockResolvedValue(0);
    const res = response();
    await dbRoleContext.run({ dbRole: 'emp_x' }, () => listProducts(request(), res));
    expect(db.product.findMany.mock.calls[0][0].orderBy).toEqual([{ brand: 'asc' }, { name: 'asc' }, { id: 'asc' }]);
    expect(roles).toEqual([null]);
    expect(res.json.mock.calls[0][0].lastCount).toMatchObject({ id: 'c1' });
  });

  it('sin conteos lastCount es null', async () => {
    db.stockCount.findFirst.mockResolvedValue(null);
    db.product.findMany.mockResolvedValue([]);
    db.product.count.mockResolvedValue(0);
    const res = response();
    await listProducts(request(), res);
    expect(res.json.mock.calls[0][0].lastCount).toBeNull();
  });

  it('la ficha dice cuándo se contó el producto por última vez', async () => {
    db.product.findUnique.mockResolvedValue({ id: 'p1' });
    db.stockCountItem.findFirst.mockResolvedValue({ stockCount: { id: 'c1', createdAt: 'x', createdBy: {} } });
    const res = response();
    await getProduct(request({}, { id: 'p1' }), res);
    expect(res.json.mock.calls[0][0].data.lastCount).toEqual({ id: 'c1', createdAt: 'x', createdBy: {} });
    // Sólo fecha y quién: no las unidades contadas.
    expect(db.stockCountItem.findFirst.mock.calls[0][0].select).toEqual({ stockCount: expect.anything() });
  });

  it('el historial de movimientos trae la baja con motivo si la persona ve conteos', async () => {
    db.inventoryMovement.findMany.mockResolvedValue([]);
    db.inventoryMovement.count.mockResolvedValue(0);
    await listMovements(request({}, { id: 'p1' }), response());
    expect(db.inventoryMovement.findMany.mock.calls[0][0].include.stockCountItem).toEqual({
      select: { countId: true, lossQuantity: true, lossReason: true },
    });
  });

  it('historial de cambios paginado, lo más reciente primero', async () => {
    db.productChange.findMany.mockResolvedValue([{ id: 'ch1' }]);
    db.productChange.count.mockResolvedValue(1);
    const res = response();
    await listProductChanges(request({}, { id: 'p1' }), res);
    const args = db.productChange.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ productId: 'p1' });
    expect(args.orderBy[0]).toEqual({ changedAt: 'desc' });
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [{ id: 'ch1' }], total: 1, totalPages: 1 });
  });
});
