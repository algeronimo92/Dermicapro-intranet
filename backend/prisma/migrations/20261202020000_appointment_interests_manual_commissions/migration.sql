-- Servicio de interés de la cita, venta en cabina y comisión manual.
--
-- Reglas del negocio que esto sostiene:
--   * La cita guarda por qué vino el paciente (su «servicio de interés»), aunque
--     después en cabina termine haciéndose otra cosa.
--   * La comisión automática es de quien separó la cita, por el servicio de
--     interés; también cuando ese servicio no se hizo porque en cabina se cambió
--     por otro.
--   * El tratamiento vendido en cabina (upselling) no genera comisión sola: la
--     registra una persona y la aprueba administración.
--   * Un tratamiento puede tener, como mucho, una comisión automática viva y una
--     manual viva.
--
-- El despliegue es blue-green: todo lo nuevo es aditivo o tiene DEFAULT, así la
-- versión anterior sigue creando citas, paquetes y comisiones mientras tanto.

-- ---------------------------------------------------------------------------
-- 1. Servicio de interés de la cita
-- ---------------------------------------------------------------------------
-- Una fila por tratamiento con el que se separó la cita. Guarda su propia copia
-- de servicio, paquete, precio y vendedor: si en cabina se cambia por otro, el
-- paquete vendido se elimina (service_instance_id queda NULL) y esta fila es lo
-- único que recuerda por qué vino el paciente y quién lo trajo.
CREATE TABLE "appointment_interests" (
    "id" TEXT NOT NULL,
    "appointment_id" TEXT NOT NULL,
    "service_id" TEXT NOT NULL,
    "service_package_id" TEXT NOT NULL,
    "service_instance_id" TEXT,
    "price" DECIMAL(10,2) NOT NULL,
    "seller_id" TEXT NOT NULL,
    -- 'booking' = anotado al separar o corregir la cita; 'backfill' = cita
    -- anterior a esta tabla, tomado de lo que tenía al migrar.
    "source" TEXT NOT NULL DEFAULT 'booking',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_interests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "appointment_interests_appointment_id_idx" ON "appointment_interests"("appointment_id");
CREATE INDEX "appointment_interests_service_instance_id_idx" ON "appointment_interests"("service_instance_id");
CREATE INDEX "appointment_interests_service_id_idx" ON "appointment_interests"("service_id");
CREATE INDEX "appointment_interests_service_package_id_idx" ON "appointment_interests"("service_package_id");
CREATE INDEX "appointment_interests_seller_id_idx" ON "appointment_interests"("seller_id");

ALTER TABLE "appointment_interests"
  ADD CONSTRAINT "appointment_interests_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_interests_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_interests_service_package_id_fkey" FOREIGN KEY ("service_package_id") REFERENCES "service_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_interests_service_instance_id_fkey" FOREIGN KEY ("service_instance_id") REFERENCES "service_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_interests_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_interests_source_check" CHECK ("source" IN ('booking', 'backfill')),
  ADD CONSTRAINT "appointment_interests_price_non_negative" CHECK ("price" >= 0);

-- Citas que ya existen: su interés es lo que tienen hoy (lo que se quitó antes
-- no dejó rastro). Importa sobre todo para las citas agendadas que aún no se
-- atienden. gen_random_uuid() es nativo desde PostgreSQL 13.
-- relleno-intereses:inicio
INSERT INTO "appointment_interests"
  ("id", "appointment_id", "service_id", "service_package_id", "service_instance_id", "price", "seller_id", "source", "created_at")
SELECT gen_random_uuid()::text, d."appointment_id", si."service_id", si."service_package_id", si."id",
       si."final_price", si."created_by_id", 'backfill', d."created_at"
FROM (
  SELECT s."appointment_id", s."service_instance_id", min(s."created_at") AS "created_at"
  FROM "sessions" AS s
  WHERE s."deleted_at" IS NULL
  GROUP BY s."appointment_id", s."service_instance_id"
) AS d
JOIN "service_instances" AS si ON si."id" = d."service_instance_id";
-- relleno-intereses:fin

-- ---------------------------------------------------------------------------
-- 2. Paquetes vendidos: ¿se vendió al separar la cita o en cabina?
-- ---------------------------------------------------------------------------
-- 'booking' = venta de quien separó la cita (comisión automática, como siempre).
-- 'upsell'  = tratamiento agregado a una cita ajena por el personal de cabina:
--             no genera comisión sola. Todo lo vendido hasta hoy es 'booking'.
ALTER TABLE "service_instances" ADD COLUMN "sale_origin" TEXT NOT NULL DEFAULT 'booking';
ALTER TABLE "service_instances"
  ADD CONSTRAINT "service_instances_sale_origin_check" CHECK ("sale_origin" IN ('booking', 'upsell'));

-- ---------------------------------------------------------------------------
-- 3. Comisiones: automáticas y manuales
-- ---------------------------------------------------------------------------
ALTER TABLE "commissions"
  ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'automatic',
  ADD COLUMN "created_by_id" TEXT,
  ADD COLUMN "appointment_interest_id" TEXT;

ALTER TABLE "commissions"
  ADD CONSTRAINT "commissions_origin_check" CHECK ("origin" IN ('automatic', 'manual')),
  -- Una manual siempre dice quién la registró.
  ADD CONSTRAINT "commissions_manual_has_author"
    CHECK ("origin" <> 'manual' OR "created_by_id" IS NOT NULL),
  ADD CONSTRAINT "commissions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "commissions_appointment_interest_id_fkey" FOREIGN KEY ("appointment_interest_id") REFERENCES "appointment_interests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "commissions_created_by_id_idx" ON "commissions"("created_by_id");
CREATE INDEX "commissions_appointment_interest_id_idx" ON "commissions"("appointment_interest_id");

-- Una comisión viva por tratamiento y por origen: la automática (de quien
-- separó la cita) y la manual (del cambio en cabina) conviven; dos del mismo
-- origen, no. Sustituye al índice anterior, que no distinguía el origen.
DROP INDEX "commissions_one_live_per_instance";
CREATE UNIQUE INDEX "commissions_one_live_per_instance" ON "commissions" ("service_instance_id", "origin")
  WHERE "service_instance_id" IS NOT NULL AND "status" IN ('pending', 'approved');

-- Y una sola viva por servicio de interés que no se hizo.
CREATE UNIQUE INDEX "commissions_one_live_per_interest" ON "commissions" ("appointment_interest_id")
  WHERE "appointment_interest_id" IS NOT NULL AND "status" IN ('pending', 'approved');

-- ---------------------------------------------------------------------------
-- Privilegios de la tabla nueva. Igual que appointment_changes: se derivan de
-- lo que cada rol app_* tiene hoy sobre las citas. Quien crea o modifica citas
-- anota y corrige el interés (por eso también DELETE: corregir una cita aún
-- agendada reemplaza sus filas).
-- ---------------------------------------------------------------------------
-- privilegios:inicio
DO $$
DECLARE
  app_role text;
BEGIN
  FOR app_role IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\_%' LOOP
    IF has_table_privilege(app_role, 'appointments', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "appointment_interests" TO %I', app_role);
    END IF;
    IF has_table_privilege(app_role, 'appointments', 'UPDATE')
       OR has_table_privilege(app_role, 'appointments', 'INSERT') THEN
      EXECUTE format('GRANT SELECT, INSERT, DELETE ON "appointment_interests" TO %I', app_role);
    END IF;
  END LOOP;
END
$$;
-- privilegios:fin
