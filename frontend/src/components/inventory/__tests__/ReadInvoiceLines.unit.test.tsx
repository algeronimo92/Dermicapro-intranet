import { describe, expect, it, jest } from '@jest/globals';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReadInvoiceLines } from '../ReadInvoiceLines';
import type { ReadItem } from '../purchaseLines';
import type { Product } from '../../../services/inventory.service';

const product = (id: string, name: string, presentation: string | null = null): Product => ({
  id, name, brand: 'Marca', kind: 'supply', category: 'disposable', presentation, salePrice: null,
  stock: 3, minStock: 1, targetStock: null, photoUrl: null, barcode: null, isActive: true, createdAt: '', updatedAt: '',
});
const products = [product('p1', 'Guantes de nitrilo M', 'Caja x100'), product('p2', 'Jeringa', '5 ml')];

const item = (patch: Partial<ReadItem> = {}): ReadItem => ({
  key: 'b-0', description: 'GUANTES NITRILO M CJA X 100', quantity: 2, unit: 'CJA', code: null, unitsPerPackage: 100,
  productId: 'p1', source: 'match', presentationWarning: false, quantityText: '', packChoice: null, ...patch,
});

function Harness({ initial, onAccept }: { initial: ReadItem[]; onAccept: (item: ReadItem) => void }) {
  const [items, setItems] = useState(initial);
  return (
    <ReadInvoiceLines
      items={items} readTotal={initial.length} addedCount={0} products={products} inPurchase={new Set()}
      maxQuantity={100_000} canCreateProduct disabled={false} lastDismissed={null}
      onUpdate={(key, patch) => setItems(prev => prev.map(i => (i.key === key ? { ...i, ...patch } : i)))}
      onAccept={onAccept} onDismiss={() => undefined} onUndoDismiss={() => undefined}
      onDiscardAll={() => undefined} onNewProduct={() => undefined}
    />
  );
}

describe('ReadInvoiceLines', () => {
  it('lo propuesto por el sistema se marca y pide confirmar', () => {
    render(<Harness initial={[item({ unitsPerPackage: null, quantityText: '2' })]} onAccept={() => undefined} />);
    expect(screen.getByText(/Propuesto por el sistema/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar y agregar' })).toBeInTheDocument();
    // «Es nuevo» está aunque haya un producto propuesto.
    expect(screen.getByRole('button', { name: 'Es nuevo' })).toBeInTheDocument();
  });

  it('con empaque no agrega hasta responder por unidad o por caja, y no multiplica solo', () => {
    const onAccept = jest.fn<(item: ReadItem) => void>();
    render(<Harness initial={[item()]} onAccept={onAccept} />);

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y agregar' }));
    expect(onAccept).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/por unidad o por empaque/);

    fireEvent.click(screen.getByLabelText(/Por unidad: 2 × 100 = 200/));
    expect(screen.getByLabelText('Entran al stock')).toHaveValue('200');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y agregar' }));
    expect(onAccept).toHaveBeenCalledWith(expect.objectContaining({ quantityText: '200', packChoice: 'unit' }));
  });

  it('avisa que revise la presentación', () => {
    render(<Harness initial={[item({ presentationWarning: true, unitsPerPackage: null, quantityText: '2' })]} onAccept={() => undefined} />);
    expect(screen.getByText(/Revisa la presentación/)).toBeInTheDocument();
  });
});
