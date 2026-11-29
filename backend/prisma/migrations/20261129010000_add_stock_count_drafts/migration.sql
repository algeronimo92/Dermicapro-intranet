-- Borrador del conteo de inventario: el conteo es de todos los productos y
-- puede tomar un buen rato, así que el avance se guarda por persona para
-- retomarlo si se cierra la sesión (antes vivía sólo en la pantalla y se
-- perdía al recargar). Uno por persona; se borra al registrar el conteo.
-- CreateTable
CREATE TABLE "stock_count_drafts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "items" JSONB NOT NULL DEFAULT '{}',
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_count_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_count_drafts_user_id_key" ON "stock_count_drafts"("user_id");

-- AddForeignKey
ALTER TABLE "stock_count_drafts" ADD CONSTRAINT "stock_count_drafts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Cada persona sólo ve y toca su propio borrador. Su rol de PostgreSQL es
-- emp_<id sin guiones>; el admin y los procesos internos corren como dueño de
-- la tabla y no pasan por la política.
ALTER TABLE "stock_count_drafts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "stock_count_drafts_own" ON "stock_count_drafts"
  USING (current_user = 'emp_' || replace(user_id, '-', ''))
  WITH CHECK (current_user = 'emp_' || replace(user_id, '-', ''));

-- Privilegios: quien ya puede registrar conteos (inventario por defecto, o el
-- rol al que el admin se lo haya dado en Empleados -> Privilegios) recibe
-- también el borrador, para no perder la acción "Registrar conteo".
DO $$
DECLARE
  app_role text;
BEGIN
  FOR app_role IN
    SELECT rolname FROM pg_roles
    WHERE rolname LIKE 'app\_%' AND has_table_privilege(rolname, 'stock_counts', 'INSERT')
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON "stock_count_drafts" TO %I', app_role);
  END LOOP;
END
$$;
