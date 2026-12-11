-- Historial de cambios de una cita: cada cambio de fecha y cada cambio de
-- estado, con quién lo hizo y cuándo.
--
-- Por qué: en «Deudas» hace falta saber cuántas veces reagendó un paciente. La
-- cita sólo guarda su fecha y su estado de hoy: al moverla de día, la fecha
-- anterior se perdía. Desde esta migración cada cambio deja una fila aquí. No
-- hay relleno posible: lo anterior no quedó guardado en ningún lado.
--
-- Sólo se inserta. Nadie edita ni borra el historial.

CREATE TABLE "appointment_changes" (
    "id" TEXT NOT NULL,
    "appointment_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "from_status" "AppointmentStatus",
    "to_status" "AppointmentStatus",
    "from_date" TIMESTAMP(3),
    "to_date" TIMESTAMP(3),
    "reason" TEXT,
    -- Reagendar una cita «no asistió» crea una cita nueva: la fila va en la
    -- nueva y aquí queda la cita a la que el paciente faltó.
    "replaced_appointment_id" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_changes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "appointment_changes_appointment_idx" ON "appointment_changes"("appointment_id", "created_at");
CREATE INDEX "appointment_changes_replaced_appointment_idx" ON "appointment_changes"("replaced_appointment_id");
CREATE INDEX "appointment_changes_created_by_id_idx" ON "appointment_changes"("created_by_id");

-- El historial acompaña a su cita (igual que sus sesiones y sus notas). Las
-- citas no se borran: se cancelan.
ALTER TABLE "appointment_changes"
  ADD CONSTRAINT "appointment_changes_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_changes_replaced_appointment_id_fkey" FOREIGN KEY ("replaced_appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_changes_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "appointment_changes"
  ADD CONSTRAINT "appointment_changes_kind_check"
  CHECK ("kind" IN ('rescheduled', 'status_changed')),
  -- Un cambio de fecha dice de qué fecha a qué fecha.
  ADD CONSTRAINT "appointment_changes_rescheduled_has_dates"
  CHECK ("kind" <> 'rescheduled' OR ("from_date" IS NOT NULL AND "to_date" IS NOT NULL)),
  -- Un cambio de estado dice de qué estado a qué estado, y son distintos.
  ADD CONSTRAINT "appointment_changes_status_changed_has_statuses"
  CHECK (
    "kind" <> 'status_changed'
    OR ("from_status" IS NOT NULL AND "to_status" IS NOT NULL AND "from_status" <> "to_status")
  ),
  -- Sólo un cambio de fecha puede venir de otra cita, y nunca de sí misma.
  ADD CONSTRAINT "appointment_changes_replaced_only_rescheduled"
  CHECK (
    "replaced_appointment_id" IS NULL
    OR ("kind" = 'rescheduled' AND "replaced_appointment_id" <> "appointment_id")
  ),
  ADD CONSTRAINT "appointment_changes_reason_length"
  CHECK ("reason" IS NULL OR (btrim("reason") <> '' AND char_length("reason") <= 500));

-- ---------------------------------------------------------------------------
-- Privilegios. Se derivan de lo que cada rol app_* tiene hoy sobre las citas,
-- no de una lista fija por rol: administración los cambia desde Empleados ->
-- Privilegios y una lista fija devolvería permisos que ya quitó.
--
-- Quien puede crear o modificar citas tiene que poder dejar el registro: sin
-- esto, editar o cancelar una cita respondería 403 a todo el que no es
-- administración. Ningún rol recibe UPDATE ni DELETE (el historial sólo se
-- inserta); constants/dbPrivileges.ts impide darlos desde la pantalla.
-- ---------------------------------------------------------------------------
-- privilegios:inicio
DO $$
DECLARE
  app_role text;
BEGIN
  FOR app_role IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\_%' LOOP
    -- Ver citas -> ver su historial.
    IF has_table_privilege(app_role, 'appointments', 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON "appointment_changes" TO %I', app_role);
    END IF;
    -- Crear o modificar citas -> dejar constancia del cambio.
    IF has_table_privilege(app_role, 'appointments', 'UPDATE')
       OR has_table_privilege(app_role, 'appointments', 'INSERT') THEN
      EXECUTE format('GRANT SELECT, INSERT ON "appointment_changes" TO %I', app_role);
    END IF;
  END LOOP;
END
$$;
-- privilegios:fin
