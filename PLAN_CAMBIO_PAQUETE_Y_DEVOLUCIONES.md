# Plan: cambio de paquete, devolución a saldo, retiro de saldo y comisión única por paquete

Estado: plan aprobable, sin código escrito. Fecha: 2026-11-30.
Rutas relativas a la raíz del repo. `AC` = `backend/src/controllers/appointments.controller.ts`.
En el código conviven nombres viejos: "Order/order" = paquete vendido (`ServiceInstance`), "AppointmentService" = sesión (`Session`).

## Resumen

1. **Comisiones.** Hoy un paquete x3 atendido en tres citas genera tres comisiones (AC:776-816). Pasa a generar **una sola**, al atender la primera sesión. Las duplicadas que aún no se pagaron se cancelan; las ya pagadas no se tocan y se listan para la dueña.
2. **Caso 1 (antes de la primera sesión).** Botón nuevo "Cambiar paquete" en la cita. El paquete vendido se cambia por otro del mismo servicio al precio con descuento de ese paquete (ver S2); la orden de pago se recalcula y lo pagado de más pasa a saldo a favor. La comisión todavía no existe: nacerá sobre el paquete nuevo.
3. **Caso 2 (después de sesiones hechas).** "Concluir tratamiento" en la ficha deja de ser dos llamadas sueltas y pasa a una sola operación: valora las sesiones hechas a precio de sesión suelta (sin descuento de paquete), baja el precio del paquete, recalcula la orden y pasa el excedente a saldo. La comisión no cambia.
4. **Retiro de saldo.** Operación nueva y separada ("Devolver dinero al paciente"): registra la salida de dinero (efectivo, Yape, Plin o transferencia) contra el saldo a favor. La caja del día la muestra aparte.
5. **Nunca se devuelve dinero directamente**: siempre son dos pasos y dos registros (devolución a saldo, luego retiro).
6. El monto lo calcula el servidor y nadie lo edita ni lo puede fabricar bajando el precio antes. Las dos pantallas muestran el mismo resumen en soles antes de confirmar.
7. Una conclusión hecha por error la puede **deshacer administración** mientras el saldo acreditado siga disponible.
8. Dos tablas nuevas (ajustes de paquete y retiros), dos columnas en paquetes vendidos (precio de sesión suelta al vender y su origen), una columna y un índice único en comisiones. `completed_sessions` (siempre 0) deja de mostrarse; borrarla queda para después.
9. Antes hay que arreglar el recálculo de la orden de pago (hoy cuatro versiones que se contradicen) y cerrar los caminos de "Editar cita", "Registrar pago" y cambio de estado de cita que permitirían saltarse las reglas nuevas.
10. Se entrega en un diagnóstico más 8 PRs pequeños; los PR 1, 3 y 4 ya corrigen errores visibles sin funcionalidad nueva.

## Decisiones de la dueña y supuestos pendientes

S1, S3 y S4 ya fueron respondidas por la dueña. S2 fue respondida pero queda un punto por aclarar. S5 y S6 siguen sin respuesta y el plan mantiene su valor por defecto.

| # | Decisión o supuesto | Estado |
|---|---|---|
| S1 | **D1:** las sesiones ya hechas se cobran al precio de **sesión suelta** del mismo servicio (sin descuento de paquete); se devuelve lo pagado menos ese valor, nunca menos de cero | **Confirmado por la dueña.** Ver §1 R4 |
| S2 | Al cambiar de paquete antes de empezar, el nuevo entra a su **precio con descuento**. La dueña distingue dos precios: sin descuento y con descuento. Lectura adoptada: "con descuento" es el precio del paquete en el catálogo (x3 a S/ 400 frente a 3 sueltas a S/ 540), y es el que se aplica al paquete nuevo | **Respondido; falta aclarar** si además se arrastra un descuento pactado a mano en el paquete anterior (hoy `customPrice`). Por defecto: no se arrastra. Si se arrastra, hay que definir cómo (mismo porcentaje o monto) |
| S3 | La comisión única es de **quien vendió el paquete** (quien lo creó en el sistema), no de quien agendó la cita atendida | **Confirmado por la dueña** |
| S4 | Registran retiros de saldo el **personal médico y recepción**, además de administración. En el sistema: roles `medical_staff`, `assistant` y `admin`; ventas (`sales`) no | **Decidido por la dueña.** Falta confirmar que "recepción" corresponde al rol `assistant` |
| S5 | Se puede retirar **todo** el saldo a favor, venga de devolución, reserva o abono. Es decir: una reserva pasa a ser reembolsable en dinero | Sin respuesta; valor por defecto. Si es otra, habría que llevar el saldo separado por origen: es otro proyecto |
| S6 | Las comisiones duplicadas **ya pagadas** se dejan como están; solo se listan | Sin respuesta; valor por defecto. Descontarlas sería una decisión manual fuera del sistema (no hay comisiones negativas) |

---

## 1. Reglas de negocio finales

- **R1 (D4). Una comisión por paquete vendido.** Nace al atender la primera sesión del paquete. Las sesiones 2, 3… no generan nada.
  Por qué: es la decisión de la dueña y lo que ya dice `MODULO_COMISIONES.md`; el código la contradecía.
- **R2 (D3). La comisión es una foto.** Una vez creada (base, tasa, monto, vendedor), concluir, reducir o devolver no la toca. No existen comisiones negativas.
  Por qué: decisión de la dueña; además la tabla exige montos ≥ 0.
- **R3. Antes de la primera sesión atendida, el paquete se puede cambiar** por otro del mismo servicio (x3 → x1, o al revés). Como la comisión aún no existe, nacerá sobre el paquete nuevo.
  Por qué: D3 solo protege la comisión "después de la primera sesión"; antes, el vendedor todavía no ganó nada sobre el x3.
- **R4 (D1) — SUPUESTO A CONFIRMAR (S1). Las sesiones hechas se cobran a precio de sesión suelta.**
  - `valorConsumido = sesionesAtendidas × precioSesiónSuelta`
  - `nuevoPrecio = min(precioFinalActual, valorConsumido)`
  - `devolución = max(0, pagadoNetoDeLaOrden − nuevoTotalDeLaOrden)`
  - Ejemplo (precios del catálogo de prueba): Hollywood Peel Rostro, sesión suelta S/ 180, x3 S/ 400. Pagó 400, hizo 2. Consumido 2 × 180 = 360. **Vuelven S/ 40 a saldo.**
  - El `min` y el `max` son el piso en cero: pedir la devolución nunca aumenta la deuda ni deja al paciente debiendo.
  - Consecuencia que la dueña debe ver: si el paquete se vendió con descuento, o es grande y va por la mitad, las sesiones sueltas suelen igualar o superar lo pagado y la devolución sale **S/ 0** (ejemplo 3 y tabla de §11).
  - Lectura descartada por la dueña: prorrateo sobre el precio de lista del paquete, 400 / 3 por sesión; consumido 266,67; volverían S/ 133,33. Solo cambia de dónde sale el precio unitario.
- **R5 (D2). Toda devolución entra como saldo a favor.** Entregar dinero es otro acto, con su propio registro.
- **R6. No se acredita saldo mientras la misma orden de pago tenga deuda.** El excedente se mide sobre la orden completa.
  Por qué: los pagos apuntan a la orden, no al paquete (`Payment` no tiene `serviceInstanceId`); repartirlos por paquete sería inventar un dato.
- **R7. El monto lo calcula el servidor; nadie lo edita.** En el retiro sí se elige el monto, hasta el saldo disponible. Para que R7 sea verdad, el precio del paquete deja de poder editarse una vez que hay sesiones atendidas, comisión, ajuste o pagos (§9.4).
- **R8. Después de la primera sesión no existe "pasar a un paquete más chico".** El paciente sigue viniendo y, cuando decide parar, se concluye con R4. "Editar cita" deja de permitirlo por su cuenta (§9.8).
  Por qué: da el mismo resultado en dinero, evita un segundo camino con otra fórmula y evita vender un paquete nuevo que generaría otra comisión (rompería D3 y D4).
