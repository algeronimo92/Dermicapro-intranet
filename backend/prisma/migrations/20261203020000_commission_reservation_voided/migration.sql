-- Una comisión de cabina que dependía de una separación (adelanto) se cancela
-- sola cuando esa separación se anula: «un adelanto anulado no cuenta» (regla
-- del dueño). Es un motivo nuevo de cancelación por el sistema, y como
-- 'appointment_reverted' deja nacer otra comisión del mismo paquete si después
-- se registra un adelanto válido.
--
-- Blue-green: sólo se amplía la lista de valores permitidos; la versión
-- anterior nunca escribe el valor nuevo.
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_system_cancel_reason_check";
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_system_cancel_reason_check"
  CHECK (
    "system_cancel_reason" IS NULL
    OR ("status" = 'cancelled'
        AND "system_cancel_reason" IN ('duplicate_per_session', 'appointment_reverted', 'reservation_voided'))
  );
