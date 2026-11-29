import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  ModuleDefinition,
  PrivilegeMatrix,
  RoleGrants,
  RolePrivileges,
} from '../../services/dbPrivileges.service';

// api.ts lee import.meta.env (lo pone Vite): se reemplaza el cliente HTTP antes
// de cargar el componente.
const post = jest.fn<(url: string, body: unknown) => Promise<unknown>>();
jest.unstable_mockModule('../../services/api', () => ({ default: { post, get: jest.fn(), put: jest.fn() } }));
const { actionName, describePair, grantDiff, missingPairs } = await import('../../services/dbPrivileges.service');
const { DbPrivilegesActions } = await import('../DbPrivilegesActions');

const tables = [
  { name: 'products', label: 'Productos', module: 'Inventario' },
  { name: 'inventory_movements', label: 'Movimientos de inventario', module: 'Inventario' },
  { name: 'stock_counts', label: 'Conteos de inventario', module: 'Inventario' },
  { name: 'stock_count_drafts', label: 'Conteos en curso (borradores)', module: 'Inventario' },
];

const modules: ModuleDefinition[] = [{
  key: 'inventory',
  label: 'Inventario',
  actions: [
    { key: 'view', label: 'Ver inventario', required: [['products', 'SELECT'], ['inventory_movements', 'SELECT']] },
    { key: 'counts', label: 'Ver conteos', required: [['products', 'SELECT'], ['inventory_movements', 'SELECT'], ['stock_counts', 'SELECT']] },
    {
      key: 'count',
      label: 'Registrar conteo',
      required: [
        ['products', 'SELECT'], ['products', 'UPDATE'], ['inventory_movements', 'SELECT'],
        ['stock_counts', 'SELECT'], ['stock_counts', 'INSERT'],
        ['stock_count_drafts', 'SELECT'], ['stock_count_drafts', 'INSERT'],
      ],
    },
  ],
}];

const viewOnly: RoleGrants = { products: ['SELECT'], inventory_movements: ['SELECT'] };

const matrix: PrivilegeMatrix = {
  tables,
  privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  modules,
  roles: [],
};

const role: RolePrivileges = {
  appRole: 'assistant',
  dbRole: 'app_assistant',
  displayName: 'Asistente',
  members: [],
  grants: viewOnly,
  access: { inventory: { view: true, counts: false, count: false } },
  system: { superuser: false, createDb: false, createRole: false, login: false, createInSchema: false },
};

describe('ayudas de privilegios por acción', () => {
  it('dice lo que falta con nombres de la pantalla', () => {
    const missing = missingPairs(viewOnly, modules[0].actions[2]);
    expect(missing.map(p => describePair(p, tables))).toEqual([
      'Modificar en Productos',
      'Leer en Conteos de inventario',
      'Crear en Conteos de inventario',
      'Leer en Conteos en curso (borradores)',
      'Crear en Conteos en curso (borradores)',
    ]);
  });

  it('nombra acciones y diferencias', () => {
    expect(actionName('inventory.counts', modules)).toBe('Inventario: Ver conteos');
    expect(actionName('otro.cosa', modules)).toBe('otro.cosa');
    expect(grantDiff({ products: ['SELECT', 'UPDATE'] }, { products: ['SELECT'], stock_counts: ['SELECT'] }, matrix.privileges))
      .toEqual({ added: [['stock_counts', 'SELECT']], removed: [['products', 'UPDATE']] });
  });
});

describe('DbPrivilegesActions', () => {
  beforeEach(() => post.mockReset());

  it('muestra el estado de cada acción sobre el borrador', () => {
    render(<DbPrivilegesActions matrix={matrix} role={role} draft={viewOnly} disabled={false} onDraftChange={() => {}} />);
    const view = screen.getByText('Ver inventario').closest('li')!;
    expect(within(view).getByText('Activa')).toBeInTheDocument();
    expect(within(view).getByRole('button', { name: /Quitar «Ver inventario»/ })).toBeInTheDocument();
    const count = screen.getByText('Registrar conteo').closest('li')!;
    expect(within(count).getByText(/Le falta: Modificar en Productos, Leer en Conteos de inventario, Crear en Conteos de inventario y 2 más/))
      .toBeInTheDocument();
  });

  it('«Dar esta acción» muestra lo que arrastra y sólo marca el borrador al confirmar', async () => {
    const after: RoleGrants = {
      ...viewOnly,
      products: ['SELECT', 'UPDATE'],
      stock_counts: ['SELECT', 'INSERT'],
      stock_count_drafts: ['SELECT', 'INSERT'],
    };
    post.mockResolvedValue({
      data: { data: { grants: after, alsoEnabled: ['inventory.counts'], alsoDisabled: [] } },
    });
    const onDraftChange = jest.fn();
    render(<DbPrivilegesActions matrix={matrix} role={role} draft={viewOnly} disabled={false} onDraftChange={onDraftChange} />);

    await userEvent.click(screen.getByRole('button', { name: /Dar «Registrar conteo»/ }));

    expect(post).toHaveBeenCalledWith('/db-privileges/action-preview', {
      grants: viewOnly, module: 'inventory', action: 'count', enabled: true,
    });
    expect(await screen.findByText('Inventario: Ver conteos')).toBeInTheDocument();
    expect(screen.getByText('+ Crear en Conteos en curso (borradores)')).toBeInTheDocument();
    expect(onDraftChange).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Marcar los cambios' }));
    expect(onDraftChange).toHaveBeenCalledWith(after);
  });

  it('si el cálculo falla, lo dice junto a la acción', async () => {
    post.mockRejectedValue(new Error('Network Error'));
    render(<DbPrivilegesActions matrix={matrix} role={role} draft={viewOnly} disabled={false} onDraftChange={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Dar «Registrar conteo»/ }));
    const count = screen.getByText('Registrar conteo').closest('li')!;
    expect(await within(count).findByRole('alert')).toHaveTextContent('No se pudo calcular qué privilegios cambian');
  });
});
