import { Request, Response } from 'express';
import { dbRoleContext } from '../../config/dbRoleContext';
import { dbPrivilegeErrors } from '../dbPrivilegeErrors';

function fakeResponse() {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    locals: {},
    status(code: number) { sent.status = code; return res; },
    json(body: unknown) { sent.body = body; return res; },
  };
  return { res: res as unknown as Response, sent };
}

describe('dbPrivilegeErrors', () => {
  it('convierte un 500 por privilegios en 403 con mensaje claro', () => {
    const { res, sent } = fakeResponse();
    dbPrivilegeErrors({} as Request, res, () => undefined);
    dbRoleContext.run({ dbRole: 'app_sales', deniedTable: 'patients' }, () => {
      res.status(500).json({ error: 'Error al obtener pacientes' });
    });
    expect(sent.status).toBe(403);
    expect(sent.body).toMatchObject({ code: 'DB_PRIVILEGE_DENIED', table: 'patients' });
    expect((sent.body as { error: string }).error).toContain('Pacientes');
  });

  it('deja intactos los 500 que no son de privilegios', () => {
    const { res, sent } = fakeResponse();
    dbPrivilegeErrors({} as Request, res, () => undefined);
    dbRoleContext.run({ dbRole: 'app_sales' }, () => {
      res.status(500).json({ error: 'otro error' });
    });
    expect(sent).toEqual({ status: 500, body: { error: 'otro error' } });
  });

  it('no altera respuestas exitosas', () => {
    const { res, sent } = fakeResponse();
    dbPrivilegeErrors({} as Request, res, () => undefined);
    dbRoleContext.run({ dbRole: 'app_sales', deniedTable: 'patients' }, () => {
      res.status(200).json({ ok: true });
    });
    expect(sent).toEqual({ status: 200, body: { ok: true } });
  });
});

describe('dbPrivilegeErrors: CHECK incumplido', () => {
  it('convierte en 409 explicado el 500 de una reserva anulada cuyo saldo ya se gastó', () => {
    const { res, sent } = fakeResponse();
    dbPrivilegeErrors({} as Request, res, () => undefined);
    dbRoleContext.run({ dbRole: null, checkViolation: 'patients_account_balance_non_negative_check' }, () => {
      res.status(500).json({ error: 'Error al anular pago' });
    });
    expect(sent.status).toBe(409);
    expect(sent.body).toEqual({
      error: 'El saldo a favor del paciente no alcanza para esta operación',
      message: 'El saldo a favor del paciente no alcanza para esta operación',
      code: 'DB_CHECK_VIOLATION',
      constraint: 'patients_account_balance_non_negative_check',
    });
  });

  it('un CHECK sin mensaje propio recibe el genérico, con su nombre para soporte', () => {
    const { res, sent } = fakeResponse();
    dbPrivilegeErrors({} as Request, res, () => undefined);
    dbRoleContext.run({ dbRole: 'app_sales', checkViolation: 'payments_amount_paid_positive_check' }, () => {
      res.status(500).json({ error: 'Error al crear pago' });
    });
    expect(sent.status).toBe(409);
    expect(sent.body).toMatchObject({ code: 'DB_CHECK_VIOLATION', constraint: 'payments_amount_paid_positive_check' });
    expect((sent.body as { error: string }).error).toMatch(/dejaría un dato inválido/);
  });

  it('no toca una respuesta que el controlador ya explicó (4xx) aunque hubiera un CHECK', () => {
    const { res, sent } = fakeResponse();
    dbPrivilegeErrors({} as Request, res, () => undefined);
    dbRoleContext.run({ dbRole: null, checkViolation: 'patients_account_balance_non_negative_check' }, () => {
      res.status(409).json({ error: 'El saldo de este abono ya se usó; no se puede anular' });
    });
    expect(sent).toEqual({ status: 409, body: { error: 'El saldo de este abono ya se usó; no se puede anular' } });
  });

  it('si además faltan privilegios, manda el 403', () => {
    const { res, sent } = fakeResponse();
    dbPrivilegeErrors({} as Request, res, () => undefined);
    dbRoleContext.run({ dbRole: 'app_sales', deniedTable: 'patients', checkViolation: 'x' }, () => {
      res.status(500).json({ error: 'Error' });
    });
    expect(sent.status).toBe(403);
    expect(sent.body).toMatchObject({ code: 'DB_PRIVILEGE_DENIED' });
  });
});