- **R9. Sesión "ocupada"** = sesión no dada de baja en una cita `reserved`, `in_progress` o `attended`. Las de citas `no_show` y `cancelled` liberan su número.
  Por qué: es lo que ya hace la pantalla al agendar (`frontend/src/pages/AppointmentFormPage.tsx:389-394`); tras una inasistencia el paciente tiene que poder reagendar esa misma sesión. Una sola definición para validaciones, Caso 1 y Caso 2.

**De dónde sale el precio de sesión suelta**

1. Columna nueva `service_instances.unit_session_price`: foto tomada **al vender**, igual al precio del paquete de 1 sesión del mismo servicio (activo, no borrado; si hay varios, el de menor precio). Se escribe en los dos únicos puntos que crean paquetes vendidos (AC:346 y AC:539) y en el cambio de paquete. Origen `sale`.
   Por qué foto: si el catálogo sube después, las sesiones ya hechas no deben encarecerse y encoger la devolución.
2. Ventas anteriores al cambio: la migración la rellena con el x1 vigente ese día y la marca con origen `backfill`. El resumen avisa: "Precio de sesión suelta tomado del catálogo actual".
3. Si al concluir la columna está vacía: se consulta el x1 vigente en ese momento (`catalog_now`).
4. Si el servicio no tiene paquete de 1 sesión: `valorConsumido = redondeo a céntimos de (atendidas × originalPrice / totalSessions)`, con un solo redondeo al final (`package_split`). El resumen lo dice: "Este servicio no tiene precio de sesión suelta; se usó el precio del paquete dividido entre sus sesiones".
   Por qué no bloquear: el paciente está delante. Pero este respaldo es justamente la lectura no adoptada de D1, así que solo debe ocurrir cuando de verdad no hay x1: el PR 0 lista esos servicios para que la dueña les cree su x1, y un test exige que un paquete vendido tras la migración nunca quede vacío si existe x1.
5. La fuente usada (`snapshot`, `backfill`, `catalog_now`, `package_split`) queda guardada en el ajuste.

---

## 2. Comisiones: una por paquete

**Dónde se crea.** El bloque de AC:776-816 se extrae a `backend/src/services/commission.service.ts`:
`ensurePackageCommission(tx, serviceInstance, appointment): Promise<Commission | null>`, llamado desde `markAsAttended`.

| Aspecto | Decisión | Por qué |
|---|---|---|
| Búsqueda | Solo por `serviceInstanceId`. Cualquier comisión existente impide crear otra, **salvo** las canceladas por el sistema con `system_cancel_reason = 'appointment_reverted'` | Hoy busca por cita + paquete (AC:792-794), por eso multiplica. Si administración rechazó o canceló la comisión, la sesión 2 no debe hacerla renacer |
| Base | `finalPrice` del paquete al atender la primera sesión; tasa o monto fijo resueltos como hoy (`resolveEffectiveCommission`) | No cambia la forma de calcular, solo cuántas veces |
| `appointmentId` | Sigue obligatorio; pasa a significar "cita de la primera sesión atendida" | La columna es NOT NULL con FK RESTRICT; no hace falta migrarla |
| Vendedor | `ServiceInstance.createdById` (S3) | Con una comisión por paquete el dueño natural es quien lo vendió, y el ranking de ventas ya atribuye la venta a ese campo (`SalesAnalyticsStrategy.ts:86-103`) |
| Carrera | `SELECT … FOR UPDATE` sobre los paquetes de la cita (ordenados por id) antes de buscar | `markAsAttended` corre en una transacción (AC:737): capturar el choque del índice no sirve, Postgres ya la abortó. El índice queda como red de seguridad |

Límites de S3 que hay que conocer: un paquete nacido en "Editar cita" (`newOrders`, AC:548) tiene como creador a quien editó, que puede ser admin o médico; y las comisiones históricas que sobreviven conservan el criterio viejo (creador de la cita, AC:803). El PR 0 lista los paquetes cuyo creador no tiene rol de ventas.

**Columna nueva** `commissions.system_cancel_reason TEXT NULL` (CHECK: `duplicate_per_session` | `appointment_reverted`; solo con estado `cancelled`).
Por qué: hay que distinguir "la canceló administración" (no renace) de "la canceló el sistema porque la atención se deshizo" (renace). Una marca dentro de `notes` no sirve: `cancelCommission` lo sobrescribe (`commissions.controller.ts:653`).

**Índice único** (solo en SQL: Prisma no expresa índices parciales; lo cubre el test de integración):

`CREATE UNIQUE INDEX commissions_one_live_per_instance ON commissions (service_instance_id) WHERE service_instance_id IS NOT NULL AND status IN ('pending','approved');`

Por qué esta forma: con `IN ('pending','approved')` las pagadas duplicadas históricas no chocan y no hace falta marcarlas.

**Si la atención se deshace.** Una cita atendida puede volver a `in_progress` (admin y médico, `backend/src/middlewares/appointmentPermissions.ts:19`) y de ahí cancelarse; el admin también la cancela directo (AC:674-690). Sin tratarlo, la comisión quedaría atada a una cita no atendida, imposible de aprobar (`commissions.controller.ts:347`), e impediría que naciera otra. Regla, aplicada en un solo punto (`releasePackageCommissions(tx, appointmentId)`, llamado cuando una cita deja de estar `attended`, desde `updateAppointment` y `deleteAppointment`):

- Comisión `pending` de esa cita → `cancelled` con `system_cancel_reason = 'appointment_reverted'`. Renacerá en la siguiente sesión atendida del paquete.
- Comisión `approved` o `paid` de esa cita → **se rechaza el cambio de estado**: "La comisión de esta cita ya fue aprobada o pagada. Administración debe revisarla antes de deshacer la atención".
  Por qué bloquear y no re-apuntar la comisión a otra cita: es más simple, no mueve datos de una comisión ya revisada y deja la decisión en manos de administración, que puede cancelar una aprobada.
- No se pueden quitar sesiones (`toDelete`) de una cita `attended`: primero se revierte la cita. Así el punto de control es uno solo.

**Comisiones duplicadas que ya existen** (misma migración, antes del índice):

1. Por paquete sobrevive una: prioridad pagada > aprobada > pendiente; a igualdad, la más antigua.
2. Sobrantes **pendientes y aprobadas** → `cancelled`, `system_cancel_reason = 'duplicate_per_session'`, y la frase "Duplicada: la comisión es por paquete, no por sesión" **añadida** a `notes` (sin borrar lo que hubiera).
   Por qué también las aprobadas: todavía no se entregó dinero y D4 es ley. La dueña ve la lista antes de migrar (PR 0).
3. Si el paquete tiene alguna comisión **rechazada**, las pendientes y aprobadas se cancelan todas: no sobrevive ninguna.
   Por qué: rechazar es una decisión de administración sobre ese paquete, y la regla nueva dice que una rechazada no renace. El PR 0 las lista aparte.
4. Una `cancelled` histórica no impide que sobreviva otra. Excepción documentada: con el fallo viejo, administración pudo cancelar a mano justamente las duplicadas.
5. Sobrantes **pagadas**: no se tocan. Es dinero entregado; qué hacer lo decide la dueña con el listado (S6).
6. Comisiones sin paquete (`service_instance_id` NULL): quedan fuera.

**Arreglos que van con esto**

- Excluir `cancelled` y `rejected` de las sumas en `sales.strategy.ts:123-126`, `admin.strategy.ts:233-236`, `SalesAnalyticsStrategy.ts:117-128,164-168` y `users.controller.ts:388-392`.
  Por qué: hoy suman todos los estados; sin esto la limpieza no baja ningún total.
- `updateAppointment` rechaza `status: 'attended'` con 400 "Use el botón Atender".
  Por qué: ese `PUT` marca atendida sin comisión ni validación de profesionales (AC:615-621). El Kanban ya usa `/attend` (`KanbanBoard.tsx:192`, `AppointmentsPage.tsx:197`), así que ninguna pantalla se rompe.
