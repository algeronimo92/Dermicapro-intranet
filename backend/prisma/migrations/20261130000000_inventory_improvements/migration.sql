-- Mejoras de inventario tras la revisión de noviembre:
--  * Reintentos sin duplicar: compras, devoluciones y conteos guardan el
--    identificador que manda la pantalla (client_request_id, único por persona).
--  * Bajas con motivo en el conteo: parte del faltante de una línea puede
--    marcarse como roto, vencido, regalo o error de compra. No mueve stock
--    aparte (el ajuste del conteo ya bajó todo el faltante).
--  * Ligar después la factura a una compra registrada sin ella: la compra sigue
--    sin poder editarse; un trigger sólo deja llenar invoice_id.
--  * Historial de cambios de la ficha de producto, seguimiento de devoluciones
--    (qué respondió el proveedor) y alias de facturas (cómo escribe cada
--    proveedor un producto) para proponer el producto correcto al leerla.
--  * Último fallo/éxito de la lectura de facturas con IA.

-- CreateEnum
CREATE TYPE "StockLossReason" AS ENUM ('damaged', 'expired', 'gift', 'purchase_error', 'other');

-- CreateEnum
CREATE TYPE "SupplierReturnOutcome" AS ENUM ('replaced', 'credit_note', 'rejected');

-- AlterTable
ALTER TABLE "integration_settings" ADD COLUMN     "last_error_at" TIMESTAMP(3),
ADD COLUMN     "last_error_message" TEXT,
ADD COLUMN     "last_success_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "purchases" ADD COLUMN     "client_request_id" TEXT;

-- AlterTable
ALTER TABLE "stock_count_items" ADD COLUMN     "loss_note" TEXT,
ADD COLUMN     "loss_quantity" INTEGER,
ADD COLUMN     "loss_reason" "StockLossReason";

-- AlterTable
ALTER TABLE "stock_counts" ADD COLUMN     "client_request_id" TEXT;

-- AlterTable
ALTER TABLE "supplier_returns" ADD COLUMN     "client_request_id" TEXT;

-- CreateTable
CREATE TABLE "product_changes" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "old_value" TEXT,
    "new_value" TEXT,
    "changed_by_id" TEXT NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_return_followups" (
    "id" TEXT NOT NULL,
    "return_id" TEXT NOT NULL,
    "outcome" "SupplierReturnOutcome" NOT NULL,
    "followup_date" DATE NOT NULL,
    "note" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_return_followups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_invoice_aliases" (
    "id" TEXT NOT NULL,
    "issuer_ruc" TEXT NOT NULL,
    "description_key" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "updated_by_id" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_invoice_aliases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_changes_product_id_changed_at_idx" ON "product_changes"("product_id", "changed_at" DESC);

