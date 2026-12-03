import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { ROLES } from '../constants/roles';
import { soldPackageSnapshot } from './servicePackagePricing';
import { SALE_ORIGIN } from './appointmentInterest.service';
import { adjustPatientBalance } from './patientBalance.service';

type Tx = Prisma.TransactionClient;
type Decimal = Prisma.Decimal;

/**
 * Golden offer: un conjunto de paquetes de servicios distintos que se vende
 * junto, con alguno de regalo (reglas del dueño, 2026-12-02; hoy hay una:
 * bioestimulador + 1 sesión de HIFU de regalo).
 *
 *  - Sólo la vende el personal de cabina (médico, asistentes y administración),
 *    con la cita en atención y con una opción propia: cambiar un servicio por
 *    otro NO es una golden offer.
 *  - Se cobra una separación mínima al venderla (`minReservation`).
 *  - El regalo va en S/ 0 y no genera comisión. Si ya se hizo y el paciente
 *    abandona lo pagado, se cobra a precio de lista (packageAdjustment.service.ts);
 *    si no lo quiere, se concluye como «el cliente desistió del regalo».
 *  - Comisión: `commissionTotal` en total. Quien separó la cita cobra lo de su
 *    servicio de interés y quien vendió la oferta en cabina, el resto
 *    (commission.service.ts).
 */

/** Quién puede vender una golden offer: el personal de cabina, nunca un vendedor. */
export const GOLDEN_OFFER_SELLER_ROLES: readonly string[] = [ROLES.ADMIN, ROLES.MEDICAL_STAFF, ROLES.ASSISTANT];

/** Con qué se puede pagar la separación (el saldo a favor no: es un cobro nuevo). */
const RESERVATION_METHODS = ['cash', 'card', 'transfer', 'yape', 'plin'] as const;
type ReservationMethod = typeof RESERVATION_METHODS[number];

export const GOLDEN_OFFER_INCLUDE = {
  items: {
    orderBy: { position: 'asc' },
    include: {
      servicePackage: {
        select: {
          id: true, label: true, sessions: true, price: true, isActive: true, deletedAt: true,
          service: { select: { id: true, name: true, isActive: true, deletedAt: true } },
        },
      },
    },
  },
} satisfies Prisma.GoldenOfferInclude;

type OfferWithItems = Prisma.GoldenOfferGetPayload<{ include: typeof GOLDEN_OFFER_INCLUDE }>;

const packageLabel = (pkg: { label: string | null; sessions: number }): string =>
  pkg.label || (pkg.sessions === 1 ? 'Individual' : `x${pkg.sessions}`);

/** La oferta como la pintan las pantallas: precio total, qué incluye y qué es regalo. */
export function presentGoldenOffer(offer: OfferWithItems) {
  const items = offer.items.map((item) => ({
    id: item.id,
    servicePackageId: item.servicePackageId,
    serviceName: item.servicePackage.service.name,
    packageLabel: packageLabel(item.servicePackage),
    sessions: item.servicePackage.sessions,
    price: Number(item.price),
    /** Lo que cuesta ese paquete fuera de la oferta. */
    listPrice: Number(item.servicePackage.price),
    isGift: item.isGift,
  }));
  return {
    id: offer.id,
    name: offer.name,
    price: items.reduce((sum, item) => sum + item.price, 0),
    minReservation: Number(offer.minReservation),
    commissionTotal: Number(offer.commissionTotal),
    isActive: offer.isActive,
    items,
  };
}

export async function listGoldenOffers(db: Tx, options: { includeInactive?: boolean } = {}) {
  const offers = await db.goldenOffer.findMany({
    where: { deletedAt: null, ...(options.includeInactive ? {} : { isActive: true }) },
    include: GOLDEN_OFFER_INCLUDE,
    orderBy: { createdAt: 'asc' },
  });
  return offers.map(presentGoldenOffer);
}

// ---------------------------------------------------------------------------
// Catálogo (administración)
// ---------------------------------------------------------------------------

function amount(value: unknown, what: string): number {
  const parsed = typeof value === 'number' ? value : Number(typeof value === 'string' && value.trim() !== '' ? value : NaN);
  if (!Number.isFinite(parsed) || parsed < 0) throw new AppError(`${what} debe ser un monto de 0 o más`, 400);
  return Math.round(parsed * 100) / 100;
}