- Nunca borrar físicamente un paquete que tenga comisión o ajuste (AC:497-509 y cualquier borrado nuevo).
  Por qué: la FK de la comisión es `ON DELETE SET NULL`: quedaría sin paquete y fuera del índice; y el historial de ajustes se perdería o chocaría con su FK.
- La pantalla de comisiones muestra `baseAmount`, no el `finalPrice` vivo (`commissions.controller.ts:100-106`).
  Por qué: tras una devolución el precio vivo baja y parecería que la comisión está mal calculada.

---

## 3. Caso 1: cambiar paquete antes de la primera sesión

Servicio nuevo `backend/src/services/packageAdjustment.service.ts`; rutas nuevas en `backend/src/routes/serviceInstances.routes.ts`.

- `POST /api/service-instances/:id/change-package/preview` — cuerpo `{ appointmentId, newServicePackageId }`. No guarda nada. Devuelve precio antes/después, total y estado de la orden antes/después, pagado, `creditAmount`, deuda restante, sesiones y citas afectadas, comisión que nacerá, y `blockers[]`.
- `POST /api/service-instances/:id/change-package` — cuerpo `{ appointmentId, newServicePackageId, reason?, clientRequestId, expectedCreditAmount }`.

`appointmentId` es obligatorio: es la cita desde la que se pulsó el botón, y su sesión es la que se conserva pase lo que pase.

**Condiciones** (si falla alguna, mensaje que remite a "Concluir tratamiento" en la ficha):
0 sesiones en citas atendidas; sin comisión viva (cualquiera que no sea `appointment_reverted`); paquete no concluido; paquete nuevo activo y del mismo servicio; la cita de origen en `reserved` o `in_progress` y con una sesión de ese paquete; ninguna **otra** cita `in_progress` con sesiones del paquete. Roles: admin, ventas, médico y asistente.

**Se modifica el paquete vendido en sitio** (mismo registro, nuevo `servicePackageId`).
Por qué, pese a la regla general de no cambiarlo en sitio:
- Borrar y crear (lo que hace hoy "Editar cita") elimina físicamente el paquete si no tiene orden, o lo deja huérfano con deuda si la tiene (AC:497-509), y el nuevo entra sin vínculo con la orden.
- Un registro nuevo separaría los pagos de lo que cubren y abriría la puerta a una segunda comisión.
- Todavía no hay nada irreversible colgado (ni sesión atendida ni comisión), y el antes/después queda en el historial de ajustes.

**Pasos**

0. **Reintento.** Antes de validar o bloquear nada: buscar un ajuste con el mismo `(created_by_id, client_request_id)`. Si existe y coincide en paquete, tipo y paquete nuevo → 200 `replayed` con el resultado guardado; si no coincide → 409. Si dos envíos simultáneos chocan en el índice único, el choque se captura **fuera** de la transacción y se relee.
   Por qué primero: tras un envío exitoso cuya respuesta se perdió, el reintento encontraría el paquete ya cambiado y un monto esperado distinto, y recepción no sabría si el saldo se acreditó.
1. En una transacción, bloquear (`FOR UPDATE`) siempre en este orden: **orden de pago → paquete → paciente**. Recalcular todo dentro.
   Por qué un orden fijo: registrar un pago bloquea orden y paciente; si cada operación los tomara en distinto orden se bloquearían entre sí.
2. Paquete: `servicePackageId`, `totalSessions` (del catálogo, nunca del cliente), `originalPrice = finalPrice = precio del paquete nuevo en el catálogo` (su precio con descuento de paquete, S2), `discount = 0`, `unit_session_price`.
3. Sesiones:
   - Las de citas `no_show` se dan de baja primero (no están ocupadas, R9); **la cita sigue en `no_show`**.
   - Se conserva la sesión de la cita de origen; se completa hasta N (sesiones del paquete nuevo) con las demás ocupadas ordenadas por fecha de cita; se renumeran 1..N por fecha.
   - Las restantes se dan de baja (soft delete) con motivo "Cambio de paquete".
   Por qué renumerar: no hay sesiones atendidas, así que no se altera historia clínica y se evita dejar números por encima del total.
4. Una cita `reserved` que quede sin sesiones pasa a `cancelled`; su reserva ya es saldo y se conserva. El resumen las lista con fecha antes de confirmar. Las citas `no_show` no cambian de estado (son historia de inasistencias, `patients.controller.ts:463`).
5. `recalculatePaymentOrder(tx, orderId)` (§9.1).
6. Si lo pagado supera el nuevo total, el excedente va a saldo a favor.
7. Fila en `service_instance_adjustments` (tipo `package_change`).

Si `expectedCreditAmount` no coincide con el recálculo: 409 "Los montos cambiaron, revise el resumen". Subir de paquete (x1 → x3) usa el mismo camino: solo sube la deuda.

---

## 4. Caso 2: concluir con devolución

- `POST /api/service-instances/:id/conclude/preview`
- `POST /api/service-instances/:id/conclude` — `{ reason (obligatorio), note?, clientRequestId, expectedCreditAmount }`
- `POST /api/service-instances/:id/conclude/revert` — `{ reason, clientRequestId }`, solo admin.

Reemplazan a `closeServiceInstance` y `reopenServiceInstance` (`backend/src/controllers/patients.controller.ts:539`, rutas en `patients.routes.ts:31-32`, hoy sin control de rol) y a las dos llamadas no atómicas de `frontend/src/pages/PatientDetailPage.tsx:67-88`.
Por qué: hoy concluir no toca dinero ni sesiones, y la anulación de la orden es una segunda llamada que puede fallar sola.

**Roles:** concluir, admin, ventas, médico y asistente (los mismos del Caso 1).
Por qué no restringirlo más: el monto no lo fija la persona y el resultado es saldo, no dinero; entregar el dinero es un retiro aparte con su propio permiso (S4).

**Fórmula exacta**

```
atendidas       = sesiones no dadas de baja del paquete en citas "attended"
valorConsumido  = atendidas × precioSesiónSuelta          (§1; con package_split, un solo redondeo)
nuevoPrecio     = min(finalPrice, valorConsumido)          (0 si atendidas = 0)
nuevoTotalOrden = Σ finalPrice de los paquetes de la orden, con el nuevoPrecio
pagadoNeto      = Σ pagos de tipo "pago de orden" no anulados (incluidos los hechos con saldo)
                  − devuelto neto a saldo de esa orden (devoluciones − conclusiones deshechas)
devolución      = max(0, pagadoNeto − nuevoTotalOrden)
deudaRestante   = max(0, nuevoTotalOrden − pagadoNeto)
```

- **Orden con varios paquetes:** no se reparte lo pagado; se mira la orden entera (R6). Con un solo paquete es exactamente R4. Con varios, lo pagado cubre primero la deuda de los otros.
- **Solo cuentan los pagos de tipo `payment_order_payment`.** Por qué: hoy `POST /payments` deja colgar de una orden un abono de saldo, que suma saldo y además contaría como pagado: S/ 400 así registrados darían S/ 800 al concluir. Además se cierra ese camino (§9.5).
- **Pagos hechos con saldo cuentan como pagados.** Por qué: fue dinero del paciente; las analíticas los excluyen de "Cobrado", pero aquí sí valen.
- **Restar lo ya devuelto** evita devolver dos veces cuando una misma orden tiene dos ajustes.
- **Sin orden de pago:** solo cambian paquete y sesiones; devolución 0 (la reserva ya es saldo).
- `pagadoNeto` sale de una única función `getOrderPaidNet()` que usan también todas las lecturas de la orden (§9.2).

**Pasos**

