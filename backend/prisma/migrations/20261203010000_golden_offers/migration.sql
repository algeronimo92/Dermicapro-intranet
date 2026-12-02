-- Golden offers: un conjunto de paquetes de servicios distintos que se vende
-- junto, con alguno de regalo (reglas del dueño, 2026-12-02). Hoy hay una:
-- bioestimulador + 1 sesión de HIFU de regalo. Sólo la vende el personal de
-- cabina, con una opción propia; cambiar un servicio por otro no es una golden
-- offer.
--
-- Despliegue blue-green: sólo se agregan tablas y columnas opcionales. La
-- versión anterior no las conoce y no vende ofertas.

-- La oferta del catálogo.
CREATE TABLE "golden_offers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- Separación (adelanto) mínima que se cobra al venderla.
    "min_reservation" DECIMAL(10,2) NOT NULL,
    -- Comisión total de la oferta: se reparte entre quien separó la cita (lo de
    -- su servicio de interés) y quien la vendió en cabina (el resto).
    "commission_total" DECIMAL(10,2) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "golden_offers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "golden_offers_min_reservation_non_negative" CHECK ("min_reservation" >= 0),
    CONSTRAINT "golden_offers_commission_total_non_negative" CHECK ("commission_total" >= 0)
);

-- Lo que incluye: cada paquete con su precio dentro de la oferta. El regalo va en 0.
CREATE TABLE "golden_offer_items" (
    "id" TEXT NOT NULL,
    "golden_offer_id" TEXT NOT NULL,
    "service_package_id" TEXT NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "is_gift" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "golden_offer_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "golden_offer_items_price_non_negative" CHECK ("price" >= 0),
    CONSTRAINT "golden_offer_items_gift_is_free" CHECK (NOT "is_gift" OR "price" = 0),
    CONSTRAINT "golden_offer_items_golden_offer_id_fkey" FOREIGN KEY ("golden_offer_id")
      REFERENCES "golden_offers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "golden_offer_items_service_package_id_fkey" FOREIGN KEY ("service_package_id")
      REFERENCES "service_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "golden_offer_items_golden_offer_id_idx" ON "golden_offer_items"("golden_offer_id");
CREATE INDEX "golden_offer_items_service_package_id_idx" ON "golden_offer_items"("service_package_id");

-- Cada vez que se vende: en qué cita, quién, y con qué separación. Guarda copia
-- del mínimo y de la comisión de ese día (cambiar la oferta después no la toca).
-- Nunca se edita ni se borra.
CREATE TABLE "golden_offer_sales" (
    "id" TEXT NOT NULL,
    "golden_offer_id" TEXT NOT NULL,
    "patient_id" TEXT NOT NULL,
    "appointment_id" TEXT NOT NULL,
    "sold_by_id" TEXT NOT NULL,
    "reservation_payment_id" TEXT NOT NULL,
    "min_reservation" DECIMAL(10,2) NOT NULL,
    "commission_total" DECIMAL(10,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "golden_offer_sales_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "golden_offer_sales_golden_offer_id_fkey" FOREIGN KEY ("golden_offer_id")
      REFERENCES "golden_offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "golden_offer_sales_patient_id_fkey" FOREIGN KEY ("patient_id")
      REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "golden_offer_sales_appointment_id_fkey" FOREIGN KEY ("appointment_id")
      REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "golden_offer_sales_sold_by_id_fkey" FOREIGN KEY ("sold_by_id")
      REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "golden_offer_sales_reservation_payment_id_fkey" FOREIGN KEY ("reservation_payment_id")
      REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "golden_offer_sales_patient_id_idx" ON "golden_offer_sales"("patient_id");
CREATE INDEX "golden_offer_sales_appointment_id_idx" ON "golden_offer_sales"("appointment_id");
CREATE UNIQUE INDEX "golden_offer_sales_reservation_payment_id_key" ON "golden_offer_sales"("reservation_payment_id");

-- El paquete vendido recuerda de qué venta de golden offer salió y si es el regalo.
ALTER TABLE "service_instances"
  ADD COLUMN "golden_offer_sale_id" TEXT,
  ADD COLUMN "is_gift" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "service_instances_golden_offer_sale_id_fkey" FOREIGN KEY ("golden_offer_sale_id")
    REFERENCES "golden_offer_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Un regalo sólo existe dentro de una golden offer.
  ADD CONSTRAINT "service_instances_gift_belongs_to_offer" CHECK (NOT "is_gift" OR "golden_offer_sale_id" IS NOT NULL);
CREATE INDEX "service_instances_golden_offer_sale_id_idx" ON "service_instances"("golden_offer_sale_id");

-- Las tablas nuevas son invisibles para los roles de la aplicación hasta que
-- se les da permiso. Quien ve los servicios ve las ofertas; quien vende
-- paquetes (INSERT en service_instances) puede anotar la venta.
-- privilegios:inicio
DO $$
DECLARE
  app_role TEXT;
BEGIN
  FOR app_role IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\_%' LOOP
    IF has_table_privilege(app_role, 'service_packages', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "golden_offers", "golden_offer_items" TO %I', app_role);
    END IF;
    IF has_table_privilege(app_role, 'service_instances', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "golden_offer_sales" TO %I', app_role);
    END IF;
    IF has_table_privilege(app_role, 'service_instances', 'INSERT') THEN
      EXECUTE format('GRANT INSERT ON "golden_offer_sales" TO %I', app_role);
    END IF;
  END LOOP;
END
$$;
-- privilegios:fin
