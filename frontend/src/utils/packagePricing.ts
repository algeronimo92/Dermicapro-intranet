/**
 * Precios de un paquete del catálogo: el del paquete y el de una sesión suelta
 * sin descuento. Mismas reglas que el backend (services/servicePackagePricing.ts):
 * el formulario las aplica antes de enviar para explicar el porqué con soles.
 */

const cents = (value: number) => Math.round(value * 100);

export const formatSoles = (value: number) => `S/ ${value.toFixed(2)}`;

export interface PackageSavings {
  /** Lo que costarían las mismas sesiones compradas de una en una. */
  looseTotal: number;
  /** Lo que ahorra el paciente con el paquete. */
  savings: number;
}

/** Ahorro del paquete frente a sus sesiones sueltas; null si faltan datos o es de 1 sesión. */
export function packageSavings(sessions: number, price: number, unitPrice: number): PackageSavings | null {
  if (!Number.isInteger(sessions) || sessions < 2) return null;
  if (!Number.isFinite(price) || !Number.isFinite(unitPrice) || price < 0 || unitPrice < 0) return null;
  const looseCents = cents(unitPrice) * sessions;
  return { looseTotal: looseCents / 100, savings: (looseCents - cents(price)) / 100 };
}

/** Por qué no se puede guardar ese precio por sesión (null = está bien). */
export function unitPriceError(sessions: number, price: number, unitPrice: number): string | null {
  if (sessions < 2) return null; // en un paquete de 1 sesión es su mismo precio
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    return 'Indique el precio por sesión sin descuento';
  }
  const savings = packageSavings(sessions, price, unitPrice);
  if (savings && savings.savings < 0) {
    return `El paquete (${formatSoles(price)}) no puede costar más que sus ${sessions} sesiones sueltas ` +
      `(${sessions} × ${formatSoles(unitPrice)} = ${formatSoles(savings.looseTotal)}). ` +
      'Suba el precio por sesión o baje el precio del paquete';
  }
  return null;
}

/** «3 sesiones sueltas S/ 540.00 · paquete S/ 400.00 · ahorro S/ 140.00» */
export function savingsSummary(sessions: number, price: number, unitPrice: number): string | null {
  const savings = packageSavings(sessions, price, unitPrice);
  if (!savings || savings.savings < 0) return null;
  const base = `${sessions} sesiones sueltas ${formatSoles(savings.looseTotal)} · paquete ${formatSoles(price)}`;
  return savings.savings === 0 ? `${base} · sin descuento` : `${base} · ahorro ${formatSoles(savings.savings)}`;
}