0. Reintento, como en §3 paso 0.
1. Bloqueos como en §3 paso 1.
2. `finalPrice = nuevoPrecio`, `discount = originalPrice − nuevoPrecio`. `originalPrice` no cambia (es la foto de la venta).
3. `concludedAt`, `concludedById`, `concludeReason`.
4. **`totalSessions` no se toca.**
   Por qué: la ficha debe seguir diciendo "2 de 3", el CHECK `total_sessions > 0` impide el caso de cero atendidas, y `concludedAt` ya marca el cierre.
5. Sesiones del paquete en citas `reserved` y `no_show`: baja con motivo "Tratamiento concluido". Cita `reserved` que queda vacía → `cancelled`; la cita `no_show` conserva su estado. Las de citas `attended` no se tocan.
   Por qué también las de `no_show`: una cita `no_show` puede volver a `reserved` o `in_progress` (`appointmentPermissions.ts:21-22`) y atenderse; sin esto el paciente recibiría la sesión ya devuelta.
6. Si el paquete tiene una sesión en una cita `in_progress`: **bloqueo** ("Hay una cita en atención con este tratamiento. Termínela o quite la sesión antes de concluir").
   Por qué: borrar una sesión que se está atendiendo cambiaría el cálculo a mitad de la atención.
7. `recalculatePaymentOrder`. Si el total queda en 0 (cero atendidas, orden de un solo paquete): la orden pasa a `cancelled` con `cancelledAt/By/Reason`, **sin anular los pagos** y sin desvincular el paquete.
   Por qué: ese dinero se cobró de verdad y ahora está en saldo; anular los pagos lo borraría de la caja histórica.
8. Acreditar la devolución; fila en `service_instance_adjustments` (tipo `early_conclusion`).

**Después de concluir**

- No se concluye dos veces: el paquete se bloquea y se comprueba `concludedAt` dentro de la transacción.
- El backend rechaza crear sesiones sobre un paquete concluido (hoy solo lo evita la pantalla), y rechaza **atender** o pasar a `reserved`/`in_progress` una cita que tenga sesiones de un paquete concluido (`markAsAttended` hoy solo mira que no esté ya atendida, AC:753). Una cita `no_show` que quedó sin sesiones no puede reactivarse: "Esta cita ya no tiene tratamientos; cree una nueva".
- Una cita `attended` con sesiones de un paquete concluido no puede volver a `in_progress` ("Deshaga primero la conclusión del tratamiento").
  Por qué: admin y médico pueden deshacer una atención; el paquete quedaría cobrado como 2 sesiones con 1 hecha, sin recálculo.
- `voidPayment` (`backend/src/controllers/payments.controller.ts:338`) y `voidPaymentOrderWithPayments` (`backend/src/services/paymentOrder.service.ts:327`) responden 409 si la orden tiene devuelto neto > 0. La comprobación va **dentro** de la transacción, tras bloquear la orden y releer el pago (hoy leen fuera).
  Por qué: anular el pago original después de acreditar el saldo crea dinero; y con la lectura fuera, una conclusión y una anulación simultáneas devolverían dos veces.

**Deshacer una conclusión (solo admin)**

Por qué existe: concluir pasa de marcar una fecha a dar de baja sesiones, cancelar citas y mover dinero, y el botón está junto a otros en la ficha; un clic equivocado con el paciente delante no puede dejar el tratamiento sin salida (la única sería vender otro paquete, con otra comisión).

- Condición: el paciente conserva saldo ≥ lo acreditado por esa conclusión (si fue 0, siempre se puede). Si ya se gastó o retiró: 409 "El saldo devuelto ya se usó; no se puede deshacer".
- Efecto, en una transacción con los mismos bloqueos: descuenta ese monto del saldo, restaura `finalPrice` y `discount` desde el "antes" del ajuste, limpia `concludedAt`, recalcula la orden (si la conclusión la había cancelado por total 0, vuelve a su estado calculado: única excepción a "una orden cancelada no revive") y escribe un ajuste `conclusion_reversal` que apunta al original.
- No restaura sesiones ni citas: se vuelven a agendar. La comisión no se toca.
- Un ajuste solo se deshace una vez (índice único sobre `reverts_adjustment_id`).

---

## 5. Retiro de saldo a favor (salida de caja)

- `POST /api/patients/:id/balance-withdrawals` — `{ amount, method, note, clientRequestId }`
- `POST /api/balance-withdrawals/:id/void` — `{ reason }`: reintegra el saldo.

| Aspecto | Decisión | Por qué |
|---|---|---|
| Registro | Tabla propia `balance_withdrawals`, con `balance_after` | Un `Payment` no puede ser negativo (`amount_paid > 0`) y uno positivo contaría como ingreso en `COLLECTED_PAYMENTS` |
| Quién | Admin, médico (`medical_staff`) y recepción (`assistant`), con guard en la ruta; ventas solo puede tener `SELECT` sobre la tabla (S4) | Decisión de la dueña: quien atiende al paciente le entrega el dinero en el momento, sin esperar a administración. Ventas queda fuera porque su comisión depende de las ventas que se devuelven |
| Método | `cash`, `transfer`, `yape`, `plin` | Nunca `account_credit`; no se devuelve a tarjeta desde la intranet |
| Límites | `0 < amount ≤ saldo`, validado dentro de la transacción con `FOR UPDATE` sobre el paciente | Hoy el saldo se valida fuera de la transacción y solo lo frena el CHECK, con un error 500 |
| Nota | Obligatoria: a quién se entregó y referencia de la operación | Es la única constancia de la salida |
| Idempotencia | `(created_by_id, client_request_id)` único; búsqueda previa como en §3 paso 0; se compara paciente, monto y método | Un doble clic no puede sacar dinero dos veces |
| Anulación | Solo admin, con motivo; campos `voided_at/by/reason` y `void_balance_after` | El error de tipeo con el paciente delante es esperable y corregirlo con un "abono" inventaría un ingreso en caja |
| Qué saldo | Todo el saldo (S5) | El sistema guarda un único número por paciente |

**Para que el retiro no convierta en efectivo un saldo que no existe**, se corrigen dos fugas de hoy:
- Anular un abono de saldo (`addCredit`, tipo `account_credit`) no descuenta el saldo: `voidPayment` solo lo hace para reservas (`payments.controller.ts:371-380`). Abono de S/ 500, se anula, el saldo sigue en 500 y se retiraría. Corrección: `voidPayment` descuenta también en ese caso; si el saldo ya no alcanza, 409 "El saldo de este abono ya se usó".
- `POST /payments` deja de aceptar los tipos `reservation` y `account_credit` (§9.5): hoy una reserva creada por ahí no acredita saldo pero su anulación sí lo descuenta.

**Control sin bloquear.** Como el retiro ya no pasa por administración, el control es posterior: la nota es obligatoria, cada retiro guarda quién lo registró, la caja del día lista todos los retiros con su autor, y solo administración puede anularlos. Ventas ve el botón deshabilitado con "Lo registra recepción, el médico o administración". No hace falta un aviso a administración: ya no hay entregas esperando a nadie.

**Historial de saldo.** `getCreditHistory` (`patients.controller.ts:515-524`) pasa a unir tres fuentes: pagos, ajustes con movimiento de saldo y retiros (y sus anulaciones). El backend entrega `direction` (+/−), `label`, `amount` y, en los movimientos nuevos, `balanceAfter`. Etiquetas: "Devolución por tratamiento concluido", "Devolución por cambio de paquete", "Conclusión deshecha", "Dinero devuelto al paciente (Yape)", "Retiro anulado".
Por qué no un libro contable completo del saldo: es lo correcto a largo plazo, pero obliga a reescribir las 9 escrituras actuales y su relleno histórico no puede reconstruir los pagos anulados antiguos. Se deja como siguiente paso. Lo que sí entra ahora: un único helper `adjustPatientBalance(tx, patientId, delta)` con bloqueo de fila, usado por las escrituras nuevas, por `createPayment` y por `voidPayment`.

