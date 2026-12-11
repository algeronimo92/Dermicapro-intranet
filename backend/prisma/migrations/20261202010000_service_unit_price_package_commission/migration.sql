-- Catálogo: el precio por sesión sin descuento es del servicio y la comisión es
-- de cada paquete.
--
-- Hasta aquí era al revés: el servicio tenía una «comisión por defecto» que sus
-- paquetes heredaban, y el precio de una sesión suelta se escribía en cada
-- paquete (con el riesgo de que dos paquetes del mismo servicio dijeran cosas
-- distintas).
--
-- El despliegue es blue-green: esta migración corre mientras la versión
-- anterior sigue atendiendo, y un rollback la deja atendiendo. Por eso aquí NO
-- se borra nada que esa versión lea:
--   * services.commission_type / commission_rate / commission_fixed_amount /
--     commission_notes quedan en la tabla, sin uso. Se borran en un despliegue
--     posterior.
--   * service_packages.unit_price se queda para siempre: es la copia del precio
--     del servicio con la que el CHECK service_packages_unit_price_covers_price
--     sigue comparando (un CHECK no puede mirar otra tabla). El API la mantiene
--     igual a la del servicio.

-- ---------------------------------------------------------------------------
-- 1. Precio por sesión sin descuento del servicio
-- ---------------------------------------------------------------------------
-- Nullable: un servicio sin paquetes no tiene de dónde sacarlo, y la versión
-- anterior crea servicios sin conocer la columna. El API lo exige al guardar.
ALTER TABLE "services" ADD COLUMN "unit_price" DECIMAL(10,2);

-- El mayor de sus paquetes vigentes (si no tiene, de los eliminados). El mayor
-- y no otro: así ningún paquete existente pasa a costar más que sus sesiones
-- sueltas. En un catálogo sin tocar coincide con el precio del paquete de 1
-- sesión, que es de donde salió el valor de cada paquete.
-- relleno-servicios:inicio
UPDATE "services" AS s
SET "unit_price" = COALESCE(
  (SELECT max(p."unit_price") FROM "service_packages" AS p
    WHERE p."service_id" = s."id" AND p."deleted_at" IS NULL),
  (SELECT max(p."unit_price") FROM "service_packages" AS p
    WHERE p."service_id" = s."id")
);
-- relleno-servicios:fin

-- Los paquetes vigentes quedan con la copia igual a la de su servicio. Sólo
-- puede subir, así que el CHECK se sigue cumpliendo. Los eliminados conservan
-- la suya: se igualan (y se revisan) si alguien los restaura.
-- Los paquetes ya vendidos no cambian: guardan su propia foto del día de la
-- venta (service_instances.unit_session_price).
-- relleno-copias:inicio
UPDATE "service_packages" AS p
SET "unit_price" = s."unit_price"
FROM "services" AS s
WHERE s."id" = p."service_id"
  AND p."deleted_at" IS NULL
  AND s."unit_price" IS NOT NULL
  AND p."unit_price" <> s."unit_price";
-- relleno-copias:fin

-- ---------------------------------------------------------------------------
-- 2. Comisión de cada paquete
-- ---------------------------------------------------------------------------
-- Cada paquete queda con la comisión que hoy se le calcula, escrita en él:
--   * la suya si ya tenía; si no, la de su servicio (la que heredaba);
--   * tipo distinto de 'fixed' -> porcentaje;
--   * porcentaje sin valor -> 5 % (0.05): es lo que el sistema venía pagando
--     aunque la pantalla mostrara «-»; monto fijo sin valor -> S/ 0.
-- Ninguna comisión ya generada cambia, y las próximas salen igual que antes.
-- relleno-comisiones:inicio
WITH effective AS (
  SELECT p."id",
    CASE WHEN p."commission_type" IS NOT NULL THEN p."commission_type" ELSE s."commission_type" END AS "type",
    CASE WHEN p."commission_type" IS NOT NULL THEN p."commission_rate" ELSE s."commission_rate" END AS "rate",
    CASE WHEN p."commission_type" IS NOT NULL THEN p."commission_fixed_amount" ELSE s."commission_fixed_amount" END AS "fixed"
  FROM "service_packages" AS p
  JOIN "services" AS s ON s."id" = p."service_id"
)
UPDATE "service_packages" AS p
SET "commission_type" = CASE WHEN e."type" = 'fixed' THEN 'fixed' ELSE 'percentage' END,
    "commission_rate" = CASE WHEN e."type" = 'fixed' THEN NULL ELSE COALESCE(e."rate", 0.05) END,
    "commission_fixed_amount" = CASE WHEN e."type" = 'fixed' THEN COALESCE(e."fixed", 0) ELSE NULL END
FROM effective AS e
WHERE e."id" = p."id";
-- relleno-comisiones:fin
