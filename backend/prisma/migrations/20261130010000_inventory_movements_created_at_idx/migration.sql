-- Resumen (rotación) y la lista de movimientos de todo el inventario filtran
-- por fecha sin producto: el índice existente empieza por product_id y no sirve.
CREATE INDEX "inventory_movements_created_at_idx" ON "inventory_movements"("created_at" DESC, "id" DESC);