**Caja.** `backend/src/services/collectedPayments.ts` gana `ACTIVE_WITHDRAWALS` (retiros no anulados). En la primera entrega solo el panel del día (`dashboard/activity.metrics.ts:85-116`) y el del admin (`dashboard/strategies/admin.strategy.ts:90-99`) muestran **Cobrado, Retiros de saldo y Neto**, más un listado de retiros.
- Por qué tres cifras: restar en silencio esconde el movimiento y nadie podría cuadrar la caja del día.
- Por método se muestran Cobrado y Retiros en columnas separadas, **sin restar**: un cobro con tarjeta devuelto en efectivo dejaría el efectivo en negativo.
- El retiro se fecha en el momento del registro (sin fecha retroactiva).
- Las analíticas históricas (`ExecutiveSummaryStrategy`, `FinancialAnalyticsStrategy`, `CustomerAnalyticsStrategy`) siguen mostrando "Cobrado", que no cambia con devoluciones ni retiros; añadirles el neto queda para una segunda entrega.

---

## 6. Modelo de datos y migraciones

Carpetas posteriores a `20261130010000`, con cabecera en español explicando el porqué, bloque `-- Integridad` y GRANTs al final. Tabla de órdenes: `ordenes_de_pago`.

**M1 `20261201000000_commissions_one_per_package`**: columna `system_cancel_reason`, limpieza de duplicadas e índice parcial (§2).

**M2 `20261201010000_add_package_adjustments_and_withdrawals`**

- `service_instances.unit_session_price DECIMAL(10,2) NULL` (CHECK `>= 0`) y `unit_session_price_source TEXT NULL` (CHECK: `sale` | `backfill`). Relleno: `MIN(price)` de `service_packages` con `sessions = 1 AND is_active AND deleted_at IS NULL` por `service_id`, origen `backfill`; NULL si no hay.
- **`service_instance_adjustments`** (solo inserción):
  - Identidad: `id`, `service_instance_id`, `patient_id`, `payment_order_id?`, `appointment_id?`, `kind` (TEXT con CHECK: `package_change` | `early_conclusion` | `conclusion_reversal`), `reverts_adjustment_id?` (único; obligatorio solo en `conclusion_reversal`).
  - Antes/después: `service_package_id`, `total_sessions`, `final_price`, `discount`, total y estado de la orden.
  - Cálculo: `attended_sessions`, `unit_price_used`, `unit_price_source` (`snapshot` | `backfill` | `catalog_now` | `package_split`), `paid_net_before`, `balance_delta` (con signo), `balance_after`.
  - Auditoría: `reason`, `note`, `created_by_id` (RESTRICT), `created_at`, `client_request_id`.
  - CHECKs: `balance_delta >= 0` salvo en `conclusion_reversal`, donde es `<= 0`; importes `>= 0`; `early_conclusion` y `conclusion_reversal` exigen motivo no vacío; largo del id de cliente entre 8 y 64.
  - Índices: único `(created_by_id, client_request_id)`; único `(reverts_adjustment_id)`; normales por paquete, paciente y orden.
  - "Devuelto neto de una orden" = Σ `balance_delta` de sus ajustes.
- **`balance_withdrawals`**: `id`, `patient_id`, `amount` (CHECK `> 0`), `method` (CHECK en los cuatro), `balance_after` (CHECK `>= 0`), `note`, `created_by_id`, `created_at`, `client_request_id` (mismo único), `voided_at/voided_by_id/void_reason/void_balance_after` (CHECK: van juntos).
- **GRANTs en la misma migración, derivados de lo que cada rol `app_*` ya tiene** (bucle con `has_table_privilege`, como `20261130000000_inventory_improvements/migration.sql:156-185`): `SELECT, INSERT` sobre `service_instance_adjustments` a quien tenga `UPDATE` en `service_instances`; `SELECT` sobre `balance_withdrawals` a quien tenga `SELECT` en `payments`. `INSERT` sobre `balance_withdrawals` solo a `app_medical_staff` y `app_assistant` (S4, fijo por decisión de la dueña); el retiro también actualiza el saldo del paciente, así que la migración comprueba que esos dos roles tengan `UPDATE` en `patients` y falla con un mensaje claro si no. Admin corre como dueño.
  Por qué derivados y no fijos por rol: administración cambia privilegios en caliente; una lista fija devolvería permisos que ya quitó o dejaría la operación a medias con un 403.
- Alta de ambas tablas en `backend/src/constants/dbPrivileges.ts`, módulo "Pagos", con un campo nuevo `allowed` por tabla (ajustes: solo `SELECT`/`INSERT`; retiros: solo `SELECT`) que `dbPrivileges.service.ts` valida.
  Por qué: toda tabla dada de alta ahí es administrable desde Empleados → Privilegios; sin ese tope un clic daría `UPDATE`/`DELETE` sobre el historial o `INSERT` de retiros a ventas. Con el tope, las tablas son de solo inserción también para la pantalla de privilegios. No se toca `constants/modules.ts`: pagos y comisiones se deciden por rol en la ruta.

Decisiones de modelo:
- **Tablas propias y no `payments`.** Por qué: `amount_paid > 0`, el CHECK de tipos y `COLLECTED_PAYMENTS` contarían la devolución como ingreso nuevo (doble conteo). No se añade ningún valor a los enums.
- **`kind` como TEXT con CHECK.** Por qué: un valor nuevo de enum de Postgres no puede usarse en la misma migración que lo crea.
- **Deshacer = fila nueva, no `UPDATE`.** Por qué: mantiene el historial insert-only sin triggers; "una sola conclusión vigente" la garantiza el bloqueo del paquete más `concludedAt`, no un índice.
- **Idempotencia con el patrón de inventario** (búsqueda previa por `createdById_clientRequestId`, `supplierReturns.service.ts:134-137`; choque capturado fuera de la transacción, `purchases.service.ts:294-298`), sin reutilizar `backend/src/utils/requestReplay.ts`. Por qué: compara por `productId` y sus textos hablan de stock; aquí se comparan paquete, tipo y monto.
- **Sin triggers.**

**`completed_sessions` no se borra en este plan.** Nunca se escribe y muestra siempre 0: `paymentOrders.controller.ts:267,283` pasa a devolver `attendedSessions` calculado y se actualizan `PaymentOrderDetailPage.tsx:239`, `CreatePaymentOrderPage.tsx:225`, `frontend/src/services/paymentOrders.service.ts:31,51` y `frontend/src/types/index.ts:142`.
Por qué no borrarla ahora: nadie lo pidió y arrastra `prisma/seed-demo.ts:259,299,322` (que no pasa por `build:check`), el comentario de `business-metrics.service.ts:32-33`, el DBML y `CLAUDE.md`. Queda anotada como limpieza aparte.

---

## 7. CÓMO AFECTA A

### (a) Comisiones

| Momento | Efecto |
|---|---|
| Cambio de paquete antes de la 1.ª sesión | Aún no existe. Nacerá **una**, sobre el precio y la regla del paquete nuevo |
| Concluir tras 1 o más sesiones | **Sin cambios**: misma base, tasa, monto, estado y vendedor, haya o no devolución (D3) |
| Deshacer una conclusión | Sin cambios |
| Cancelar tratamiento con 0 sesiones | Nunca hubo comisión y no nacerá (no se puede atender un paquete concluido) |
| Sesiones 2, 3… | Ya no crean comisión (D4) |
| Se deshace la atención de la cita que generó la comisión | Pendiente → cancelada por el sistema; renace en la siguiente sesión atendida. Aprobada o pagada → no se puede deshacer la atención sin que administración la revise |
| Editar el precio del paquete | Solo antes de la primera sesión y sin pagos; después está bloqueado, así que la base de la comisión no se puede mover |
| Retiro de saldo | Nada |
| Duplicadas históricas | No pagadas → canceladas. Pagadas → intactas y listadas |

La comisión congelada puede quedar por encima de lo que daría el precio reducido. Es D3, intencional.

### (b) Resto de sesiones y citas

