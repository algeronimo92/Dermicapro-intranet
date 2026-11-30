-- Diagnóstico previo al plan PLAN_CAMBIO_PAQUETE_Y_DEVOLUCIONES.md (PR 0).
-- Solo lectura: toda la sesión corre en una transacción READ ONLY y termina en ROLLBACK.
-- No muestra nombres, DNI ni teléfonos: solo conteos, montos e identificadores internos.
-- Uso: psql -X -v ON_ERROR_STOP=1 -f diagnostico-paquetes-comisiones.sql

\pset pager off
\pset null '(null)'
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';

\echo '=== 1. Comisiones: totales por estado ==='
SELECT status::text AS estado, count(*) AS comisiones, sum(commission_amount) AS monto
FROM commissions GROUP BY 1 ORDER BY 1;

\echo '=== 2. Paquetes con más de una comisión (el fallo de multiplicación) ==='
WITH por_paquete AS (
  SELECT service_instance_id, count(*) AS n
  FROM commissions WHERE service_instance_id IS NOT NULL
  GROUP BY 1
)
SELECT count(*) FILTER (WHERE n > 1) AS paquetes_con_duplicadas,
       count(*) FILTER (WHERE n = 1) AS paquetes_con_una,
       coalesce(sum(n - 1) FILTER (WHERE n > 1), 0) AS comisiones_sobrantes,
       (SELECT count(*) FROM commissions WHERE service_instance_id IS NULL) AS comisiones_sin_paquete
FROM por_paquete;

\echo '=== 3. Comisiones sobrantes por estado (sobrevive una por paquete: pagada > aprobada > pendiente, luego la más antigua) ==='
WITH orden AS (
  SELECT c.*, row_number() OVER (
           PARTITION BY service_instance_id
           ORDER BY CASE status::text WHEN 'paid' THEN 1 WHEN 'approved' THEN 2 WHEN 'pending' THEN 3 ELSE 4 END,
                    created_at, id) AS puesto
  FROM commissions c
  WHERE service_instance_id IS NOT NULL AND status::text IN ('paid', 'approved', 'pending')
)
SELECT status::text AS estado, count(*) AS sobrantes, sum(commission_amount) AS monto_sobrante
FROM orden WHERE puesto > 1 GROUP BY 1 ORDER BY 1;

\echo '=== 4. Sobrantes ya pagadas, por vendedor (id interno) ==='
WITH orden AS (
  SELECT c.*, row_number() OVER (
           PARTITION BY service_instance_id
           ORDER BY CASE status::text WHEN 'paid' THEN 1 WHEN 'approved' THEN 2 WHEN 'pending' THEN 3 ELSE 4 END,
                    created_at, id) AS puesto
  FROM commissions c
  WHERE service_instance_id IS NOT NULL AND status::text IN ('paid', 'approved', 'pending')
)
SELECT sales_person_id, count(*) AS pagadas_de_mas, sum(commission_amount) AS monto
FROM orden WHERE puesto > 1 AND status::text = 'paid' GROUP BY 1 ORDER BY 3 DESC;

\echo '=== 5. Paquetes con alguna comisión rechazada o cancelada y además otra viva ==='
SELECT count(*) AS paquetes
FROM (
  SELECT service_instance_id
  FROM commissions WHERE service_instance_id IS NOT NULL
  GROUP BY 1
  HAVING bool_or(status::text IN ('rejected', 'cancelled'))
     AND bool_or(status::text IN ('pending', 'approved', 'paid'))
) t;

\echo '=== 6. Comisiones cuyo vendedor no es quien creó el paquete ==='
SELECT count(*) AS comisiones
FROM commissions c JOIN service_instances si ON si.id = c.service_instance_id
WHERE c.sales_person_id <> si.created_by_id;

\echo '=== 7. Paquetes vendidos según el rol de quien los creó ==='
SELECT coalesce(r.name, '(sin rol)') AS rol_creador, count(*) AS paquetes
FROM service_instances si
JOIN users u ON u.id = si.created_by_id
LEFT JOIN roles r ON r.id = u.role_id
GROUP BY 1 ORDER BY 2 DESC;

\echo '=== 8. Órdenes de pago cuyo total no coincide con la suma de sus paquetes ==='
WITH suma AS (
  SELECT po.id, po.status::text AS estado, po.total_amount, coalesce(sum(si.final_price), 0) AS suma_paquetes
  FROM ordenes_de_pago po LEFT JOIN service_instances si ON si.payment_order_id = po.id
  GROUP BY po.id
)
SELECT estado, count(*) AS ordenes, sum(total_amount - suma_paquetes) AS diferencia_total
FROM suma WHERE total_amount <> suma_paquetes GROUP BY 1 ORDER BY 1;

\echo '=== 9. Paquetes donde precio original - descuento no es el precio final ==='
SELECT count(*) AS paquetes FROM service_instances WHERE original_price - discount <> final_price;

\echo '=== 10. Órdenes con más pagado (sin anulados) que su total ==='
WITH pagado AS (
  SELECT po.id, po.status::text AS estado, po.total_amount,
         coalesce(sum(p.amount_paid) FILTER (WHERE p.voided_at IS NULL), 0) AS pagado
  FROM ordenes_de_pago po LEFT JOIN payments p ON p.payment_order_id = po.id
  GROUP BY po.id
)
SELECT estado, count(*) AS ordenes, sum(pagado - total_amount) AS pagado_de_mas
FROM pagado WHERE pagado > total_amount GROUP BY 1 ORDER BY 1;

