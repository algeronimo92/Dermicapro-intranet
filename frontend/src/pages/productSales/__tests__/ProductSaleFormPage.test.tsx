import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { TextDecoder, TextEncoder } from 'node:util';

// react-router usa TextEncoder, que jsdom no trae.
Object.assign(globalThis, { TextEncoder, TextDecoder });
const { MemoryRouter, Route, Routes } = await import('react-router-dom');

// api.ts lee import.meta.env (lo pone Vite): se reemplaza el cliente HTTP.
const get = jest.fn<(url: string, config?: unknown) => Promise<unknown>>();
const post = jest.fn<(url: string, body: unknown) => Promise<unknown>>();
jest.unstable_mockModule('../../../services/api', () => ({ default: { get, post, put: jest.fn(), patch: jest.fn() } }));
jest.unstable_mockModule('../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', firstName: 'Estefany', lastName: 'Ríos', role: { name: 'assistant', displayName: 'Asistente' } },
    modules: { productSales: { view: true, sell: true, void: false } },
  }),
}));
// Las plantillas traen el skeleton con su CSS (Jest no carga CSS): se usa una plantilla mínima.
jest.unstable_mockModule('../../../components/templates', () => ({
  PageDetailLayout: ({ title, isLoading, children }: { title: string; isLoading: boolean; children: ReactNode }) =>
    (isLoading ? <p>Cargando</p> : <section><h1>{title}</h1>{children}</section>),
}));
const { ProductSaleFormPage } = await import('../ProductSaleFormPage');

const products = [
  { id: 'p1', name: 'Protector solar 50', brand: 'Avène', presentation: '50 ml', category: 'sunscreen', salePrice: 25, stock: 3, photoUrl: null, barcode: '7750001' },
  { id: 'p2', name: 'Sérum vitamina C', brand: null, presentation: null, category: 'serum', salePrice: 80, stock: 0, photoUrl: null, barcode: null },
];

const renderPage = () => render(
  <MemoryRouter initialEntries={['/product-sales/new']}>
    <Routes>
      <Route path="/product-sales/new" element={<ProductSaleFormPage />} />
      <Route path="/product-sales/:id" element={<p>Detalle de la venta</p>} />
    </Routes>
  </MemoryRouter>,
);

describe('ProductSaleFormPage', () => {
  beforeEach(() => {
    localStorage.clear();
    get.mockReset();
    post.mockReset();
    get.mockResolvedValue({ data: { data: products, commissionPerUnit: 5 } });
  });

  it('agrega por código de barras, no deja cobrar hasta que los pagos cuadren y registra la venta', async () => {
    const user = userEvent.setup();
    renderPage();
    const search = await screen.findByLabelText('Buscar o escanear');
    await user.type(search, '7750001{Enter}');
    await user.type(search, '7750001{Enter}');

    expect(screen.getByLabelText(/Unidades de Protector solar 50/)).toHaveValue('2');
    expect(screen.getByText(/Falta S\/\s?50\.00/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revisar y cobrar' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /Cobrar todo/ }));
    expect(screen.getByText('Cuadra con el total')).toBeInTheDocument();

    post.mockResolvedValue({ data: { data: { id: 's1' }, message: 'Venta registrada' } });
    await user.click(screen.getByRole('button', { name: 'Revisar y cobrar' }));
    await user.click(await screen.findByRole('button', { name: /Registrar venta de/ }));

    expect(await screen.findByText('Detalle de la venta')).toBeInTheDocument();
    const [url, body] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe('/product-sales');
    expect(body).toMatchObject({ items: [{ productId: 'p1', quantity: 2 }], payments: [{ method: 'cash', amount: 50 }] });
    expect(body).not.toHaveProperty('sellerId');
    expect(String(body.clientRequestId)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it('no suma más que el stock y no agrega un producto agotado', async () => {
    const user = userEvent.setup();
    renderPage();
    const search = await screen.findByLabelText('Buscar o escanear');
    await user.type(search, 'protector');
    await user.click(screen.getByRole('button', { name: /Protector solar 50/ }));
    await user.click(screen.getByRole('button', { name: 'Agregar una unidad de Protector solar 50' }));
    await user.click(screen.getByRole('button', { name: 'Agregar una unidad de Protector solar 50' }));
    expect(screen.getByLabelText(/Unidades de Protector solar 50/)).toHaveValue('3');
    expect(screen.getByRole('button', { name: 'Agregar una unidad de Protector solar 50' })).toBeDisabled();

    await user.type(search, 'serum');
    expect(screen.getByRole('button', { name: /Sérum vitamina C/ })).toBeDisabled();
  });

  it('marca las líneas sin stock suficiente cuando el servidor responde 409', async () => {
    const user = userEvent.setup();
    renderPage();
    const search = await screen.findByLabelText('Buscar o escanear');
    await user.type(search, '7750001{Enter}');
    await user.type(search, '7750001{Enter}');
    await user.click(screen.getByRole('button', { name: /Cobrar todo/ }));

    post.mockRejectedValue({
      response: { status: 409, data: { error: 'Stock insuficiente', shortages: [{ productId: 'p1', name: 'Protector solar 50', requested: 2, stock: 1 }] } },
    });
    await user.click(screen.getByRole('button', { name: 'Revisar y cobrar' }));
    await user.click(await screen.findByRole('button', { name: /Registrar venta de/ }));

    expect(await screen.findByText('Solo quedan 1.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('No alcanza el stock de «Protector solar 50» (quedan 1)');
    expect(screen.getByRole('button', { name: 'Revisar y cobrar' })).toBeDisabled();
  });
});