| Sesión en cita… | Caso 1 (cambio de paquete) | Caso 2 (concluir) |
|---|---|---|
| Atendida | No puede haber | Intacta; la cita ya no puede volver a "en atención" |
| Cita desde la que se cambia | Se conserva siempre | No aplica |
| Reservada | Se conservan las más próximas hasta completar N; las demás se dan de baja | Se dan de baja |
| En atención (otra cita) | Bloquea la operación | Bloquea la operación |
| No asistió | Se da de baja; la cita sigue como "no asistió" | Se da de baja; la cita sigue como "no asistió" y no puede reactivarse vacía |
| Cita reservada que queda vacía | Se cancela; su reserva sigue siendo saldo | Igual |
| Agendar más | Permitido hasta el nuevo total | Rechazado por el backend |
| Reagendar tras una inasistencia (sin ajuste) | El número de sesión queda libre y se reutiliza (R9) | — |

### (c), (d), (e) Saldo, orden y reportes, por estado de la orden

Ejemplo base: Hollywood Peel Rostro, sesión suelta S/ 180, x3 a S/ 400.

| Orden de pago | Caso 1: x3 → x1 (S/ 180) | Caso 2: concluir con 2 hechas (nuevo precio S/ 360) |
|---|---|---|
| **Sin orden** | Precio 180. Saldo sin cambio. La futura orden nace en 180 | Precio 360. Saldo sin cambio. La deuda sin orden baja de 400 a 360 |
| **Pendiente** (pagó 0) | Total 180, sigue pendiente. Saldo sin cambio | Total 360, sigue pendiente. Saldo sin cambio |
| **Parcial** (pagó 250) | Total 180 → pagada. **+70 a saldo** | Total 360, debe 110 (antes 150). Saldo sin cambio |
| **Pagada** (400) | Total 180, pagada. **+220 a saldo** | Total 360, pagada. **+40 a saldo** |
| **Total queda en 0** (0 hechas, pagó 400) | No aplica | Orden cancelada con auditoría, pagos intactos. **+400 a saldo** |

Reportes y caja:
- **"Cobrado" no cambia con la devolución a saldo**: el dinero sigue en caja. Por eso la devolución no es un `Payment`.
- **Caja neta baja solo con el retiro**, en su fecha; por método se ve en su propia columna.
- **"Vendido" del mes de la venta baja** al reducir el precio, aunque el mes ya haya pasado (ranking, meta, ticket promedio). Es un efecto aceptado: los reportes se calculan en vivo y no hay cierre mensual. El ajuste guarda el precio anterior por si se quiere reconstruir.
- **Cuentas por cobrar** bajan con el nuevo total; nunca suben. Se añade piso en cero en `FinancialAnalyticsStrategy.ts:147,165`.
- **Totales de comisiones** bajan desde el despliegue (ya no se multiplican) y hacia atrás por la limpieza.
- Toda pantalla que muestre una orden usa "pagado neto": "Pagado S/ 400 · Devuelto a saldo S/ 40", sin saldos negativos ni deudas ocultas.

### Ejemplos completos

**Ejemplo 1 — Caso 1 sin pago.** Reservó x3 (S/ 400) con reserva de S/ 50; tiene citas para las sesiones 1, 2 y 3. Al llegar decide una sola.

| | Antes | Después |
|---|---|---|
| Paquete vendido | x3 · 3 sesiones · lista 400 · descuento 0 · final 400 | x1 · 1 sesión · lista 180 · descuento 0 · final 180 |
| Sesiones y citas | Sesión 1 hoy; 2 y 3 en dos citas futuras | Sesión 1 hoy; 2 y 3 dadas de baja; las dos citas futuras canceladas |
| Orden de pago | No hay | No hay; cuando se cree será de S/ 180 |
| Saldo a favor | S/ 50 (la reserva) | S/ 50 |
| Comisión | No existe | Al atender hoy nace una: S/ 8 (regla del x1), no S/ 18 |

Variante: faltó a la primera cita (quedó "no asistió") y hoy viene a la segunda. Se conserva la sesión de hoy, renumerada como 1; la de la inasistencia y la tercera se dan de baja; la cita de la inasistencia sigue contando como inasistencia y solo se cancela la tercera.

**Ejemplo 2 — Caso 1 con pago de más.** Mismo x3, ya pagado: S/ 300 por Yape + S/ 100 con saldo. Cambia a x1.

| | Antes | Después |
|---|---|---|
| Paquete vendido | x3 · final 400 | x1 · final 180 |
| Orden de pago | Total 400 · pagado 400 · pagada | Total 180 · pagado 400 · devuelto a saldo 220 · pagada |
| Saldo a favor | S/ 0 | **S/ 220** (movimiento "Devolución por cambio de paquete") |
| Comisión | No existe | Nace al atender: S/ 8 |
| Caja | Cobrado S/ 300 (lo pagado con saldo no cuenta) | Igual. Si luego administración entrega los 220 por Yape: saldo 0, "Retiros de saldo" 220 ese día (columna Yape), Cobrado sigue en 300 |

Si después vuelve a x3: total 400, pagado neto 400 − 220 = 180, **debe S/ 220**. Todas las pantallas lo muestran igual porque usan el mismo "pagado neto".

**Ejemplo 3 — Caso 2 con descuento: la devolución sale en cero.** x3 de lista S/ 400 vendido a S/ 360 (descuento 40), pagado completo. Hizo 2 sesiones; la tercera estaba reservada. Comisión S/ 18 ya aprobada.

| | Antes | Después |
|---|---|---|
| Cálculo | — | Consumido 2 × 180 = 360 · nuevo precio = min(360, 360) = 360 · devolución = max(0, 360 − 360) = **0** |
| Paquete vendido | final 360 · descuento 40 · activo "2 de 3" | final 360 · descuento 40 · concluido "2 de 3" |
| Sesiones y citas | 1 y 2 atendidas; 3 reservada | 1 y 2 intactas; 3 dada de baja y su cita cancelada |
| Orden de pago | Total 360 · pagada | Igual |
| Saldo a favor | S/ 0 | S/ 0. La pantalla dice "No hay monto por devolver: las 2 sesiones realizadas, a precio de sesión suelta, igualan lo pagado" |
| Comisión | S/ 18 aprobada | S/ 18 aprobada (D3) |

Con la lectura alternativa de D1 volverían S/ 93,33 (360 − 266,67). Si fue un clic equivocado, administración lo deshace sin condiciones (devolución 0) y se vuelve a agendar la sesión 3.

**Ejemplo 4 — Caso 2 sin descuento, pagado.** x3 a S/ 400 pagado, 2 hechas: nuevo precio 360, descuento 40, orden total 360 pagada, **saldo +40**, comisión S/ 18 intacta. Si solo hubiera pagado S/ 300: devolución 0 y la deuda baja de 100 a 60. Para deshacerlo, el paciente debe conservar los S/ 40 de saldo: vuelven a salir del saldo y el paquete regresa a 400, pagado.

**Ejemplo 5 — Orden con dos paquetes.** Orden de S/ 700 (Hollywood Peel x3 400 + otro tratamiento 300), pagó 500. Concluye el Hollywood Peel con 2 hechas: total 660, pagado 500, **devolución 0**, deuda 160 (antes 200). La pantalla dice "Lo pagado cubre primero el otro tratamiento de la misma orden" (R6).

**Ejemplo 6 — Lo que ya no se puede hacer.** x3 pagado en 400 con 2 hechas: antes de concluir alguien intenta bajar el precio a S/ 1 desde "Editar cita" para que la devolución salga 399. Rechazado: el paquete tiene sesiones atendidas y pagos (§9.4). La devolución sigue siendo S/ 40.

---

## 8. Pantallas y textos