export interface GoldenOfferInput {
  name: string;
  minReservation: number;
  commissionTotal: number;
  isActive: boolean;
  items: { servicePackageId: string; price: number; isGift: boolean }[];
}

export function parseGoldenOfferInput(body: unknown): GoldenOfferInput {
  const data = (body ?? {}) as Record<string, unknown>;
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (!name) throw new AppError('Indique el nombre de la golden offer', 400);
  if (name.length > 120) throw new AppError('El nombre no puede pasar de 120 caracteres', 400);

  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items = rawItems.map((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    if (typeof item.servicePackageId !== 'string' || !item.servicePackageId) {
      throw new AppError('Cada servicio de la golden offer debe indicar su paquete', 400);
    }
    const isGift = item.isGift === true;
    const price = isGift ? 0 : amount(item.price, 'El precio de cada servicio de la golden offer');
    return { servicePackageId: item.servicePackageId, price, isGift };
  });
  const charged = items.filter((item) => !item.isGift).length;
  if (charged === 0) {
    throw new AppError('La golden offer debe incluir al menos un servicio que se cobre', 400);
  }
  // La comisión de la oferta y el cobro del regalo cuelgan de lo que se cobra:
  // con dos servicios cobrados se pagaría la comisión dos veces.
  if (charged > 1) {
    throw new AppError('La golden offer lleva un solo servicio que se cobra; los demás van de regalo', 400);
  }
  if (new Set(items.map((item) => item.servicePackageId)).size !== items.length) {
    throw new AppError('Un mismo paquete no puede ir dos veces en la golden offer', 400);
  }

  return {
    name,
    minReservation: amount(data.minReservation, 'La separación mínima'),
    commissionTotal: amount(data.commissionTotal, 'La comisión'),
    isActive: data.isActive !== false,
    items,
  };
}

async function assertPackagesSellable(tx: Tx, input: GoldenOfferInput): Promise<void> {
  const packages = await tx.servicePackage.findMany({
    where: { id: { in: input.items.map((item) => item.servicePackageId) } },
    select: { id: true, isActive: true, deletedAt: true, service: { select: { isActive: true, deletedAt: true } } },
  });
  const sellable = new Set(
    packages
      .filter((pkg) => pkg.isActive && !pkg.deletedAt && pkg.service.isActive && !pkg.service.deletedAt)
      .map((pkg) => pkg.id),
  );
  if (input.items.some((item) => !sellable.has(item.servicePackageId))) {
    throw new AppError('La golden offer sólo puede incluir paquetes activos del catálogo', 400);
  }
}

export async function createGoldenOffer(tx: Tx, input: GoldenOfferInput) {
  await assertPackagesSellable(tx, input);
  const offer = await tx.goldenOffer.create({
    data: {
      name: input.name,
      minReservation: input.minReservation,
      commissionTotal: input.commissionTotal,
      isActive: input.isActive,
      items: { create: input.items.map((item, position) => ({ ...item, position })) },
    },
    include: GOLDEN_OFFER_INCLUDE,
  });
  return presentGoldenOffer(offer);
}

/** Las ventas ya hechas guardan su propia copia de precios, mínimo y comisión: editar no las cambia. */
export async function updateGoldenOffer(tx: Tx, id: string, input: GoldenOfferInput) {
  const existing = await tx.goldenOffer.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
  if (!existing) throw new AppError('Golden offer no encontrada', 404);
  await assertPackagesSellable(tx, input);
  await tx.goldenOfferItem.deleteMany({ where: { goldenOfferId: id } });
  const offer = await tx.goldenOffer.update({
    where: { id },
    data: {
      name: input.name,
      minReservation: input.minReservation,
      commissionTotal: input.commissionTotal,
      isActive: input.isActive,
      items: { create: input.items.map((item, position) => ({ ...item, position })) },
    },
    include: GOLDEN_OFFER_INCLUDE,
  });
  return presentGoldenOffer(offer);
}

export async function deleteGoldenOffer(tx: Tx, id: string): Promise<void> {
  const { count } = await tx.goldenOffer.updateMany({
    where: { id, deletedAt: null },
    data: { deletedAt: new Date(), isActive: false },
  });
  if (count === 0) throw new AppError('Golden offer no encontrada', 404);
}

