-- Venta de productos (módulo aparte de los servicios).
--
-- - product_sales: la venta. Se cobra completa en el momento (sin fiado), al
--   precio del catálogo (sin descuentos) y sin comprobante. No se edita ni se
--   borra: sólo se puede anular una vez (trigger product_sales_only_void).
-- - product_sale_items: cada producto con el precio de ese día. Su salida de
--   stock es un inventory_movements (reason sale) ligado a la línea; anular la
--   venta deja la entrada de vuelta (reason sale_void) ligada a la misma línea.
-- - product_sale_payments: cómo se pagó (varios métodos, nunca saldo a favor).
-- - product_sale_commissions: S/ X por unidad vendida (configuración del
--   sistema, copiada en cada fila) para quien vendió.

-- AlterEnum
ALTER TYPE "InventoryMovementReason" ADD VALUE 'sale_void';

-- AlterTable
ALTER TABLE "inventory_movements" ADD COLUMN     "product_sale_item_id" TEXT;

-- CreateTable
CREATE TABLE "product_sales" (
    "id" TEXT NOT NULL,
    "sale_number" SERIAL NOT NULL,
    "patient_id" TEXT,
    "customer_name" TEXT,
    "seller_id" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "total" DECIMAL(10,2) NOT NULL,
    "note" TEXT,
    "client_request_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by_id" TEXT,
    "void_reason" TEXT,

    CONSTRAINT "product_sales_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_sales_total_positive" CHECK ("total" > 0),
    CONSTRAINT "product_sales_customer_name_length" CHECK ("customer_name" IS NULL OR char_length("customer_name") BETWEEN 1 AND 100),
    CONSTRAINT "product_sales_note_length" CHECK ("note" IS NULL OR char_length("note") <= 300),
    CONSTRAINT "product_sales_client_request_id_length" CHECK ("client_request_id" IS NULL OR char_length("client_request_id") BETWEEN 8 AND 64),
    CONSTRAINT "product_sales_void_complete" CHECK (
      ("voided_at" IS NULL AND "voided_by_id" IS NULL AND "void_reason" IS NULL)
      OR ("voided_at" IS NOT NULL AND "voided_by_id" IS NOT NULL AND char_length(btrim("void_reason")) BETWEEN 1 AND 500)
    )
);

-- CreateTable
CREATE TABLE "product_sale_items" (
    "id" TEXT NOT NULL,
    "sale_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price" DECIMAL(10,2) NOT NULL,
    "line_total" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "product_sale_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_sale_items_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "product_sale_items_unit_price_positive" CHECK ("unit_price" > 0),
    -- Sin descuentos: la línea es siempre unidades × precio.
    CONSTRAINT "product_sale_items_line_total" CHECK ("line_total" = "quantity" * "unit_price")
);

-- CreateTable
CREATE TABLE "product_sale_payments" (
    "id" TEXT NOT NULL,
    "sale_id" TEXT NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "product_sale_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_sale_payments_amount_positive" CHECK ("amount" > 0),
    -- Los productos no se pagan con el saldo a favor de los tratamientos.
    CONSTRAINT "product_sale_payments_no_account_credit" CHECK ("method" <> 'account_credit')
);

-- CreateTable
CREATE TABLE "product_sale_commissions" (
    "id" TEXT NOT NULL,
    "sale_item_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "amount_per_unit" DECIMAL(10,2) NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "status" "CommissionStatus" NOT NULL DEFAULT 'pending',
    "approved_at" TIMESTAMP(3),
    "approved_by_id" TEXT,
    "paid_at" TIMESTAMP(3),
    "paid_by_id" TEXT,
    "rejection_reason" TEXT,
    "system_cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_sale_commissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_sale_commissions_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "product_sale_commissions_amount_per_unit_positive" CHECK ("amount_per_unit" > 0),
    CONSTRAINT "product_sale_commissions_amount" CHECK ("amount" = "quantity" * "amount_per_unit")
);

-- CreateIndex
CREATE UNIQUE INDEX "product_sales_sale_number_key" ON "product_sales"("sale_number");

-- CreateIndex
CREATE INDEX "product_sales_created_at_idx" ON "product_sales"("created_at" DESC);

-- CreateIndex
CREATE INDEX "product_sales_patient_id_idx" ON "product_sales"("patient_id");

