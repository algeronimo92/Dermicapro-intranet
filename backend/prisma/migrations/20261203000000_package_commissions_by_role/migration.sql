-- Comisiones por rol: cada paquete tiene tres cuadros de comisión.
--
--   * Vendedores (rol sales): las columnas de siempre (commission_type,
--     commission_rate, commission_fixed_amount). No cambian.
--   * Cabina, por cambio: personal médico, asistentes y administración cambian
--     el servicio de interés de la cita por este paquete. Quien separó la cita
--     también comisiona por su servicio de interés.
--   * Cabina, por venta: ese mismo personal vende este paquete (uno adicional
--     en cabina, o separando la cita ellos mismos).
--
-- Qué cuadro se aplica lo decide el rol de quien vendió (regla del dueño,
-- 2026-12-02).
--
-- El despliegue es blue-green: sólo se agregan columnas, todas opcionales. La
-- versión anterior no las conoce y crea paquetes sin ellas: un cuadro sin tipo
-- no paga comisión (igual que 0). Los paquetes existentes quedan con los dos
-- cuadros de cabina en monto fijo 0, a la espera de que administración los llene.

ALTER TABLE "service_packages"
  ADD COLUMN "cabin_change_commission_type" TEXT,
  ADD COLUMN "cabin_change_commission_rate" DECIMAL(5,4),
  ADD COLUMN "cabin_change_commission_fixed_amount" DECIMAL(10,2),
  ADD COLUMN "cabin_sale_commission_type" TEXT,
  ADD COLUMN "cabin_sale_commission_rate" DECIMAL(5,4),
  ADD COLUMN "cabin_sale_commission_fixed_amount" DECIMAL(10,2);

UPDATE "service_packages"
SET "cabin_change_commission_type" = 'fixed',
    "cabin_change_commission_fixed_amount" = 0,
    "cabin_sale_commission_type" = 'fixed',
    "cabin_sale_commission_fixed_amount" = 0;

ALTER TABLE "service_packages"
  ADD CONSTRAINT "service_packages_cabin_change_commission_type_check"
    CHECK ("cabin_change_commission_type" IS NULL OR "cabin_change_commission_type" IN ('percentage', 'fixed')),
  ADD CONSTRAINT "service_packages_cabin_sale_commission_type_check"
    CHECK ("cabin_sale_commission_type" IS NULL OR "cabin_sale_commission_type" IN ('percentage', 'fixed')),
  ADD CONSTRAINT "service_packages_cabin_change_commission_non_negative"
    CHECK (COALESCE("cabin_change_commission_rate", 0) >= 0 AND COALESCE("cabin_change_commission_rate", 0) <= 1
       AND COALESCE("cabin_change_commission_fixed_amount", 0) >= 0),
  ADD CONSTRAINT "service_packages_cabin_sale_commission_non_negative"
    CHECK (COALESCE("cabin_sale_commission_rate", 0) >= 0 AND COALESCE("cabin_sale_commission_rate", 0) <= 1
       AND COALESCE("cabin_sale_commission_fixed_amount", 0) >= 0);

-- Con qué cuadro se calculó cada comisión: 'sales', 'cabin_change' o
-- 'cabin_sale'. Las anteriores a esta columna son todas del cuadro de
-- vendedores (era el único); las manuales no salen de ningún cuadro.
ALTER TABLE "commissions" ADD COLUMN "scheme" TEXT;

UPDATE "commissions" SET "scheme" = 'sales' WHERE "origin" = 'automatic';

ALTER TABLE "commissions"
  ADD CONSTRAINT "commissions_scheme_check"
    CHECK ("scheme" IS NULL OR "scheme" IN ('sales', 'cabin_change', 'cabin_sale'));