// ---------------------------------------------------------------------------
// La venta (personal de cabina, desde la cita en atención)
// ---------------------------------------------------------------------------

export interface GoldenOfferSaleRequest {
  goldenOfferId: string;
  reservationAmount: number;
  reservationPaymentMethod: ReservationMethod;
  /** Lo que se cobra de la oferta se hace hoy, en esta misma cita (su sesión 1). */
  scheduleToday: boolean;
}

/** `sessionOperations.goldenOffer` de Editar cita; null si la petición no vende ninguna. */
export function parseGoldenOfferSale(value: unknown): GoldenOfferSaleRequest | null {
  if (value === undefined || value === null) return null;
  const data = value as Record<string, unknown>;
  if (typeof data.goldenOfferId !== 'string' || !data.goldenOfferId) {
    throw new AppError('Indique qué golden offer se vende', 400);
  }
  const method = data.reservationPaymentMethod;
  if (!(RESERVATION_METHODS as readonly unknown[]).includes(method)) {
    throw new AppError('Indique con qué se pagó la separación: efectivo, tarjeta, transferencia, Yape o Plin', 400);
  }
  const reservationAmount = amount(data.reservationAmount, 'La separación');
  return {
    goldenOfferId: data.goldenOfferId,
    reservationAmount,
    reservationPaymentMethod: method as ReservationMethod,
    scheduleToday: data.scheduleToday === true,
  };
}

export function assertCanSellGoldenOffer(roleName: string | undefined, appointmentStatus: string): void {
  if (!roleName || !GOLDEN_OFFER_SELLER_ROLES.includes(roleName)) {
    throw new AppError('La golden offer sólo la vende el personal de cabina', 403);
  }
  if (appointmentStatus !== 'in_progress') {
    throw new AppError('La golden offer se vende con el paciente en atención', 409);
  }
}

export interface SoldGoldenOffer {
  saleId: string;
  /** Los paquetes creados; `scheduledToday` = quedó con su sesión 1 en esta cita. */
  packages: { id: string; isGift: boolean; scheduledToday: boolean }[];
}

/**
 * Vende la oferta: cobra la separación (un abono que queda como saldo a favor
 * del paciente), anota la venta y crea un paquete por cada servicio
 * incluido, con su precio dentro de la oferta. Los paquetes son venta en
 * cabina de quien la vende.
 *
 * Con `scheduleToday`, lo que se cobra queda con su primera sesión en esta
 * cita; el resto (y siempre el regalo) queda como tratamiento pendiente para
 * agendarlo después.
 *
 * El llamador tiene la cita bloqueada y ya comprobó quién vende y el estado
 * (assertCanSellGoldenOffer).
 */
