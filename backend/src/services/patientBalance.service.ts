import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';

/**
 * Único punto por el que las operaciones nuevas (devolución a saldo, retiro,
 * conclusión deshecha) mueven el saldo a favor de un paciente.
 *
 * Bloquea la fila del paciente (FOR UPDATE) antes de leer el saldo: dos
 * movimientos simultáneos pasan de a uno y el segundo ve el saldo que dejó el
 * primero. Sin el bloqueo, dos retiros a la vez leerían el mismo saldo y sólo
 * los frenaría el CHECK de la base, con un error 500.
 *
 * `delta` va con signo: positivo acredita, negativo descuenta. Si el saldo no
 * alcanza responde 409 y no cambia nada. Devuelve el saldo resultante, que es
 * lo que el llamador guarda como "saldo después" en su propio registro.
 *
 * Orden de bloqueos de quien la llame: orden de pago -> paquete -> paciente.
 * El paciente siempre al final, para no cruzarse con el registro de un pago.
 */
export async function adjustPatientBalance(
  tx: Prisma.TransactionClient,
  patientId: string,
  delta: Prisma.Decimal | number | string,
): Promise<Prisma.Decimal> {
  let change: Prisma.Decimal;
  try {
    change = new Prisma.Decimal(delta);
  } catch {
    throw new AppError('Monto de saldo inválido', 400);
  }
  // El saldo se guarda con céntimos: un tercio de sol no se puede acreditar.
  if (!change.isFinite() || !change.equals(change.toDecimalPlaces(2))) {
    throw new AppError('Monto de saldo inválido', 400);
  }

  const rows = await tx.$queryRaw<{ account_balance: Prisma.Decimal }[]>`
    SELECT account_balance FROM patients WHERE id = ${patientId} FOR UPDATE`;
  if (rows.length === 0) {
    throw new AppError('Paciente no encontrado', 404);
  }

  const current = new Prisma.Decimal(rows[0].account_balance);
  if (change.isZero()) return current;

  const next = current.plus(change);
  if (next.isNegative()) {
    throw new AppError(`El saldo disponible es S/ ${current.toFixed(2)}`, 409);
  }

  await tx.patient.update({ where: { id: patientId }, data: { accountBalance: next } });
  return next;
}
