-- Precio por sesión sin descuento, historial de ajustes de paquetes vendidos y
-- retiros de saldo a favor.
--
-- Por qué: cuando un paciente deja un tratamiento a medias, las sesiones que sí
-- se hizo se cobran al precio de una sesión suelta (sin el descuento del
-- paquete) y el resto de lo pagado vuelve a su saldo a favor. Para calcularlo
-- hace falta saber cuánto cuesta una sesión suelta: el catálogo lo guarda por
-- paquete y cada paquete vendido se queda con una foto del valor del día de la
-- venta. Esta migración sólo prepara los datos; ninguna pantalla mueve dinero
-- todavía.
--
-- 1. service_packages.unit_price: precio de una sesión sin descuento.
-- 2. service_instances.unit_session_price (+ origen): la foto al vender.
-- 3. service_instance_adjustments: historial de cambios de paquete, conclusiones
--    con devolución y conclusiones deshechas. Sólo se inserta.
-- 4. balance_withdrawals: dinero entregado al paciente contra su saldo a favor.

-- ---------------------------------------------------------------------------
-- 1. Catálogo: precio por sesión sin descuento
-- ---------------------------------------------------------------------------
ALTER TABLE "service_packages" ADD COLUMN "unit_price" DECIMAL(10,2);

-- Relleno del catálogo existente:
-- * Paquete de 1 sesión: su precio por sesión es su propio precio.
-- * Paquete de varias: el precio del paquete de 1 sesión activo del mismo
--   servicio (el menor si hay varios). Nunca por debajo de precio/sesiones
--   (redondeado hacia arriba al céntimo): un paquete no puede costar más que
--   sus sesiones sueltas, o al terminarlo sobraría dinero por devolver. Si el
--   servicio no tiene paquete de 1 sesión queda precio/sesiones, es decir, sin
--   descuento aparente hasta que administración ponga el valor real.
--
-- GREATEST(sessions, 1): esta tabla no tiene CHECK sobre "sessions" (se perdió
-- al separarla de service_templates) y el API sólo acepta 1 o más; si quedara
-- alguna fila vieja con 0, el relleno no debe detener el despliegue.
-- relleno-catalogo:inicio
UPDATE "service_packages" AS sp
SET "unit_price" = CASE
  WHEN sp."sessions" = 1 THEN sp."price"
  ELSE GREATEST(
    COALESCE((
      SELECT min(x1."price")
      FROM "service_packages" AS x1
      WHERE x1."service_id" = sp."service_id"
        AND x1."sessions" = 1 AND x1."is_active" AND x1."deleted_at" IS NULL
    ), 0),
    ceil(sp."price" * 100 / GREATEST(sp."sessions", 1)) / 100
  )
END;
-- relleno-catalogo:fin

ALTER TABLE "service_packages" ALTER COLUMN "unit_price" SET NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Paquetes vendidos: foto del precio por sesión
-- ---------------------------------------------------------------------------
-- Nullable a propósito: durante el despliegue la versión anterior sigue
-- vendiendo paquetes unos minutos y no conoce estas columnas.
ALTER TABLE "service_instances"
  ADD COLUMN "unit_session_price" DECIMAL(10,2),
  ADD COLUMN "unit_session_price_source" TEXT;

-- Ventas anteriores: no hay foto del día de la venta, se toma el catálogo de
-- hoy y se deja dicho ('backfill') para avisarlo en el resumen de la devolución.
-- relleno-vendidos:inicio
UPDATE "service_instances" AS si
SET "unit_session_price" = sp."unit_price",
    "unit_session_price_source" = 'backfill'
FROM "service_packages" AS sp
WHERE sp."id" = si."service_package_id";
-- relleno-vendidos:fin

