import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { lockPackageCommissions, SYSTEM_CANCEL_REASON } from './commission.service';
import { lockPaymentOrder, recalculatePaymentOrder } from './paymentOrderBalance.service';

/**
 * Precio pactado de un paquete vendido: el que se negocia con el paciente antes
 * de empezar (desde «Editar cita» o al generar la orden de pago).
 *
 * Deja de poder cambiarse en cuanto el paquete tiene algo que depende de ese
 * precio: una sesión realizada, la comisión de quien lo vendió, un pago en su
 * orden, un ajuste o la conclusión. Si se pudiera, bastaría bajar el precio
 * antes de una devolución para fabricar su monto, y la base de la comisión se
 * movería sin dejar rastro.
 */

const PRICE_LOCKED_MESSAGE =
  'El precio de este tratamiento ya no se puede cambiar: tiene pagos, sesiones realizadas, comisión o ya fue concluido';

/** Precio en soles con céntimos, cero o más. */
function parsePrice(value: unknown): Prisma.Decimal {
  let price: Prisma.Decimal;
  try {
    price = new Prisma.Decimal(typeof value === 'number' || typeof value === 'string' ? value : NaN);
  } catch {
    throw new AppError('Precio inválido', 400);
  }
  if (!price.isFinite() || price.isNegative()) throw new AppError('El precio debe ser mayor o igual a 0', 400);
  if (!price.equals(price.toDecimalPlaces(2))) throw new AppError('El precio no puede tener más de dos decimales', 400);
  return price;
}

/** Por qué el precio del paquete ya no se puede tocar (null = se puede). */
async function priceLockReason(
  tx: Prisma.TransactionClient,
  instance: { id: string; paymentOrderId: string | null; concludedAt: Date | null },
): Promise<string | null> {
  if (instance.concludedAt) return 'concluded';

  // Una consulta tras otra: dentro de una transacción hay una sola conexión.
  const attended = await tx.session.count({
    where: { serviceInstanceId: instance.id, deletedAt: null, appointment: { status: 'attended' } },
  });
  if (attended > 0) return 'attended_sessions';

  // Cualquier comisión del paquete, salvo la que el sistema canceló al
  // deshacerse la atención (ya no hay nada calculado sobre este precio).
  const commissions = await tx.commission.count({
    where: {
      serviceInstanceId: instance.id,
      OR: [
        { systemCancelReason: null },
        { systemCancelReason: { not: SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED } },
      ],
    },
  });
  if (commissions > 0) return 'commission';

  if ((await tx.serviceInstanceAdjustment.count({ where: { serviceInstanceId: instance.id } })) > 0) return 'adjustment';

  if (instance.paymentOrderId) {
    const payments = await tx.payment.count({ where: { paymentOrderId: instance.paymentOrderId, voidedAt: null } });
    if (payments > 0) return 'payments';
  }
  return null;
}

export interface NegotiatedPriceInput {
  serviceInstanceId: string;
  /** Paciente de la cita o de la orden desde la que se pide el cambio. */
  patientId: string;
  finalPrice: unknown;
}

/**
 * Cambia el precio pactado de un paquete vendido, si todavía se puede, y deja
 * su orden de pago recalculada. `discount` siempre queda como precio de lista
 * menos precio final.
 *
 * Pedir el mismo precio que ya tiene no hace nada (los formularios reenvían el
 * precio aunque no haya cambiado, y eso no debe chocar con el candado).
 *
 * Devuelve si cambió algo.
 */
export async function setNegotiatedPrice(tx: Prisma.TransactionClient, input: NegotiatedPriceInput): Promise<boolean> {
  const finalPrice = parsePrice(input.finalPrice);

  const found = await tx.serviceInstance.findUnique({
    where: { id: input.serviceInstanceId },
    select: { id: true, patientId: true, paymentOrderId: true },
  });
  if (!found) throw new AppError('Tratamiento no encontrado', 404);
  if (found.patientId !== input.patientId) throw new AppError('El tratamiento no es de este paciente', 400);

  // Bloqueos en el orden de todo el sistema: orden de pago -> paquete. El del
  // paquete es el mismo turno que toma «Atender» para crear la comisión, así
  // que una atención simultánea espera y no se cuela tras la comprobación.
  if (found.paymentOrderId) await lockPaymentOrder(tx, found.paymentOrderId);
  await lockPackageCommissions(tx, [found.id]);

  const instance = await tx.serviceInstance.findUniqueOrThrow({
    where: { id: found.id },
    select: { id: true, paymentOrderId: true, concludedAt: true, originalPrice: true, finalPrice: true },
  });
  if (instance.paymentOrderId !== found.paymentOrderId) {
    throw new AppError('El tratamiento cambió mientras se guardaba. Vuelva a intentarlo', 409);
  }
  if (finalPrice.equals(instance.finalPrice)) return false;

  if (await priceLockReason(tx, instance)) {
    throw new AppError(PRICE_LOCKED_MESSAGE, 409);
  }

  await tx.serviceInstance.update({
    where: { id: instance.id },
    data: { finalPrice, discount: instance.originalPrice.minus(finalPrice) },
  });
  if (instance.paymentOrderId) await recalculatePaymentOrder(tx, instance.paymentOrderId);
  return true;
}
