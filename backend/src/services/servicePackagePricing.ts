import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';

/**
 * Precios de un paquete del catálogo: el del paquete y el de una sesión suelta
 * sin descuento. Con el segundo se valoran las sesiones hechas cuando un
 * tratamiento se deja a medias, así que no puede quedar incoherente con el
 * primero. La base repite la regla con un CHECK; aquí se explica con palabras.
 */
export interface PackagePricing {
  sessions: number;
  price: number;
  unitPrice: number;
}

export interface PackagePricingInput {
  sessions?: unknown;
  price?: unknown;
  unitPrice?: unknown;
}

const given = (value: unknown) => value !== undefined && value !== null && value !== '';

const cents = (value: number) => Math.round(value * 100);

const soles = (value: number) => `S/ ${value.toFixed(2)}`;

function amount(value: unknown, message: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new AppError(message, 400);
  return cents(parsed) / 100;
}

/** ¿La petición toca alguno de los tres campos de precio? */
export const touchesPricing = (input: PackagePricingInput): boolean =>
  input.sessions !== undefined || input.price !== undefined || input.unitPrice !== undefined;

/**
 * Valida y completa los precios de un paquete al crearlo (sin `existing`) o al
 * editarlo (lo que no venga se toma de `existing`).
 *
 * - Paquete de 1 sesión: su precio por sesión ES su precio; no se pide ni se
 *   deja distinto.
 * - Paquete de varias: el precio por sesión es obligatorio y el paquete no
 *   puede costar más que sus sesiones sueltas. Si no, al terminar el paquete
 *   las sesiones hechas valdrían menos que lo pagado y habría dinero "por
 *   devolver" de un tratamiento completo.
 */
export function resolvePackagePricing(input: PackagePricingInput, existing?: PackagePricing): PackagePricing {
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

  if (sessions === 1) return { sessions, price, unitPrice: price };

  let unitPrice: number;
  if (given(input.unitPrice)) {
    unitPrice = amount(input.unitPrice, 'El precio por sesión sin descuento debe ser mayor o igual a 0');
  } else if (existing && existing.sessions > 1) {
    unitPrice = existing.unitPrice;
  } else {
    // Al crear, o al pasar un paquete de 1 sesión a varias: su precio por
    // sesión era el precio del paquete y ya no sirve.
    throw new AppError('El precio por sesión sin descuento es requerido', 400);
  }

  if (cents(unitPrice) * sessions < cents(price)) {
    throw new AppError(
      `El paquete (${soles(price)}) no puede costar más que sus ${sessions} sesiones sueltas ` +
      `(${sessions} × ${soles(unitPrice)} = ${soles((cents(unitPrice) * sessions) / 100)}). ` +
      'Suba el precio por sesión o baje el precio del paquete',
      400,
    );
  }
  return { sessions, price, unitPrice };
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