-- CreateIndex
CREATE INDEX "product_sales_seller_id_created_at_idx" ON "product_sales"("seller_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "product_sales_voided_at_idx" ON "product_sales"("voided_at");

-- CreateIndex
CREATE UNIQUE INDEX "product_sales_created_by_id_client_request_id_key" ON "product_sales"("created_by_id", "client_request_id");

-- CreateIndex
CREATE INDEX "product_sale_items_product_id_idx" ON "product_sale_items"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_sale_items_sale_id_product_id_key" ON "product_sale_items"("sale_id", "product_id");

-- CreateIndex
CREATE INDEX "product_sale_payments_sale_id_idx" ON "product_sale_payments"("sale_id");

-- CreateIndex
CREATE INDEX "product_sale_payments_method_idx" ON "product_sale_payments"("method");

-- CreateIndex
CREATE UNIQUE INDEX "product_sale_commissions_sale_item_id_key" ON "product_sale_commissions"("sale_item_id");

-- CreateIndex
CREATE INDEX "product_sale_commissions_seller_id_status_idx" ON "product_sale_commissions"("seller_id", "status");

-- CreateIndex
CREATE INDEX "product_sale_commissions_status_created_at_idx" ON "product_sale_commissions"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "inventory_movements_product_sale_item_id_idx" ON "inventory_movements"("product_sale_item_id");

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_product_sale_item_id_fkey" FOREIGN KEY ("product_sale_item_id") REFERENCES "product_sale_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sales" ADD CONSTRAINT "product_sales_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sales" ADD CONSTRAINT "product_sales_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sales" ADD CONSTRAINT "product_sales_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sales" ADD CONSTRAINT "product_sales_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sale_items" ADD CONSTRAINT "product_sale_items_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "product_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sale_items" ADD CONSTRAINT "product_sale_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sale_payments" ADD CONSTRAINT "product_sale_payments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "product_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sale_commissions" ADD CONSTRAINT "product_sale_commissions_sale_item_id_fkey" FOREIGN KEY ("sale_item_id") REFERENCES "product_sale_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sale_commissions" ADD CONSTRAINT "product_sale_commissions_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sale_commissions" ADD CONSTRAINT "product_sale_commissions_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_sale_commissions" ADD CONSTRAINT "product_sale_commissions_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Una venta registrada no cambia: lo único que se le puede hacer es anularla,
-- una sola vez (llenar voided_at, voided_by_id y void_reason).
CREATE FUNCTION "product_sales_only_void"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRODUCT_SALE_ALREADY_VOIDED: la venta ya está anulada';
  END IF;
  IF NEW.voided_at IS NULL
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.sale_number IS DISTINCT FROM OLD.sale_number
     OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
     OR NEW.seller_id IS DISTINCT FROM OLD.seller_id
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
     OR NEW.total IS DISTINCT FROM OLD.total
     OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'PRODUCT_SALE_IMMUTABLE: una venta registrada no se modifica, sólo se anula';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "product_sales_only_void"
  BEFORE UPDATE ON "product_sales"
  FOR EACH ROW EXECUTE FUNCTION "product_sales_only_void"();

-- Las líneas y los pagos de una venta no se modifican nunca.
CREATE FUNCTION "product_sale_rows_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'PRODUCT_SALE_IMMUTABLE: una venta registrada no se modifica, sólo se anula';
END
$$;

CREATE TRIGGER "product_sale_items_immutable"
  BEFORE UPDATE ON "product_sale_items"
  FOR EACH ROW EXECUTE FUNCTION "product_sale_rows_immutable"();

CREATE TRIGGER "product_sale_payments_immutable"
  BEFORE UPDATE ON "product_sale_payments"
  FOR EACH ROW EXECUTE FUNCTION "product_sale_rows_immutable"();

REVOKE ALL ON FUNCTION "product_sales_only_void"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "product_sale_rows_immutable"() FROM PUBLIC;

-- Privilegios iniciales (decisión de la dueña): vende el personal de cabina
-- (médico y asistente); ventas no tiene acceso. Anular y aprobar o pagar
-- comisiones queda para administración (dueño de las tablas). El admin puede
-- ajustarlos en Empleados -> Privilegios de BD.
-- privilegios:inicio
DO $$
DECLARE
  app_role TEXT;
BEGIN
  FOREACH app_role IN ARRAY ARRAY['app_medical_staff', 'app_assistant'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
      EXECUTE format('GRANT SELECT, INSERT ON "product_sales", "product_sale_items", "product_sale_payments", "product_sale_commissions" TO %I', app_role);
      -- Vender baja el stock (SELECT ... FOR UPDATE y UPDATE) y deja su movimiento.
      EXECUTE format('GRANT SELECT, UPDATE ON "products" TO %I', app_role);
      EXECUTE format('GRANT SELECT, INSERT ON "inventory_movements" TO %I', app_role);
    END IF;
  END LOOP;
END
$$;

-- El correlativo lo usa cualquiera a quien se le dé INSERT en product_sales
-- desde la pantalla de privilegios (que sólo maneja tablas): sin la secuencia,
-- ese INSERT fallaría. Usarla sin poder insertar no permite nada.
DO $$
DECLARE
  app_role TEXT;
BEGIN
  FOR app_role IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\_%' LOOP
    EXECUTE format('GRANT USAGE ON SEQUENCE "product_sales_sale_number_seq" TO %I', app_role);
  END LOOP;
END
$$;
-- privilegios:fin