**Cita — `frontend/src/pages/AppointmentDetailPage.tsx`, tarjeta "Servicios de esta Cita" (:858)**
- Botón **"Cambiar paquete"** por tratamiento. Obliga a tocar el componente compartido `PackageGroupView`, que hoy se usa ahí con `readOnly` y `onRemoveSession={() => {}}` (:866-871): se le añade una acción opcional por grupo, sin cambiar su uso en el formulario de cita.
- Permiso nuevo `canChangePackage` en `frontend/src/config/appointmentStates.config.ts`: admin, ventas, médico y asistente en `reserved` e `in_progress`.
  Por qué incluir al asistente (hoy no edita citas): es quien suele tener al paciente delante al llegar, y aquí no fija ningún precio: elige un paquete del catálogo y el sistema calcula.
- Si el paquete ya tiene sesiones hechas, en lugar del botón: "Ya tiene sesiones realizadas: concluya el tratamiento desde la ficha del paciente", con enlace.
- No se resuelve desde "Editar cita". No se renombra "tratamiento" a "paquete" en el resto de la app.

**Ficha — `frontend/src/pages/PatientDetailPage.tsx` (:571-591, modal :786-893)**
- Mismos botones "Concluir tratamiento" / "Cancelar tratamiento"; abren el resumen nuevo en una sola llamada.
- Motivo obligatorio, de lista: el paciente no desea continuar, reacción al tratamiento, mudanza, otro (con nota).
- Desaparece la casilla "También anular la orden de pago asociada".
- En tratamientos concluidos, solo para admin: "Deshacer conclusión", con su propio resumen (saldo que se descuenta, precio que vuelve) y motivo.

**Resumen compartido — componente nuevo `PackageAdjustmentSummary`**, alimentado solo por la vista previa, sin campos editables:
- "Sesiones realizadas: 2 × S/ 180.00 = S/ 360.00" (y, si aplica, el aviso de origen del precio, §1)
- "Pagado: S/ 400.00"
- "**Pasa a saldo a favor: S/ 40.00**" o "No hay monto por devolver", siempre con el porqué: deuda restante, sesiones que igualan lo pagado, u otro tratamiento de la misma orden.
- Si hay devolución: "El dinero queda como saldo a favor. Para entregarlo en efectivo, Yape, Plin o transferencia use «Devolver dinero al paciente»."
- "Se cancelará la cita del 12/12 (sesión 3)"
- Solo para admin y ventas: "La comisión del vendedor no cambia" / "La comisión se calculará sobre el paquete nuevo".
  Por qué no a todos: es información interna y la pantalla se lee con el paciente delante.
- Botón: "Confirmar y pasar S/ 40.00 a saldo". Segunda confirmación (como en `AddCreditModal`) solo cuando hay devolución o se cancelan citas; con devolución 0 y sin citas afectadas basta un clic.

**Saldo — `frontend/src/components/PatientDebtSummary.tsx` (:119-139)**
- La tarjeta deja de ser un clic único: dos botones, "Agregar saldo" y "Devolver dinero al paciente". Lo ven activo admin, médico y recepción; para ventas aparece deshabilitado con "Lo registra recepción, el médico o administración".
- `WithdrawBalanceModal`, calcado de `AddCreditModal`: título "Devolver dinero al paciente (retira saldo a favor)", monto (con "Todo el saldo"), método, nota, "Saldo después del retiro: S/ …", confirmación "Sí, entregué S/ 40.00 por Yape".
- Deuda y saldo de la tarjeta salen del mismo "pagado neto" del backend.

**Historiales** — `PatientDetailPage.tsx:465-512` y `PatientPaymentOrdersPage.tsx:366-434` pintan `direction` y `label` de la API y dejan de deducir el signo. De paso se corrige que hoy las reservas salgan como "Usado en orden de pago" con signo negativo.

**Agendar** — `frontend/src/utils/packageSimulation.ts:107-112` deja de contar las citas "no asistió" como ocupadas, igual que `AppointmentFormPage.tsx:389-394` (R9).

**Otros** — `PatientHistoryPage.tsx:251-292` añade "Devuelto a saldo: S/ …". `PaymentOrderDetailPage.tsx` y los listados de órdenes muestran "Devuelto a saldo".

**Mensajes de bloqueo**
- "Este tratamiento ya fue concluido. Si fue un error, administración puede deshacerlo."
- "El saldo devuelto ya se usó; no se puede deshacer."
- "Esta orden ya devolvió S/ X a saldo; no se puede anular el pago."
- "Hay una cita en atención con este tratamiento. Termínela antes de concluir."
- "Este tratamiento ya tiene pagos o sesiones realizadas: use Cambiar paquete o Concluir tratamiento."
- "El saldo disponible es S/ X."
- "Los montos cambiaron, revise el resumen."

---

## 9. Arreglos previos necesarios

1. **Un solo recálculo de la orden.** `recalculatePaymentOrder(tx, id)` en `backend/src/services/paymentOrder.service.ts`: bloquea la orden, `total = Σ finalPrice` de sus paquetes, `pagadoNeto = getOrderPaidNet()` (§4), deriva el estado; una orden `cancelled` no revive (salvo al deshacer la conclusión que la canceló). Reemplaza las cuatro versiones (`payments.controller.ts:227-240` y `:391-414`, `paymentOrder.service.ts:218-256`, `PUT /:id/status`) y AC:48-53.
   Por qué: hoy se pisan entre sí; la que dispara la pantalla tras cada pago (`frontend/src/services/paymentOrders.service.ts:102`) cuenta los pagos anulados.
2. **Una sola lectura de "pagado".** `getOrderPaidNet()` (pagos de orden no anulados menos devuelto neto) en todas las lecturas: `paymentOrder.service.ts:136`, `paymentOrders.controller.ts:36-114,173`, `PaymentOrderDetailPage.tsx:97`, `PatientDebtSummary`, `FinancialAnalyticsStrategy.ts:141`, `CustomerAnalyticsStrategy.ts:169,224`.
   Por qué: hoy cada una calcula `total − Σ pagos` (contando anulados). Tras una devolución mostrarían saldo negativo, y tras volver a subir el paquete ocultarían la deuda (ejemplo 2).
3. **Cerrar rutas abiertas.** `PUT /payment-orders/:id/status` y `POST /payment-orders/:id/cancel` solo admin (`backend/src/routes/paymentOrders.routes.ts:40,46`).
   Por qué entra aquí: cualquier rol podría fijar a mano un estado que el recálculo único acaba de derivar.
4. **Precios sin control.** `orderPriceUpdates` (AC:594-603) y `priceOverrides` (`paymentOrders.controller.ts:311-320`):
   - Se rechazan si el paquete tiene sesiones atendidas, comisión, ajuste o pagos en su orden.
   - En los demás casos siguen permitidos (precio negociado antes de empezar), validando que el paquete sea del paciente, manteniendo `discount = originalPrice − finalPrice` y recalculando la orden.
   Por qué: sin esto R7 es falso (ejemplo 6) y la base de la comisión se puede mover sin registro.
5. **Registrar pago (`POST /payments`, abierto a cualquier rol).**
   - Solo acepta `paymentOrderId` con tipo `payment_order_payment`.
   - Rechaza los tipos `account_credit` (el único camino es `addCredit`) y `reservation` (el único camino es la cita). La pantalla solo usa `payment_order_payment` (`frontend/src/services/paymentOrders.service.ts:99`), así que nada se rompe.
   - Rechaza `penalty`/`other` con método `account_credit` (salida de saldo sin registro).
   - Valida el saldo dentro de la transacción, con los bloqueos en el orden orden → paciente.
   - El PR 0 lista los pagos históricos que hoy incumplen estas reglas.
6. **Anular pago.** `voidPayment` y `voidPaymentOrderWithPayments`: bloqueo de la orden y relectura dentro de la transacción; descuento del saldo también al anular un abono (§5); 409 si la orden tiene devuelto neto > 0 (§4).
7. **Errores de CHECK.** Traducir `23514` a 409 con mensaje claro, con el mismo mecanismo que `backend/src/middlewares/dbPrivilegeErrors.ts` usa para `42501`.
   Por qué: hoy anular una reserva ya gastada da 500; con retiros pasará más.