\echo '=== 11. Órdenes cuyo estado no corresponde a lo pagado ==='
WITH pagado AS (
  SELECT po.id, po.status::text AS estado, po.total_amount,
         coalesce(sum(p.amount_paid) FILTER (WHERE p.voided_at IS NULL), 0) AS pagado
  FROM ordenes_de_pago po LEFT JOIN payments p ON p.payment_order_id = po.id
  WHERE po.status::text <> 'cancelled'
  GROUP BY po.id
)
SELECT estado AS estado_guardado,
       CASE WHEN pagado >= total_amount THEN 'paid' WHEN pagado > 0 THEN 'partial' ELSE 'pending' END AS estado_calculado,
       count(*) AS ordenes
FROM pagado
WHERE estado <> CASE WHEN pagado >= total_amount THEN 'paid' WHEN pagado > 0 THEN 'partial' ELSE 'pending' END
GROUP BY 1, 2 ORDER BY 1, 2;

\echo '=== 12. Pagos por tipo, con o sin orden, anulados o no ==='
SELECT payment_type::text AS tipo, (payment_order_id IS NOT NULL) AS con_orden, (voided_at IS NOT NULL) AS anulado,
       count(*) AS pagos, sum(amount_paid) AS monto
FROM payments GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

\echo '=== 13. Saldo a favor: pacientes con saldo y total ==='
SELECT count(*) FILTER (WHERE account_balance > 0) AS pacientes_con_saldo,
       sum(account_balance) AS saldo_total,
       count(*) FILTER (WHERE account_balance < 0) AS pacientes_con_saldo_negativo
FROM patients;

\echo '=== 14. Sesiones: repetidas, sin número o por encima del total del paquete ==='
SELECT
  (SELECT count(*) FROM (
     SELECT 1 FROM sessions s JOIN appointments a ON a.id = s.appointment_id
     WHERE s.deleted_at IS NULL AND s.session_number IS NOT NULL
       AND a.status::text IN ('reserved', 'in_progress', 'attended')
     GROUP BY s.service_instance_id, s.session_number HAVING count(*) > 1) t) AS numeros_repetidos,
  (SELECT count(*) FROM sessions WHERE deleted_at IS NULL AND session_number IS NULL) AS sin_numero,
  (SELECT count(*) FROM sessions s JOIN service_instances si ON si.id = s.service_instance_id
     WHERE s.deleted_at IS NULL AND s.session_number > si.total_sessions) AS numero_mayor_al_total,
  (SELECT count(*) FROM appointments a
     WHERE a.status::text <> 'cancelled'
       AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.appointment_id = a.id AND s.deleted_at IS NULL)) AS citas_sin_sesiones;

\echo '=== 15. Paquetes vendidos: concluidos, huérfanos y con más atendidas que su total ==='
WITH uso AS (
  SELECT si.id, si.total_sessions, si.concluded_at, si.payment_order_id,
         count(s.id) FILTER (WHERE s.deleted_at IS NULL) AS sesiones_activas,
         count(s.id) FILTER (WHERE s.deleted_at IS NULL AND a.status::text = 'attended') AS atendidas
  FROM service_instances si
  LEFT JOIN sessions s ON s.service_instance_id = si.id
  LEFT JOIN appointments a ON a.id = s.appointment_id
  GROUP BY si.id
)
SELECT count(*) AS paquetes_vendidos,
       count(*) FILTER (WHERE concluded_at IS NOT NULL) AS concluidos,
       count(*) FILTER (WHERE concluded_at IS NOT NULL AND atendidas > 0 AND atendidas < total_sessions) AS concluidos_a_medias,
       count(*) FILTER (WHERE sesiones_activas = 0 AND payment_order_id IS NOT NULL) AS huerfanos_con_orden,
       count(*) FILTER (WHERE atendidas > total_sessions) AS mas_atendidas_que_total
FROM uso;

\echo '=== 16. Paquetes concluidos por mes (últimos 12 meses) ==='
SELECT to_char(date_trunc('month', concluded_at), 'YYYY-MM') AS mes, count(*) AS concluidos
FROM service_instances
WHERE concluded_at >= now() - interval '12 months'
GROUP BY 1 ORDER BY 1;

\echo '=== 17. Catálogo: paquetes activos y si su servicio tiene paquete de 1 sesión ==='
WITH x1 AS (
  SELECT service_id, count(*) AS cuantos_x1, min(price) AS precio_x1
  FROM service_packages WHERE sessions = 1 AND is_active AND deleted_at IS NULL
  GROUP BY 1
)
SELECT sp.id AS paquete_id, s.name AS servicio, coalesce(sp.label, '') AS etiqueta, sp.sessions AS sesiones,
       sp.price AS precio, coalesce(x1.cuantos_x1, 0) AS paquetes_x1_del_servicio, x1.precio_x1,
       CASE WHEN x1.precio_x1 IS NULL THEN round(sp.price / sp.sessions, 2) ELSE x1.precio_x1 END AS precio_por_sesion_propuesto
FROM service_packages sp
JOIN services s ON s.id = sp.service_id
LEFT JOIN x1 ON x1.service_id = sp.service_id
WHERE sp.is_active AND sp.deleted_at IS NULL
ORDER BY s.name, sp.sessions;

ROLLBACK;
