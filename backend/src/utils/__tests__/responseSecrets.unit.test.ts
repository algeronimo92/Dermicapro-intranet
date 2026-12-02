import { stripSecrets } from '../responseSecrets';

describe('stripSecrets', () => {
  it('quita los hashes en cualquier nivel de la respuesta y deja lo demás', () => {
    const body = {
      id: 'order-1',
      patient: { id: 'p1', firstName: 'Ana', passwordHash: '$2b$12$abc', hasPortalAccess: true },
      createdBy: { id: 'u1', passwordHash: 'x', pinHash: 'y' },
      items: [{ user: { id: 'u2', tokenHash: 'z', email: 'a@b.c' } }],
    };

    expect(JSON.parse(JSON.stringify(body, stripSecrets))).toEqual({
      id: 'order-1',
      patient: { id: 'p1', firstName: 'Ana', hasPortalAccess: true },
      createdBy: { id: 'u1' },
      items: [{ user: { id: 'u2', email: 'a@b.c' } }],
    });
  });
});