-- ---------------------------------------------------------------------------
-- 3. Historial de ajustes de paquetes vendidos
-- ---------------------------------------------------------------------------
CREATE TABLE "service_instance_adjustments" (
    "id" TEXT NOT NULL,
    "service_instance_id" TEXT NOT NULL,
    "patient_id" TEXT NOT NULL,
    "payment_order_id" TEXT,
    "appointment_id" TEXT,
    "kind" TEXT NOT NULL,
    "reverts_adjustment_id" TEXT,
    -- Antes y después del paquete vendido y de su orden de pago.
    "service_package_id_before" TEXT NOT NULL,
    "service_package_id_after" TEXT NOT NULL,
    "total_sessions_before" INTEGER NOT NULL,
    "total_sessions_after" INTEGER NOT NULL,
    "final_price_before" DECIMAL(10,2) NOT NULL,
    "final_price_after" DECIMAL(10,2) NOT NULL,
    "discount_before" DECIMAL(10,2) NOT NULL,
    "discount_after" DECIMAL(10,2) NOT NULL,
    "order_total_before" DECIMAL(10,2),
    "order_total_after" DECIMAL(10,2),
    "order_status_before" "PaymentOrderStatus",
    "order_status_after" "PaymentOrderStatus",
    -- Con qué se calculó.
    "attended_sessions" INTEGER NOT NULL,
    "unit_price_used" DECIMAL(10,2),
    "unit_price_source" TEXT,
    "paid_net_before" DECIMAL(10,2) NOT NULL,
    "balance_delta" DECIMAL(10,2) NOT NULL,
    "balance_after" DECIMAL(10,2) NOT NULL,
    -- Quién, cuándo y por qué.
    "reason" TEXT,
    "note" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "client_request_id" TEXT NOT NULL,

    CONSTRAINT "service_instance_adjustments_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------------------
-- 4. Retiros de saldo a favor
-- ---------------------------------------------------------------------------
CREATE TABLE "balance_withdrawals" (
    "id" TEXT NOT NULL,
    "patient_id" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "balance_after" DECIMAL(10,2) NOT NULL,
    "note" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "client_request_id" TEXT NOT NULL,
    "voided_at" TIMESTAMP(3),
    "voided_by_id" TEXT,
    "void_reason" TEXT,
    "void_balance_after" DECIMAL(10,2),

    CONSTRAINT "balance_withdrawals_pkey" PRIMARY KEY ("id")
);

-- Índices
CREATE UNIQUE INDEX "service_instance_adjustments_reverts_adjustment_id_key" ON "service_instance_adjustments"("reverts_adjustment_id");
CREATE UNIQUE INDEX "service_instance_adjustments_created_by_client_request_key" ON "service_instance_adjustments"("created_by_id", "client_request_id");
CREATE INDEX "service_instance_adjustments_service_instance_idx" ON "service_instance_adjustments"("service_instance_id", "created_at");
CREATE INDEX "service_instance_adjustments_patient_idx" ON "service_instance_adjustments"("patient_id", "created_at");
CREATE INDEX "service_instance_adjustments_payment_order_idx" ON "service_instance_adjustments"("payment_order_id");
CREATE INDEX "service_instance_adjustments_appointment_idx" ON "service_instance_adjustments"("appointment_id");

CREATE UNIQUE INDEX "balance_withdrawals_created_by_client_request_key" ON "balance_withdrawals"("created_by_id", "client_request_id");
CREATE INDEX "balance_withdrawals_patient_idx" ON "balance_withdrawals"("patient_id", "created_at");
CREATE INDEX "balance_withdrawals_created_at_idx" ON "balance_withdrawals"("created_at");
CREATE INDEX "balance_withdrawals_voided_by_id_idx" ON "balance_withdrawals"("voided_by_id");

-- Claves foráneas. El historial no se pierde: nada de lo que apunta se puede
-- borrar mientras exista el registro (salvo la cita, que es sólo contexto).
ALTER TABLE "service_instance_adjustments"
  ADD CONSTRAINT "service_instance_adjustments_service_instance_id_fkey" FOREIGN KEY ("service_instance_id") REFERENCES "service_instances"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "service_instance_adjustments_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "service_instance_adjustments_payment_order_id_fkey" FOREIGN KEY ("payment_order_id") REFERENCES "ordenes_de_pago"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "service_instance_adjustments_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "service_instance_adjustments_reverts_adjustment_id_fkey" FOREIGN KEY ("reverts_adjustment_id") REFERENCES "service_instance_adjustments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "service_instance_adjustments_service_package_id_before_fkey" FOREIGN KEY ("service_package_id_before") REFERENCES "service_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "service_instance_adjustments_service_package_id_after_fkey" FOREIGN KEY ("service_package_id_after") REFERENCES "service_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "service_instance_adjustments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "balance_withdrawals"
  ADD CONSTRAINT "balance_withdrawals_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "balance_withdrawals_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "balance_withdrawals_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Integridad
-- ---------------------------------------------------------------------------
-- Cero se admite: hay servicios gratuitos (un control cuesta S/ 0.00).
ALTER TABLE "service_packages"
  ADD CONSTRAINT "service_packages_unit_price_non_negative"
  CHECK ("unit_price" >= 0),
  -- El paquete no cuesta más que sus sesiones sueltas: si no, al terminarlo
  -- "sobraría" dinero por devolver. (sessions < 1 sólo exime a una fila vieja
  -- inválida, si la hubiera; el API no deja crearlas.)
  ADD CONSTRAINT "service_packages_unit_price_covers_price"
  CHECK ("sessions" < 1 OR "unit_price" * "sessions" >= "price");

ALTER TABLE "service_instances"
  ADD CONSTRAINT "service_instances_unit_session_price_non_negative"
  CHECK ("unit_session_price" IS NULL OR "unit_session_price" >= 0),
  ADD CONSTRAINT "service_instances_unit_session_price_source_check"
  CHECK ("unit_session_price_source" IS NULL OR "unit_session_price_source" IN ('sale', 'backfill')),
  ADD CONSTRAINT "service_instances_unit_session_price_with_source"
  CHECK (("unit_session_price" IS NULL) = ("unit_session_price_source" IS NULL));

ALTER TABLE "service_instance_adjustments"
  ADD CONSTRAINT "service_instance_adjustments_kind_check"
  CHECK ("kind" IN ('package_change', 'early_conclusion', 'conclusion_reversal')),
  -- Sólo una conclusión deshecha apunta al ajuste que deshace.
  ADD CONSTRAINT "service_instance_adjustments_reverts_only_reversal"
  CHECK (("kind" = 'conclusion_reversal') = ("reverts_adjustment_id" IS NOT NULL)),
  -- Cambiar de paquete o concluir sólo acredita saldo; deshacer sólo lo descuenta.
  ADD CONSTRAINT "service_instance_adjustments_balance_delta_sign"
  CHECK (
    ("kind" = 'conclusion_reversal' AND "balance_delta" <= 0)
    OR ("kind" <> 'conclusion_reversal' AND "balance_delta" >= 0)
  ),
  ADD CONSTRAINT "service_instance_adjustments_amounts_non_negative"
  CHECK (
    "final_price_before" >= 0 AND "final_price_after" >= 0
    AND "paid_net_before" >= 0 AND "balance_after" >= 0
    AND ("order_total_before" IS NULL OR "order_total_before" >= 0)
    AND ("order_total_after" IS NULL OR "order_total_after" >= 0)
    AND ("unit_price_used" IS NULL OR "unit_price_used" >= 0)
  ),
  ADD CONSTRAINT "service_instance_adjustments_sessions_check"
  CHECK ("total_sessions_before" > 0 AND "total_sessions_after" > 0 AND "attended_sessions" >= 0),
  -- Los datos de la orden van todos o ninguno (un paquete puede no tener orden).
  ADD CONSTRAINT "service_instance_adjustments_order_fields_together"
  CHECK (
    ("payment_order_id" IS NULL) = ("order_total_before" IS NULL)
    AND ("payment_order_id" IS NULL) = ("order_total_after" IS NULL)
    AND ("payment_order_id" IS NULL) = ("order_status_before" IS NULL)
    AND ("payment_order_id" IS NULL) = ("order_status_after" IS NULL)
  ),
  ADD CONSTRAINT "service_instance_adjustments_unit_price_source_check"
  CHECK (
    ("unit_price_used" IS NULL) = ("unit_price_source" IS NULL)
    AND ("unit_price_source" IS NULL OR "unit_price_source" IN ('sale', 'backfill'))
  ),
  -- Concluir y deshacer exigen decir por qué.
  ADD CONSTRAINT "service_instance_adjustments_reason_required"
  CHECK ("kind" = 'package_change' OR btrim(COALESCE("reason", '')) <> ''),
  ADD CONSTRAINT "service_instance_adjustments_client_request_id_length"
  CHECK (char_length("client_request_id") BETWEEN 8 AND 64);

ALTER TABLE "balance_withdrawals"
  ADD CONSTRAINT "balance_withdrawals_amount_positive"
  CHECK ("amount" > 0),
  -- Se entrega dinero: nunca "con saldo", y no se devuelve a tarjeta desde aquí.
  ADD CONSTRAINT "balance_withdrawals_method_check"
  CHECK ("method" IN ('cash', 'transfer', 'yape', 'plin')),
  ADD CONSTRAINT "balance_withdrawals_balance_after_non_negative"
  CHECK ("balance_after" >= 0),
  -- La nota (a quién se entregó y referencia) es la única constancia de la salida.
  ADD CONSTRAINT "balance_withdrawals_note_required"
  CHECK (btrim("note") <> ''),
  ADD CONSTRAINT "balance_withdrawals_client_request_id_length"
  CHECK (char_length("client_request_id") BETWEEN 8 AND 64),
  -- Los datos de la anulación van todos o ninguno.
  ADD CONSTRAINT "balance_withdrawals_void_fields_together"
  CHECK (
    ("voided_at" IS NULL AND "voided_by_id" IS NULL AND "void_reason" IS NULL AND "void_balance_after" IS NULL)
    OR ("voided_at" IS NOT NULL AND "voided_by_id" IS NOT NULL AND btrim(COALESCE("void_reason", '')) <> ''
        AND "void_balance_after" IS NOT NULL AND "void_balance_after" >= 0)
  );

-- ---------------------------------------------------------------------------
-- Privilegios. Se derivan de lo que cada rol app_* tiene hoy, no de una lista
-- fija por rol: administración los cambia desde Empleados -> Privilegios y una
-- lista fija devolvería permisos que ya quitó.
--
-- Ningún rol recibe UPDATE ni DELETE: el historial de ajustes sólo se inserta y
-- un retiro sólo lo anula administración (que corre como dueño de la base).
-- constants/dbPrivileges.ts impide darlos desde la pantalla.
-- ---------------------------------------------------------------------------
-- privilegios:inicio
DO $$
DECLARE
  app_role text;
BEGIN
  FOR app_role IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\_%' LOOP
    -- Ver paquetes vendidos -> ver su historial de ajustes.
    IF has_table_privilege(app_role, 'service_instances', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "service_instance_adjustments" TO %I', app_role);
    END IF;
    -- Modificar paquetes vendidos -> dejar constancia del ajuste.
    IF has_table_privilege(app_role, 'service_instances', 'UPDATE') THEN
      EXECUTE format('GRANT SELECT, INSERT ON "service_instance_adjustments" TO %I', app_role);
    END IF;
    -- Ver pagos -> ver los retiros de saldo.
    IF has_table_privilege(app_role, 'payments', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "balance_withdrawals" TO %I', app_role);
    END IF;
  END LOOP;

  -- Registrar retiros: sólo el personal médico, además de administración
  -- (decisión de la dueña). Es el único privilegio fijo por rol.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_medical_staff') THEN
    GRANT SELECT, INSERT ON "balance_withdrawals" TO app_medical_staff;
    -- El retiro también descuenta el saldo del paciente. Si administración le
    -- quitó ese privilegio, el retiro responderá 403 hasta que se lo devuelva:
    -- se avisa, pero no se detiene el despliegue por una función que aún no
    -- usa nadie.
    IF NOT has_table_privilege('app_medical_staff', 'patients', 'UPDATE') THEN
      RAISE WARNING 'app_medical_staff no puede modificar patients: no podrá registrar retiros de saldo';
    END IF;
  END IF;
END
$$;
-- privilegios:fin
