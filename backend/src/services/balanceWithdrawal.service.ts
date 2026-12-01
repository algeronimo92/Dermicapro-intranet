import { PaymentMethod, Prisma } from '@prisma/client';
import prisma from '../config/database';
import { AppError } from '../middlewares/errorHandler';
import { adjustPatientBalance } from './patientBalance.service';

/**
 * Retiro de saldo a favor: dinero que la clínica le entrega al paciente contra
 * su saldo (efectivo, Yape, Plin o transferencia).
 *
 * Es un registro propio y no un pago: un pago no puede ser negativo, y uno
 * positivo contaría como ingreso en la caja. Devolver dinero son siempre dos
 * pasos y dos registros: primero el dinero pasa a saldo (al concluir un
 * tratamiento o cambiar de paquete) y después se retira aquí.
 *
 * Lo registran administración y personal médico; sólo administración lo anula,
 * y la anulación reintegra el saldo. La nota es obligatoria: es la única
 * constancia de a quién se entregó.
 */

type Decimal = Prisma.Decimal;

/** Cómo se entrega el dinero. Nunca «con saldo», y no se devuelve a tarjeta desde aquí. */
export const WITHDRAWAL_METHODS = ['cash', 'transfer', 'yape', 'plin'] as const;
export type WithdrawalMethod = typeof WITHDRAWAL_METHODS[number];

const NOTE_MAX_LENGTH = 500;
const money = (value: Decimal): number => value.toDecimalPlaces(2).toNumber();

export interface WithdrawalInput {
  amount: Decimal;
  method: WithdrawalMethod;
  note: string;
  clientRequestId: string;
}

function parseText(value: unknown, missing: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') throw new AppError(missing, 400);
  if (text.length > NOTE_MAX_LENGTH) throw new AppError(`El texto no puede pasar de ${NOTE_MAX_LENGTH} caracteres`, 400);
  return text;
}

export function parseWithdrawalInput(body: unknown): WithdrawalInput {
  const raw = (body ?? {}) as Record<string, unknown>;

  let amount: Decimal;
  try {
    amount = new Prisma.Decimal(typeof raw.amount === 'number' || typeof raw.amount === 'string' ? raw.amount : NaN);
  } catch {
    throw new AppError('Monto inválido', 400);
  }
  if (!amount.isFinite() || !amount.greaterThan(0)) throw new AppError('El monto debe ser mayor a 0', 400);
  if (!amount.equals(amount.toDecimalPlaces(2))) throw new AppError('El monto no puede tener más de dos decimales', 400);

  if (typeof raw.method !== 'string' || !(WITHDRAWAL_METHODS as readonly string[]).includes(raw.method)) {
    throw new AppError('El dinero se entrega en efectivo, Yape, Plin o transferencia', 400);
  }

  const { clientRequestId } = raw;
  if (typeof clientRequestId !== 'string' || clientRequestId.length < 8 || clientRequestId.length > 64 || !/^[\w-]+$/.test(clientRequestId)) {
    throw new AppError('El identificador de la operación no es válido: recargue la página e inténtelo de nuevo', 400);
  }

  return {
    amount,
    method: raw.method as WithdrawalMethod,
    note: parseText(raw.note, 'Escriba a quién se entregó el dinero y la referencia de la operación'),
    clientRequestId,
  };
}

const RESULT_FIELDS = {
  id: true, patientId: true, amount: true, method: true, balanceAfter: true, note: true,
  createdAt: true, voidedAt: true, voidReason: true, voidBalanceAfter: true,
} satisfies Prisma.BalanceWithdrawalSelect;

type StoredWithdrawal = Prisma.BalanceWithdrawalGetPayload<{ select: typeof RESULT_FIELDS }>;

export interface WithdrawalResult {
  id: string;
  patientId: string;
  amount: number;
  method: PaymentMethod;
  note: string;
  createdAt: Date;
  /** Saldo a favor del paciente tras esta operación. */
  accountBalance: number;
  voided: boolean;
  /** true: este retiro ya se había guardado; se devuelve lo guardado. */
  replayed: boolean;
}

function toResult(withdrawal: StoredWithdrawal, replayed: boolean): WithdrawalResult {
  return {
    id: withdrawal.id,
    patientId: withdrawal.patientId,
    amount: money(withdrawal.amount),
    method: withdrawal.method,
    note: withdrawal.note,
    createdAt: withdrawal.createdAt,
    accountBalance: money(withdrawal.voidBalanceAfter ?? withdrawal.balanceAfter),
    voided: withdrawal.voidedAt !== null,
    replayed,
  };
}

