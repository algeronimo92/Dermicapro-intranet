-- Una comisión por paquete vendido.
--
-- Hasta ahora se creaba una comisión cada vez que se atendía una cita, sobre el
-- precio completo del paquete: un x3 atendido en tres citas generaba tres. La
-- regla de la clínica es una sola por paquete, al atender su primera sesión.
--
--  * system_cancel_reason distingue lo que canceló el sistema de lo que canceló
--    administración: 'duplicate_per_session' (la limpieza de abajo) y
--    'appointment_reverted' (se deshizo la atención de la cita; es la única
--    cancelada que deja nacer otra comisión del mismo paquete). No sirve una
--    marca en notes: cancelar a mano la sobrescribe.
--  * Limpieza de las duplicadas que ya existen. Por paquete sobrevive una:
--    pagada > aprobada > pendiente y, a igualdad, la más antigua. Las sobrantes
--    pendientes o aprobadas se cancelan (todavía no se entregó dinero). Las
--    pagadas no se tocan: es dinero entregado y lo decide la dueña. Si el
--    paquete tiene una comisión rechazada, administración ya decidió sobre él:
--    no sobrevive ninguna pendiente ni aprobada. Las comisiones sin paquete
--    quedan fuera.
--  * El índice único parcial es la red de seguridad: no puede haber dos
--    comisiones vivas (pendiente o aprobada) del mismo paquete. Las pagadas
--    duplicadas históricas no chocan con él. Prisma no expresa índices
--    parciales, así que vive solo aquí.

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN "system_cancel_reason" TEXT;

-- ---------------------------------------------------------------------------
-- Limpieza de comisiones duplicadas por sesión
-- ---------------------------------------------------------------------------
WITH vivas AS (
  SELECT c."id",
         row_number() OVER (
           PARTITION BY c."service_instance_id"
           ORDER BY CASE c."status" WHEN 'paid' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END,
                    c."created_at", c."id"
         ) AS puesto,
         EXISTS (
           SELECT 1 FROM "commissions" r
           WHERE r."service_instance_id" = c."service_instance_id" AND r."status" = 'rejected'
         ) AS paquete_con_rechazada
  FROM "commissions" c
  WHERE c."service_instance_id" IS NOT NULL
    AND c."status" IN ('paid', 'approved', 'pending')
)
UPDATE "commissions" c
SET "status" = 'cancelled',
    "system_cancel_reason" = 'duplicate_per_session',
    "notes" = concat_ws(
      E'\n',
      NULLIF(c."notes", ''),
      CASE WHEN v.puesto = 1
        THEN 'Cancelada: el paquete ya tenía una comisión rechazada'
        ELSE 'Duplicada: la comisión es por paquete, no por sesión'
      END
    ),
    "updated_at" = CURRENT_TIMESTAMP
FROM vivas v
WHERE v."id" = c."id"
  AND c."status" IN ('pending', 'approved')
  AND (v.puesto > 1 OR v.paquete_con_rechazada);

-- ---------------------------------------------------------------------------
-- Integridad
-- ---------------------------------------------------------------------------
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_system_cancel_reason_check"
  CHECK (
    "system_cancel_reason" IS NULL
    OR ("status" = 'cancelled' AND "system_cancel_reason" IN ('duplicate_per_session', 'appointment_reverted'))
  );

-- CreateIndex
CREATE UNIQUE INDEX "commissions_one_live_per_instance" ON "commissions" ("service_instance_id")
  WHERE "service_instance_id" IS NOT NULL AND "status" IN ('pending', 'approved');