8. **"Editar cita" y estados de cita no pueden saltarse lo nuevo.**
   - Crear y editar: paquete del mismo paciente y no concluido; `1 ≤ sessionNumber ≤ totalSessions` sin repetir entre sesiones **ocupadas** (R9); cita con al menos una sesión tras editar (`AppointmentFormPage.tsx:677-683`); `totalSessions` siempre del catálogo.
   - `toDelete` se rechaza si la cita está `attended`, o si deja sin sesiones ocupadas a un paquete que tiene orden de pago, comisión o sesiones atendidas; el mensaje remite a "Cambiar paquete" o "Concluir tratamiento". Para mover una sesión de día se cambia la fecha de la cita.
     Por qué: hoy `toDelete` + `newOrders` (AC:478-560) hace un x3 → x1 por fuera: deja el x3 huérfano con su orden pagada, sin saldo acreditado, y el x1 generaría una segunda comisión.
   - `newOrders` del mismo servicio se rechaza en la misma petición que quita la sesión de un paquete con sesiones atendidas o comisión.
   - Borrado físico (AC:497-509) solo si el paquete no tiene orden, comisión ni ajuste; si no, queda con la sesión dada de baja.
   - `cancelAppointmentSessions` (AC:61-89) no libera la deuda de paquetes concluidos o con ajuste.
     Por qué: `releaseOrphanedServiceInstanceDebt` (AC:36-39) los desvincularía de la orden sobre la que ya se calculó una devolución.
   - Cambios de estado de cita: los de §2 (deshacer atención) y §4 (paquete concluido).
9. `PUT status: 'attended'` rechazado (va en el PR de comisiones).

Fuera de alcance, anotado: las rutas de lotes de comisiones (`/batch/approve` y `/batch/pay` se interpretan como id y responden 404; arreglo de una línea, ajeno a este cambio), el pago mixto en dos llamadas, el neto de caja en las analíticas históricas, borrar `completed_sessions` y el libro completo de movimientos de saldo.

---

## 10. Orden de entrega

| PR | Contenido | Depende de | Pruebas | Riesgo |
|---|---|---|---|---|
| 0 | Consultas de solo lectura en producción: comisiones duplicadas por estado (y paquetes con rechazadas); paquetes cuyo creador no es de ventas; órdenes con total ≠ suma de precios; paquetes con `originalPrice − discount ≠ finalPrice`; sobrepagos; pagos colgados de una orden con tipo distinto de pago de orden; abonos anulados; sesiones repetidas; servicios sin paquete x1 o con varios | — | Ejecución manual; resultado a la dueña | Ninguno. Sin esto no se puede cerrar la limpieza |
| 1 | §2 completo y M1; `PUT attended`; deshacer atención | 0 | Unit de `ensurePackageCommission`: x3 en 3 citas = 1 comisión; dos "Atender" simultáneos; rechazada no renace; cita revertida → renace; aprobada bloquea la reversión. Integración del índice parcial | Los vendedores ven bajar sus totales: avisar antes |
| 2 | M2; foto del precio de sesión suelta en AC:346 y AC:539; `adjustPatientBalance`; tope de privilegios por tabla | — | Integración de GRANTs (patrón `backend/src/__integration__/__tests__/inventoryDb.integration.test.ts`); paquete nuevo nunca sin foto si existe x1 | Bajo |
| 3 | §9.1 a 9.7 | 2 | Unit de `recalculatePaymentOrder` y `getOrderPaidNet`: anulados, total 0, sobrepago, orden cancelada, devuelto neto; abono anulado descuenta saldo; tipos rechazados en `POST /payments` | Órdenes históricas cambian de estado al recalcularse |
| 4 | §9.8 y `attendedSessions` calculado | 1, 2 | Unit de validaciones; reagendar tras "no asistió"; `toDelete` + `newOrders` rechazado | Citas viejas con datos inválidos fallan al editarse |
| 5 | Caso 2: vista previa, confirmación, deshacer, bloqueos, historial de saldo unificado, modal | 1, 3, 4 | Tabla de §7 y ejemplos 3-6 como casos; "la comisión no cambia"; reintento tras respuesta perdida = 200 `replayed`; 409 por montos; conclusión y anulación de pago simultáneas; no se atiende una cita de paquete concluido; Cypress `cypress/e2e/patients/patient-detail.cy.ts` | El mayor: es la operación que mueve dinero; la fórmula D1 ya está confirmada |
| 6 | Caso 1: backend y botón en la cita | 5 | Ejemplos 1-2 por estado de orden, variante con "no asistió"; la cita de origen nunca se cancela; Cypress de citas | Citas futuras canceladas por sorpresa: el resumen las lista |
| 7 | Retiro de saldo (admin, médico y recepción), anulación (solo admin) y caja del día con el listado de retiros y su autor | 3 | Retiro > saldo = 409; doble clic; ventas recibe 403; ampliar `collectedPayments.unit.test.ts` y el doble de `activity.metrics.test.ts` | Los reportes muestran una cifra nueva |
| 8 | Actualizar `MODULO_COMISIONES.md`, `REGLAS_DE_NEGOCIO.md` §9 y `CLAUDE.md` | 5, 6, 7 | — | Bajo |

- Los PR 1, 3 y 4 valen por sí solos. Los PR 5 y 7 pueden ir en paralelo; D2 queda completo cuando están ambos.
- Hoy no hay pruebas de citas, pagos, órdenes ni comisiones: cada PR crea las suyas.
- Reversión: los PR 5 a 7 se apagan quitando botones y rutas. M1 no se revierte automáticamente; las comisiones canceladas quedan identificadas por `system_cancel_reason`.

---

## 11. Preguntas abiertas para la dueña

**Ya respondidas:** sesiones hechas a precio de sesión suelta (S1); la comisión es de quien vendió el paquete (S3); retiran saldo el personal médico y recepción, además de administración (S4).

Con esa regla, los soles que vuelven son:

| Caso | Vuelven a saldo |
|---|---|
| x3 de S/ 400 pagado, 2 hechas (sesión suelta S/ 180) | **S/ 40** |
| x3 de S/ 400 vendido a S/ 360, 2 hechas | **S/ 0** |
| x6 de S/ 900 (sesión suelta S/ 200), 5 hechas | **S/ 0** |

**Siguen abiertas.** Si no hay respuesta, se implementa la opción por defecto.

1. **(S2, bloquea el PR 6)** Al cambiar de paquete antes de empezar, el nuevo entra a su precio con descuento, es decir, el precio del paquete en el catálogo. Falta saber: si al x3 se le había pactado a mano un precio menor (por ejemplo S/ 360 en vez de S/ 400), ¿el x1 nuevo también lleva una rebaja, o entra a su precio de catálogo (S/ 180)? Por defecto: **precio de catálogo, sin arrastrar la rebaja manual**.
2. **(S4, bloquea el PR 7)** ¿"Recepción" es el rol `assistant` del sistema? Por defecto: **sí**; ventas no puede retirar.
3. **(S6, bloquea el PR 1)** Comisiones duplicadas ya pagadas: ¿se dejan? Por defecto: **sí, solo se listan**. Las aprobadas sin pagar se cancelan salvo indicación contraria.
4. **(S5, bloquea el PR 7)** ¿Se puede retirar en dinero cualquier saldo a favor, incluido el que viene de una reserva o de un abono? Por defecto: **sí, todo el saldo**.

---

## Lo que este plan no pudo comprobar

- Datos reales: cuántas comisiones duplicadas hay y cuántas están pagadas; cuántas órdenes cubren varios paquetes; cuántos servicios no tienen paquete de 1 sesión; cuántos pagos históricos incumplen las reglas nuevas de `POST /payments`. Lo resuelve el PR 0.
- Los precios y comisiones de los ejemplos salen de `backend/prisma/seed.ts:614-630`; los de producción pueden diferir.
- Los privilegios reales por rol pueden diferir de las migraciones: administración los cambia en caliente (por eso los GRANTs nuevos se derivan de los existentes).
- No se ejecutó la aplicación ni ninguna prueba.