-- CreateIndex
CREATE INDEX "supplier_return_followups_return_id_created_at_idx" ON "supplier_return_followups"("return_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "product_invoice_aliases_product_id_idx" ON "product_invoice_aliases"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_invoice_aliases_issuer_ruc_description_key_key" ON "product_invoice_aliases"("issuer_ruc", "description_key");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_client_request_key" ON "purchases"("created_by_id", "client_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_client_request_key" ON "stock_counts"("created_by_id", "client_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_returns_client_request_key" ON "supplier_returns"("created_by_id", "client_request_id");

-- AddForeignKey
ALTER TABLE "product_changes" ADD CONSTRAINT "product_changes_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_changes" ADD CONSTRAINT "product_changes_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_return_followups" ADD CONSTRAINT "supplier_return_followups_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "supplier_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_return_followups" ADD CONSTRAINT "supplier_return_followups_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_invoice_aliases" ADD CONSTRAINT "product_invoice_aliases_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_invoice_aliases" ADD CONSTRAINT "product_invoice_aliases_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Integridad
-- ---------------------------------------------------------------------------
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_client_request_len" CHECK ("client_request_id" IS NULL OR length("client_request_id") BETWEEN 8 AND 64);
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_client_request_len" CHECK ("client_request_id" IS NULL OR length("client_request_id") BETWEEN 8 AND 64);
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_client_request_len" CHECK ("client_request_id" IS NULL OR length("client_request_id") BETWEEN 8 AND 64);

ALTER TABLE "stock_count_items"
  ADD CONSTRAINT "stock_count_items_loss_pair" CHECK (("loss_quantity" IS NULL) = ("loss_reason" IS NULL)),
  ADD CONSTRAINT "stock_count_items_loss_within_shortage" CHECK (
    "loss_quantity" IS NULL OR ("loss_quantity" > 0 AND "loss_quantity" <= "expected_stock" - "counted_stock")
  ),
  ADD CONSTRAINT "stock_count_items_loss_other_needs_note" CHECK (
    "loss_reason" IS NULL OR "loss_reason" <> 'other' OR length(trim(coalesce("loss_note", ''))) > 0
  );

-- Una compra no se edita: sólo se le puede ligar la factura que faltaba (o
-- perderla si se elimina la factura, por la FK). Cambiar una factura ya ligada
-- por otra tampoco se permite.
CREATE FUNCTION "purchases_only_link_invoice"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.id, NEW.purchase_date, NEW.note, NEW.created_by_id, NEW.created_at, NEW.client_request_id)
     IS DISTINCT FROM (OLD.id, OLD.purchase_date, OLD.note, OLD.created_by_id, OLD.created_at, OLD.client_request_id) THEN
    RAISE EXCEPTION 'PURCHASE_IMMUTABLE: una compra registrada no se edita';
  END IF;
  IF OLD.invoice_id IS NOT NULL AND NEW.invoice_id IS NOT NULL AND NEW.invoice_id <> OLD.invoice_id THEN
    RAISE EXCEPTION 'PURCHASE_INVOICE_ALREADY_LINKED: la compra ya tiene factura';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "purchases_only_link_invoice"
  BEFORE UPDATE ON "purchases"
  FOR EACH ROW EXECUTE FUNCTION "purchases_only_link_invoice"();

REVOKE ALL ON FUNCTION "purchases_only_link_invoice"() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Privilegios: quien ya hacía la acción la conserva con las tablas nuevas
-- (constants/modules.ts las exige). El admin puede ajustarlos en Empleados ->
-- Privilegios. Igual que en add_stock_count_drafts, se calcula a partir de lo
-- que cada rol app_* ya tiene, por si el admin los cambió a mano.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  app_role text;
BEGIN
  FOR app_role IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\_%' LOOP
    -- Ver el inventario -> ver el historial de cambios de la ficha.
    IF has_table_privilege(app_role, 'products', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "product_changes" TO %I', app_role);
    END IF;
    -- Editar productos -> dejar rastro del cambio.
    IF has_table_privilege(app_role, 'products', 'UPDATE') THEN
      EXECUTE format('GRANT SELECT, INSERT ON "product_changes" TO %I', app_role);
    END IF;
    -- Ver devoluciones -> ver qué respondió el proveedor.
    IF has_table_privilege(app_role, 'supplier_returns', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "supplier_return_followups" TO %I', app_role);
    END IF;
    -- Registrar devoluciones -> anotar la respuesta del proveedor.
    IF has_table_privilege(app_role, 'supplier_returns', 'INSERT') THEN
      EXECUTE format('GRANT SELECT, INSERT ON "supplier_return_followups" TO %I', app_role);
    END IF;
    -- Registrar compras -> ligar después la factura y aprender cómo escribe
    -- cada proveedor sus productos.
    IF has_table_privilege(app_role, 'purchases', 'INSERT') THEN
      EXECUTE format('GRANT UPDATE ON "purchases" TO %I', app_role);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON "product_invoice_aliases" TO %I', app_role);
    END IF;
  END LOOP;
END
$$;
