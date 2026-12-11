import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';

/**
 * Precios del catálogo. El precio de una sesión suelta, sin descuento, es del
 * servicio; cada paquete tiene su propio precio y no puede costar más que sus
 * sesiones sueltas. Con el precio por sesión se valoran las sesiones hechas
 * cuando un tratamiento se deja a medias, así que no puede quedar incoherente
 * con el del paquete.
 *
 * El paquete guarda una copia del precio del servicio (unitPrice): la base
 * repite la regla con un CHECK sobre esa copia y es la que se fotografía al
 * vender. Aquí se decide su valor y se explica la regla con palabras.
 */
export interface PackagePricing {
  sessions: number;
  price: number;
  /** Copia del precio por sesión del servicio. */
  unitPrice: number;
}

export interface PackagePricingInput {
  sessions?: unknown;
  price?: unknown;
}

const given = (value: unknown) => value !== undefined && value !== null && value !== '';

const cents = (value: number) => Math.round(value * 100);

const soles = (value: number) => `S/ ${value.toFixed(2)}`;

function amount(value: unknown, message: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new AppError(message, 400);
  return cents(parsed) / 100;
}

const looseSessions = (sessions: number) =>
  sessions === 1 ? 'una sesión suelta' : `sus ${sessions} sesiones sueltas`;

/** ¿El paquete cuesta más que sus sesiones compradas de una en una? */
const costsMoreThanLoose = (pricing: { sessions: number; price: number }, unitPrice: number) =>
  cents(unitPrice) * pricing.sessions < cents(pricing.price);

/** Precio por sesión sin descuento que llega en el formulario del servicio. */
export function parseServiceUnitPrice(value: unknown): number {
  if (!given(value)) throw new AppError('El precio por sesión sin descuento es requerido', 400);
  return amount(value, 'El precio por sesión sin descuento debe ser mayor o igual a 0');
}

/** ¿La petición toca el precio o las sesiones del paquete? */
export const touchesPricing = (input: PackagePricingInput): boolean =>
  input.sessions !== undefined || input.price !== undefined;

/**
 * Valida y completa los precios de un paquete al crearlo (sin `existing`) o al
 * editarlo (lo que no venga se toma de `existing`). El precio por sesión no se
 * pide: es el de su servicio.
 *
 * El paquete no puede costar más que sus sesiones sueltas. Si no, al terminarlo
 * las sesiones hechas valdrían menos que lo pagado y habría dinero "por
 * devolver" de un tratamiento completo. Vale también para el de 1 sesión, que
 * puede costar menos que la sesión suelta (una promoción) pero no más.
 */
export function resolvePackagePricing(
  input: PackagePricingInput,
  serviceUnitPrice: number | null,
  existing?: { sessions: number; price: number },
): PackagePricing {
  if (serviceUnitPrice === null) {
    throw new AppError(
      'El servicio todavía no tiene precio por sesión sin descuento. Edite el servicio y complételo antes de guardar sus paquetes',
      400,
    );
  }

  let sessions = existing?.sessions ?? 1;
  if (given(input.sessions)) {
    sessions = Number(input.sessions);
    if (!Number.isInteger(sessions) || sessions < 1) {
      throw new AppError('El número de sesiones debe ser al menos 1', 400);
    }
  }

  let price: number;
  if (given(input.price)) {
    price = amount(input.price, 'El precio debe ser mayor o igual a 0');
  } else if (existing) {
    price = existing.price;
  } else {
    throw new AppError('El precio es requerido', 400);
  }

  if (costsMoreThanLoose({ sessions, price }, serviceUnitPrice)) {
    throw new AppError(
      `El paquete (${soles(price)}) no puede costar más que ${looseSessions(sessions)} ` +
      `(${sessions} × ${soles(serviceUnitPrice)} = ${soles((cents(serviceUnitPrice) * sessions) / 100)}). ` +
      'Baje el precio del paquete o suba el precio por sesión en el servicio',
      400,
    );
  }
  return { sessions, price, unitPrice: serviceUnitPrice };
}

/**
 * Antes de cambiar el precio por sesión de un servicio: ninguno de sus paquetes
 * vigentes puede quedar costando más que sus sesiones sueltas.
 */
export function assertPackagesFitUnitPrice(
  unitPrice: number,
  packages: { label: string | null; sessions: number; price: number }[],
): void {
  const broken = packages.find((item) => costsMoreThanLoose(item, unitPrice));
  if (!broken) return;
  const name = broken.label || (broken.sessions === 1 ? 'Individual' : `x${broken.sessions}`);
  throw new AppError(
    `Con ${soles(unitPrice)} por sesión, el paquete «${name}» (${soles(broken.price)}) costaría más que ` +
    `${looseSessions(broken.sessions)} (${broken.sessions} × ${soles(unitPrice)} = ` +
    `${soles((cents(unitPrice) * broken.sessions) / 100)}). Baje primero el precio de ese paquete`,
    400,
  );
}

/**
 * Pone en fila, hasta el final de la transacción, a quien vaya a guardar el
 * precio por sesión de un servicio o el precio de uno de sus paquetes: la regla
 * compara los dos, y sin el turno un cambio simultáneo de cada lado podría
 * dejar un paquete con la copia vieja del precio del servicio.
 */
export async function lockServiceCatalog(tx: Prisma.TransactionClient, serviceId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM services WHERE id = ${serviceId} FOR UPDATE`;
}

/** De dónde salió el precio por sesión guardado en un paquete vendido. */
export const UNIT_PRICE_SOURCE = {
  /** Foto tomada al vender. */
  SALE: 'sale',
  /** Venta anterior a la columna: se tomó del catálogo al migrar. */
  BACKFILL: 'backfill',
} as const;

/**
 * Lo que un paquete vendido guarda del catálogo el día de la venta. Es una
 * foto: si el precio por sesión sube después, las sesiones ya hechas no se
 * encarecen ni encogen la devolución. Un precio pactado a mano no la cambia:
 * la rebaja es del paquete, no de la sesión suelta.
 */
export function soldPackageSnapshot(servicePackage: { unitPrice: Prisma.Decimal }) {
  return {
    unitSessionPrice: servicePackage.unitPrice,
    unitSessionPriceSource: UNIT_PRICE_SOURCE.SALE,
  };
}
