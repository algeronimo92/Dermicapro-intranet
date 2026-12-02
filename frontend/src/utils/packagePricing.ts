/**
 * Precios del catálogo: el precio de una sesión suelta, sin descuento, es del
 * servicio, y cada paquete tiene su precio. Mismas reglas que el backend
 * (services/servicePackagePricing.ts): el formulario las aplica antes de enviar
 * para explicar el porqué con soles.
 */

const cents = (value: number) => Math.round(value * 100);

export const formatSoles = (value: number) => `S/ ${value.toFixed(2)}`;

export interface PackageSavings {
  /** Lo que costarían las mismas sesiones compradas de una en una. */
  looseTotal: number;
  /** Lo que ahorra el paciente con el paquete (negativo: el paquete cuesta más). */
  savings: number;
}

const looseSessions = (sessions: number) =>
  sessions === 1 ? 'una sesión suelta' : `sus ${sessions} sesiones sueltas`;

/** Ahorro del paquete frente a sus sesiones sueltas; null si faltan datos. */
export function packageSavings(sessions: number, price: number, unitPrice: number): PackageSavings | null {
  if (!Number.isInteger(sessions) || sessions < 1) return null;
  if (!Number.isFinite(price) || !Number.isFinite(unitPrice) || price < 0 || unitPrice < 0) return null;
  const looseCents = cents(unitPrice) * sessions;
  return { looseTotal: looseCents / 100, savings: (looseCents - cents(price)) / 100 };
}

/**
 * Por qué no se puede guardar ese precio de paquete (null = está bien).
 * `unitPrice` es el precio por sesión del servicio; null si aún no lo tiene.
 */
export function packagePriceError(sessions: number, price: number, unitPrice: number | null | undefined): string | null {
  if (unitPrice === null || unitPrice === undefined || !Number.isFinite(unitPrice)) {
    return 'El servicio todavía no tiene precio por sesión sin descuento. Edite el servicio y complételo antes de guardar sus paquetes';
  }
  const savings = packageSavings(sessions, price, unitPrice);
  if (savings && savings.savings < 0) {
    return `El paquete (${formatSoles(price)}) no puede costar más que ${looseSessions(sessions)} ` +
      `(${sessions} × ${formatSoles(unitPrice)} = ${formatSoles(savings.looseTotal)}). ` +
      'Baje el precio del paquete o suba el precio por sesión en el servicio';
  }
  return null;
}

/** «3 sesiones sueltas S/ 540.00 · paquete S/ 400.00 · ahorro S/ 140.00» */
export function savingsSummary(sessions: number, price: number, unitPrice: number): string | null {
  const savings = packageSavings(sessions, price, unitPrice);
  if (!savings || savings.savings < 0) return null;
  const loose = sessions === 1 ? '1 sesión suelta' : `${sessions} sesiones sueltas`;
  const base = `${loose} ${formatSoles(savings.looseTotal)} · paquete ${formatSoles(price)}`;
  return savings.savings === 0 ? `${base} · sin descuento` : `${base} · ahorro ${formatSoles(savings.savings)}`;
}

/** Comisión de un paquete en palabras: «10%», «S/ 18.00» o «Sin comisión». */
export function commissionLabel(source: {
  commissionType?: string | null;
  commissionRate?: number | string | null;
  commissionFixedAmount?: number | string | null;
}): string {
  if (source.commissionType === 'fixed') {
    const amount = Number(source.commissionFixedAmount ?? 0);
    return amount > 0 ? formatSoles(amount) : 'Sin comisión';
  }
  if (source.commissionType === 'percentage') {
    const rate = Number(source.commissionRate ?? 0);
    // Hasta 2 decimales, sin ceros de relleno: 10%, 7.5%.
    return rate > 0 ? `${Number((rate * 100).toFixed(2))}%` : 'Sin comisión';
  }
  return 'Sin comisión';
}

/**
 * Los tres cuadros de comisión de un paquete, cada uno en palabras: vendedores,
 * y personal de cabina por cambio del servicio de interés y por venta.
 */
export function commissionTableLabels(pkg: {
  commissionType?: string | null;
  commissionRate?: number | string | null;
  commissionFixedAmount?: number | string | null;
  cabinChangeCommissionType?: string | null;
  cabinChangeCommissionRate?: number | string | null;
  cabinChangeCommissionFixedAmount?: number | string | null;
  cabinSaleCommissionType?: string | null;
  cabinSaleCommissionRate?: number | string | null;
  cabinSaleCommissionFixedAmount?: number | string | null;
}): { sales: string; cabinChange: string; cabinSale: string } {
  return {
    sales: commissionLabel(pkg),
    cabinChange: commissionLabel({
      commissionType: pkg.cabinChangeCommissionType,
      commissionRate: pkg.cabinChangeCommissionRate,
      commissionFixedAmount: pkg.cabinChangeCommissionFixedAmount,
    }),
    cabinSale: commissionLabel({
      commissionType: pkg.cabinSaleCommissionType,
      commissionRate: pkg.cabinSaleCommissionRate,
      commissionFixedAmount: pkg.cabinSaleCommissionFixedAmount,
    }),
  };
}

/** Cómo se nombra un paquete sin etiqueta: «Individual» el de 1 sesión, «x4» el de 4 (igual que el backend). */
export const packageName = (pkg: { label?: string | null; sessions: number }): string =>
  pkg.label || (pkg.sessions === 1 ? 'Individual' : `x${pkg.sessions}`);
