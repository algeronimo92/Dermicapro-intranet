-- Concilia el servicio de interés de las citas que se quedaron sin él.
--
-- 20261202020000_appointment_interests_manual_commissions rellenó cada cita
-- con lo que tenía ese día, pero quedaron fuera dos grupos:
--   * Las citas que creó o reagendó la versión anterior del backend mientras
--     convivían las dos durante el despliegue (blue-green): esa versión no
--     conocía la tabla.
--   * Las citas canceladas: al cancelar se quitan sus sesiones, y el relleno
--     sólo miraba las que seguían vivas.
--
-- Sólo toca citas sin ninguna fila de interés: una cita que ya tiene la suya
-- no cambia. Se toma lo que la cita tiene hoy; si no le queda nada (cancelada),
-- lo que se le quitó al cancelarla. Si en cabina ya se había cambiado el
-- servicio antes de esta conciliación, no hay forma de saber el original: queda
-- lo que tiene. Todo con source = 'backfill'.
-- conciliar-intereses:inicio
INSERT INTO "appointment_interests"
  ("id", "appointment_id", "service_id", "service_package_id", "service_instance_id", "price", "seller_id", "source", "created_at")
SELECT gen_random_uuid()::text, d."appointment_id", si."service_id", si."service_package_id", si."id",
       si."final_price", si."created_by_id", 'backfill', d."created_at"
FROM (
  SELECT s."appointment_id", s."service_instance_id", min(s."created_at") AS "created_at"
  FROM "sessions" AS s
  WHERE NOT EXISTS (SELECT 1 FROM "appointment_interests" AS i WHERE i."appointment_id" = s."appointment_id")
    AND (
      s."deleted_at" IS NULL
      OR (
        s."delete_reason" = 'Cita cancelada'
        -- Sólo si a la cita no le queda ninguna sesión viva.
        AND NOT EXISTS (
          SELECT 1 FROM "sessions" AS live
          WHERE live."appointment_id" = s."appointment_id" AND live."deleted_at" IS NULL
        )
      )
    )
  GROUP BY s."appointment_id", s."service_instance_id"
) AS d
JOIN "service_instances" AS si ON si."id" = d."service_instance_id";
-- conciliar-intereses:fin