export async function sellGoldenOffer(
  tx: Tx,
  params: { appointmentId: string; patientId: string; soldById: string; request: GoldenOfferSaleRequest },
): Promise<SoldGoldenOffer> {
  const { appointmentId, patientId, soldById, request } = params;
  const offer = await tx.goldenOffer.findFirst({
    where: { id: request.goldenOfferId, deletedAt: null, isActive: true },
    include: { items: { orderBy: { position: 'asc' }, include: { servicePackage: true } } },
  });
  if (!offer) throw new AppError('Esa golden offer ya no está disponible', 404);
  // Un doble envío del formulario no vende dos veces (el llamador tiene la cita bloqueada).
  const alreadySold = await tx.goldenOfferSale.findFirst({ where: { appointmentId }, select: { id: true } });
  if (alreadySold) throw new AppError('En esta cita ya se vendió una golden offer', 409);
  if (offer.items.some((item) => !item.servicePackage.isActive || item.servicePackage.deletedAt)) {
    throw new AppError('La golden offer incluye un servicio que ya no se vende. Avise a administración', 409);
  }
  if (new Prisma.Decimal(request.reservationAmount).lessThan(offer.minReservation)) {
    throw new AppError(
      `Esta golden offer se separa con al menos S/ ${offer.minReservation.toFixed(2)}`,
      400,
    );
  }
  const total = offer.items.reduce((sum, item) => sum.plus(item.price), new Prisma.Decimal(0));
  if (total.lessThan(request.reservationAmount)) {
    throw new AppError(`La separación no puede pasar del precio de la oferta (S/ ${total.toFixed(2)})`, 400);
  }

  // La separación es un abono a saldo (`account_credit`), no la «reserva» de la
  // cita: una cita admite una sola reserva viva (índice único) y la de hoy
  // suele tenerla ya, pagada al separarla. La venta recuerda en qué cita fue.
  const payment = await tx.payment.create({
    data: {
      patientId,
      amountPaid: request.reservationAmount,
      paymentMethod: request.reservationPaymentMethod,
      paymentType: 'account_credit',
      notes: `Separación de golden offer: ${offer.name}`,
      createdById: soldById,
    },
    select: { id: true },
  });
  const sale = await tx.goldenOfferSale.create({
    data: {
      goldenOfferId: offer.id,
      patientId,
      appointmentId,
      soldById,
      reservationPaymentId: payment.id,
      minReservation: offer.minReservation,
      commissionTotal: offer.commissionTotal,
    },
    select: { id: true },
  });

  const packages: SoldGoldenOffer['packages'] = [];
  for (const item of offer.items) {
    const listPrice: Decimal = item.servicePackage.price;
    const created = await tx.serviceInstance.create({
      data: {
        patientId,
        serviceId: item.servicePackage.serviceId,
        servicePackageId: item.servicePackage.id,
        totalSessions: item.servicePackage.sessions,
        // El precio de lista queda como referencia: es lo que se cobra por el
        // regalo si el paciente abandona lo pagado después de hacérselo.
        originalPrice: Prisma.Decimal.max(listPrice, item.price),
        finalPrice: item.price,
        discount: Prisma.Decimal.max(listPrice, item.price).minus(item.price),
        ...soldPackageSnapshot(item.servicePackage),
        saleOrigin: SALE_ORIGIN.UPSELL,
        createdById: soldById,
        goldenOfferSaleId: sale.id,
        isGift: item.isGift,
      },
      select: { id: true },
    });
    const scheduledToday = request.scheduleToday && !item.isGift;
    if (scheduledToday) {
      await tx.session.create({ data: { appointmentId, serviceInstanceId: created.id, sessionNumber: 1 } });
    }
    packages.push({ id: created.id, isGift: item.isGift, scheduledToday });
  }

  // El saldo del paciente va al final (orden de bloqueos de todo el sistema).
  await adjustPatientBalance(tx, patientId, new Prisma.Decimal(request.reservationAmount));

  console.log(JSON.stringify({
    event: 'golden_offer_sold',
    golden_offer_id: offer.id,
    golden_offer_sale_id: sale.id,
    appointment_id: appointmentId,
    sold_by_id: soldById,
    reservation: request.reservationAmount,
    scheduled_today: request.scheduleToday,
  }));

  return { saleId: sale.id, packages };
}

/**
 * La comisión que le queda a quien vendió la oferta en cabina por el paquete
 * `serviceInstance`, o null si no le toca nada:
 *  - el regalo no comisiona;
 *  - la separación de la venta debe seguir en pie (no anulada) y cubrir el mínimo;
 *  - del total de la oferta se descuenta lo que cobra quien separó la cita por
 *    el servicio de interés que la oferta reemplazó (`sellerInterestCommission`).
 */
export async function goldenOfferCabinCommission(
  tx: Tx,
  serviceInstance: { goldenOfferSaleId?: string | null; isGift?: boolean | null },
  sellerInterestCommission: number,
): Promise<number | null> {
  if (!serviceInstance.goldenOfferSaleId || serviceInstance.isGift) return null;
  const sale = await tx.goldenOfferSale.findUnique({
    where: { id: serviceInstance.goldenOfferSaleId },
    select: {
      minReservation: true,
      commissionTotal: true,
      reservationPayment: { select: { amountPaid: true, voidedAt: true } },
    },
  });
  if (!sale || sale.reservationPayment.voidedAt || sale.reservationPayment.amountPaid.lessThan(sale.minReservation)) {
    return null;
  }
  const left = sale.commissionTotal.minus(sellerInterestCommission);
  return left.greaterThan(0) ? left.toDecimalPlaces(2).toNumber() : null;
}