/**
 * El retiro que esta persona ya registró con ese identificador, si existe: un
 * doble clic o un reintento tras una respuesta perdida no saca dinero dos
 * veces. Si el identificador se usó con otros datos, es un error.
 */
async function findReplay(userId: string, patientId: string, input: WithdrawalInput): Promise<WithdrawalResult | null> {
  const existing = await prisma.balanceWithdrawal.findUnique({
    where: { createdById_clientRequestId: { createdById: userId, clientRequestId: input.clientRequestId } },
    select: RESULT_FIELDS,
  });
  if (!existing) return null;
  if (existing.patientId !== patientId || !existing.amount.equals(input.amount) || existing.method !== input.method) {
    throw new AppError('Esta operación ya se registró con otros datos: recargue la página', 409);
  }
  return toResult(existing, true);
}

function isClientRequestConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const text = `${error.message} ${error.meta ? JSON.stringify(error.meta) : ''}`;
  return text.includes('client_request') || text.includes('clientRequestId');
}

/**
 * Registra la entrega de dinero y descuenta el saldo, con la fila del paciente
 * bloqueada: dos retiros simultáneos pasan de a uno y el segundo ve el saldo
 * que dejó el primero. Si el saldo no alcanza responde 409 «El saldo
 * disponible es S/ X» y no guarda nada.
 */
export async function createBalanceWithdrawal(userId: string, patientId: string, input: WithdrawalInput): Promise<WithdrawalResult> {
  const replayed = await findReplay(userId, patientId, input);
  if (replayed) return replayed;
  try {
    return await prisma.$transaction(async (tx) => {
      const balanceAfter = await adjustPatientBalance(tx, patientId, input.amount.negated());
      const withdrawal = await tx.balanceWithdrawal.create({
        data: {
          patientId,
          amount: input.amount,
          method: input.method,
          balanceAfter,
          note: input.note,
          createdById: userId,
          clientRequestId: input.clientRequestId,
        },
        select: RESULT_FIELDS,
      });
      console.log(JSON.stringify({
        event: 'balance_withdrawn',
        withdrawal_id: withdrawal.id,
        patient_id: patientId,
        amount: input.amount.toFixed(2),
        method: input.method,
        balance_after: balanceAfter.toFixed(2),
      }));
      return toResult(withdrawal, false);
    });
  } catch (error) {
    // Dos envíos idénticos a la vez: el segundo chocó con el índice único. El
    // choque se resuelve fuera de la transacción, que ya se deshizo.
    if (!isClientRequestConflict(error)) throw error;
    const saved = await findReplay(userId, patientId, input);
    if (saved) return saved;
    throw error;
  }
}

/**
 * Anula un retiro (sólo administración): el dinero vuelve al saldo a favor. El
 * retiro no se borra: queda con quién lo anuló, cuándo y por qué.
 */
export async function voidBalanceWithdrawal(userId: string, withdrawalId: string, rawReason: unknown): Promise<WithdrawalResult> {
  const reason = parseText(rawReason, 'Indique por qué se anula el retiro');
  return prisma.$transaction(async (tx) => {
    // Con el retiro bloqueado: dos anulaciones a la vez no reintegran dos veces.
    const rows = await tx.$queryRaw<{ patient_id: string; amount: Decimal; voided_at: Date | null }[]>`
      SELECT patient_id, amount, voided_at FROM balance_withdrawals WHERE id = ${withdrawalId} FOR UPDATE`;
    if (rows.length === 0) throw new AppError('Retiro no encontrado', 404);
    const [row] = rows;
    if (row.voided_at) throw new AppError('Este retiro ya fue anulado', 409);

    const balanceAfter = await adjustPatientBalance(tx, row.patient_id, new Prisma.Decimal(row.amount));
    const withdrawal = await tx.balanceWithdrawal.update({
      where: { id: withdrawalId },
      data: { voidedAt: new Date(), voidedById: userId, voidReason: reason, voidBalanceAfter: balanceAfter },
      select: RESULT_FIELDS,
    });
    console.log(JSON.stringify({
      event: 'balance_withdrawal_voided',
      withdrawal_id: withdrawalId,
      patient_id: row.patient_id,
      amount: new Prisma.Decimal(row.amount).toFixed(2),
      balance_after: balanceAfter.toFixed(2),
      reason,
    }));
    return toResult(withdrawal, false);
  });
}
