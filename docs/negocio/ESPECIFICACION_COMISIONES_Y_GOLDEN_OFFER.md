# Especificación: comisiones por rol y golden offer

**Estado:** reglas del dueño, construidas · actualizado el 3 de diciembre de 2026

Este documento reúne las reglas dictadas por el dueño el 2 de diciembre de 2026.
Es la referencia contra la que se construye lo que falta. Donde dice **Por
confirmar** hay una decisión pendiente (lista completa en la sección 7).

Cada regla está marcada así:

- ✅ **En producción:** ya funciona así.
- 🔧 **Por construir:** la regla está definida pero el sistema todavía no la cumple.

---

## 1. Quién es quién

| Grupo | Roles del sistema |
|---|---|
| **Vendedoras** | `sales` |
| **Personal de cabina** | `medical_staff`, `assistant` y **`admin`** |

El rol de quien vende decide qué comisión le toca, no la forma en que vendió. ✅

**Servicio de interés:** el servicio por el que se separó la cita. Lo puede
corregir quien separó la cita; si lo corrige, la comisión de la vendedora
cambia con él. ✅

**Separación:** el adelanto que paga el paciente al agendar una cita.

---

## 2. Comisión de las vendedoras

1. La vendedora comisiona **siempre por el servicio de interés** de la cita que separó. ✅
2. La comisión nace cuando el paciente **asiste** a la cita. ✅
3. Si en cabina el servicio de interés se cambia por otro, la vendedora **cobra
   igual la comisión de su servicio de interés**, aunque no se haya hecho. ✅
4. Si en cabina su cita se cambia por una **golden offer**, la vendedora cobra
   igual la comisión de su servicio de interés (regla 3); cabina cobra el resto
   hasta S/ 50 (sección 4). ✅
5. El monto sale del cuadro «Vendedores» de cada paquete (sección 5). ✅
6. Concluir un tratamiento antes de tiempo **no recalcula** la comisión: la
   comisión es por el servicio. ✅

---

## 3. Comisión del personal de cabina

### 3.1 Qué se paga

| Situación | Cabina cobra | Estado |
|---|---|---|
| Agenda una cita del paciente **con separación pagada** | **S/ 10 por paquete** (una vez, sea x1 o x3) | ✅ |
| Vende un servicio **adicional** el mismo día de la atención | **S/ 10**, sin exigir separación | ✅ |
| **Cambia** un servicio normal por otro | **Nada** | ✅ en los servicios ya cargados |
| **Golden offer** (sección 4) | Hasta **S/ 50**: lo que queda después de la comisión de la vendedora | ✅ |

Excepciones al S/ 10:

- **Long Lasting:** S/ 10 **por zona** (S/ 10, S/ 20 o S/ 30).
- **Rinomodelación:** S/ 10 **por jeringa**.

### 3.2 Cuándo se gana

**La idea de fondo: las comisiones se pagan solo si el paciente viene.** Vale
igual para vendedoras y para cabina.

1. Para que cabina comisione por una cita que agenda, el paquete debe haberse
   agendado **con separación pagada de al menos S/ 30**. Es **por paquete**: un
   x3 paga una sola separación de S/ 30, y dos paquetes agendados en la misma
   cita necesitan S/ 60. La separación es el adelanto registrado en la cita en
   que se agendó el paquete; si el paciente faltó y se reagendó, sigue valiendo.
   Un adelanto anulado no cuenta. ✅
2. La separación se exige **solo a cabina**. La vendedora cobra por su servicio
   de interés aunque la cita no tenga adelanto. ✅
3. Lo que cabina vende **el mismo día** de la atención comisiona sin separación. ✅
4. La comisión se paga porque el paciente **acudió a su primera cita**. Se
   descartó exigir «pagó al menos la mitad del paquete»: era demasiado trabajo
   de control. ✅ (el sistema sigue pidiendo, como hoy, que haya pagado al menos
   una parte antes de aprobarla)
5. Si el paciente **no viene**, la comisión no se paga. Se puede **reagendar**:
   se paga cuando asiste a la nueva fecha. Vale también para las vendedoras. ✅
6. La comisión es **una por paquete**, no por sesión, para vendedoras y cabina. ✅

### 3.3 Cómo lo hace el sistema

- Cada paquete tiene dos cuadros de cabina: «por cambio» (en S/ 0, porque un
  cambio entre servicios normales no paga) y «por venta» (S/ 10; Long Lasting
  S/ 10 por zona).
- La comisión nace cuando el paciente asiste a la primera sesión del paquete.
- Lo que cabina agendó exige la separación; lo que vende el mismo día, no.
- En «Nueva cita», al personal de cabina se le avisa bajo el monto de reserva
  cuánto debe separar para que la venta le comisione.

---

## 4. Golden offer ✅

1. **Qué es:** un conjunto de servicios distintos que se vende junto, con uno de
   ellos de **regalo**. Por ahora hay una sola: **bioestimulador + 1 sesión de
   HIFU de regalo**. En el futuro habrá otras combinaciones.
2. **Cambiar un servicio por otro no es una golden offer.** Debe existir una
   opción propia («Cambiar por golden offer») para elegirla.
3. **Quién la vende:** solo el personal de cabina.
4. **Cuándo aplica:** el paciente vino por otro servicio, se lo realizó, y sale
   con la golden offer agendada.
5. **Separación mínima: S/ 500.**
6. **Precio: S/ 2000.** El bioestimulador solo cuesta S/ 1900; dentro de la
   golden offer lleva los S/ 2000 completos y el HIFU va en **S/ 0**.
7. **El regalo se ve como «Regalo»** en la cita, la orden de pago y la ficha del
   paciente.
8. **El HIFU de regalo es «HIFU 12D - Rostro + Papada»** (precio de lista S/ 400).
9. **Comisiones: S/ 50 en total, repartidos.** La vendedora cobra la comisión
   de su **servicio de interés** y quien hizo el cambio por la golden offer en
   cabina cobra **el resto hasta S/ 50**.
   - Ejemplo: la cita se separó por HIFU (vendedora S/ 20) y en cabina se cambia
     por la golden offer → vendedora S/ 20, cabina S/ 30.
   - Si el paciente se hizo su servicio de interés y además toma la golden
     offer, la vendedora cobra lo suyo por ese servicio y cabina cobra S/ 50.
   - Si la vendedora ya cobra S/ 50 o más por su servicio de interés (ej.
     Borrado de Tatuajes de S/ 800, 10 % = S/ 80), cabina no cobra nada.
   - El bioestimulador **sin** golden offer (S/ 1900) paga a cabina S/ 10, como
     cualquier servicio.

### 4.1 Si el paciente no completa la oferta

| Situación | Qué pasa |
|---|---|
| Ya se hizo el HIFU de regalo y abandona el bioestimulador | El HIFU se cobra a **precio de lista** |
| No aguanta el HIFU | Se cierra como **«el cliente desistió del regalo»** y deja de aparecer como pendiente. No se cobra |

---

## 5. Montos por servicio

Valores cargados en producción al 2 de diciembre de 2026.

| Servicio | Paquetes | Vendedores | Cabina por cambio | Cabina por venta |
|---|---|---|---|---|
| HIFU 12D | 5 | S/ 20 | S/ 0 | S/ 10 |
| Hollywood Peel x3 | 4 | S/ 18 | S/ 0 | S/ 10 |
| Hollywood Peel Individual | 4 | S/ 8 | S/ 0 | S/ 10 |
| Limpieza Facial (Estándar y Premium) | 8 | S/ 6 | S/ 0 | S/ 10 |
| Botox | 3 | S/ 20 | S/ 0 | S/ 10 |
| Long Lasting (1, 2 y 3 zonas) | 3 | S/ 20 | S/ 0 | S/ 10 por zona |
| Ácido Tranexámico | 2 | S/ 15 | S/ 0 | S/ 10 |
| ADN de Salmón | 2 | S/ 15 | S/ 0 | S/ 10 |
| Rinomodelación (ácido hialurónico) | 1 | S/ 25 | S/ 0 | S/ 10 por jeringa |
| Fibroblast | 1 | S/ 10 | S/ 0 | S/ 10 |
| Remoción de Acrocordones o Lunares | 3 | S/ 10 | S/ 0 | S/ 10 |
| Borrado de Tatuajes | 27 | 10 % del paquete | S/ 0 | S/ 10 |
| Bioestimulador de Colágeno (Lenisna) | 1 | S/ 50 | S/ 0 | S/ 10 |
| Depilación Láser Tridiodo | 30 | S/ 10 | S/ 0 | S/ 10 |
| Borrado de Cejas | 4 | S/ 15 | S/ 0 | S/ 10 |
| Enzimas Recombinantes | 3 | S/ 20 | S/ 0 | S/ 10 |
| Exosomas + ADN Vtech | 2 | S/ 20 | S/ 0 | S/ 10 |
| Exosomas TRX | 2 | S/ 12 | S/ 0 | S/ 10 |
| Puntos de Anclaje | 6 | 5 % | S/ 0 | S/ 10 |
| Hidralips | 1 | 10 % | S/ 0 | S/ 10 |
| Amber Glow | 1 | 10 % | S/ 0 | S/ 10 |
| Consulta | 1 | S/ 5 | S/ 0 | S/ 10 |
| Control (S/ 0) | 1 | 5 % | S/ 0 | S/ 0 |

Los S/ 10 de cabina se cargaron en todo el catálogo el 2 de diciembre. «Control»
quedó en S/ 0 porque es un servicio gratuito. Mientras no se construya la
sección 3.2, estos montos pagan al atender y sin exigir separación.

Precios de los servicios creados o completados el 2 de diciembre:

| Servicio | Precio |
|---|---|
| Long Lasting | S/ 500 por zona (S/ 500, S/ 1000, S/ 1500) |
| Fibroblast | S/ 400 la sesión |
| Bioestimulador de Colágeno (Lenisna) | S/ 1900 la sesión |

«Tratamiento híbrido» se descartó: no se sabe qué es.

---

## 6. Dónde está cada regla

| Regla | Pantalla | Prueba automática |
|---|---|---|
| Crear una cita no crea orden de pago | Nueva cita | Verificado a mano en producción (2 dic) |
| Cancelar sin usar: el paquete deja de sugerirse con «Ya no lo quiere» | Aviso al cancelar; Sesiones pendientes | `packageConclusion` |
| x3 → x1 con orden sin pagar o pagada: recalcula y pasa la diferencia a saldo, a precio del servicio | Concluir tratamiento | `packageConclusion` |
| Tres cuadros de comisión por paquete | Servicios → paquete | `packageCommission`, `interestCommissions` |
| El rol decide el cuadro; administración es cabina | (automático al atender) | `interestCommissions` |
| La vendedora cobra por su servicio de interés aunque se cambie | Comisiones | `interestCommissions` |
| Cabina: S/ 10 por paquete; un cambio normal no paga | Comisiones | `interestCommissions` |
| Cabina: separación mínima de S/ 30 por paquete | Nueva cita (aviso bajo «Monto de Reserva») | `interestCommissions` (9 casos) |
| Lo vendido el mismo día comisiona sin separación | Editar cita | `interestCommissions` |
| Se paga sólo si el paciente viene; reagendar conserva la comisión | (automático) | `interestCommissions`, `commissions` |
| Golden offer: sólo cabina, con el paciente en atención | Cita → botón «Golden offer» | `goldenOffer` (frontend), flujo completo por API |
| Golden offer: separación mínima de S/ 500 | Ventana de venta | `goldenOffers` |
| Golden offer: S/ 2000, HIFU Rostro + Papada de regalo | Ventana de venta; etiqueta «Regalo» | `goldenOffers` |
| Golden offer: S/ 50 repartidos (vendedora lo suyo, cabina el resto) | Comisiones | `goldenOffers` (4 casos) |
| Regalo hecho y abandona lo pagado: se cobra a precio de lista | Concluir tratamiento (aviso) | `goldenOffers` (3 casos, con deshacer) |
| «El cliente desistió del regalo» | Sesiones pendientes → «No quiere el regalo» | `goldenOffers` |

## 6.1 Decisiones tomadas al construir

No cambian ninguna regla del dueño: llenan lo que las reglas no decían.

1. **Cuándo se puede vender la golden offer:** sólo con la cita «en atención»
   (el paciente está en cabina). Con la cita reservada o ya atendida, no.
2. **Las asistentes también la venden.** Hasta ahora una asistente no podía
   editar los tratamientos de una cita; para la golden offer sí puede, y sólo
   para eso.
3. **Como cambio**, el bioestimulador queda en la cita de hoy y el HIFU de
   regalo queda en «Sesiones pendientes» para agendarlo. **Como venta
   adicional**, los dos quedan pendientes de agendar.
4. **La separación se cobra en el momento de vender** y queda como saldo a favor
   del paciente (un abono a saldo). No puede pasar del precio de la
   oferta. Se paga con efectivo, Yape, Plin, tarjeta o transferencia.
5. **La orden de pago de la oferta se crea a mano**, como todas (regla del dueño:
   crear una cita no crea la orden).
6. **La comisión de cabina por la oferta nace cuando el paciente se hace el
   bioestimulador** (lo pagado), no el regalo. Si la separación se anula, no hay
   comisión.
7. **El regalo se cobra a precio de lista sólo si ya se hizo** y el paciente deja
   lo pagado. Si administración deshace esa conclusión, vuelve a ser regalo.
8. **El regalo sólo se cierra con el motivo «El cliente desistió del regalo»**, y
   ese motivo no se puede usar en otro tratamiento.
9. **Si el paciente se arrepiente de toda la oferta antes de empezar**, se
   cancela lo pagado («Ya no lo quiere») y su separación queda como saldo a
   favor; devolvérsela es un retiro de saldo, como siempre.
10. **«Control» (servicio gratuito) no paga comisión a cabina.**
11. **Seguridad:** las respuestas del sistema ya no incluyen los hashes de
    contraseñas ni de PIN (antes viajaba el del portal del paciente).

## 6.2 Agregado después (3 de diciembre)

- **Pantalla para crear y editar golden offers:** en Servicios, sección «Golden
  offers» (sólo administración crea, edita y elimina; el resto las ve). Editar
  una oferta no cambia las ventas ya hechas.
- **Adelanto registrado después de atender:** si la separación de una cita se
  registra cuando el paciente ya se hizo la primera sesión, la comisión de
  cabina que la esperaba nace en ese momento.
- **La separación de la golden offer es un abono a saldo**, no la «reserva» de
  la cita: una cita admite una sola reserva y la de hoy suele tenerla ya pagada.
- **Revisión en navegador** de la venta (como asistente), sesiones pendientes y
  «Quitar el regalo» en teléfono, y el panel y formulario de administración.
  Tras la revisión: una cita que ya tiene una golden offer no ofrece venderle
  otra, y el bioestimulador de la oferta ya no muestra «+5%» junto a su precio.

## 6.3 Correcciones tras la revisión completa (3 de diciembre)

Una revisión independiente del código encontró casos que las reglas no
permiten y que el sistema dejaba pasar. Quedaron así:

1. **La comisión de cabina se decide una sola vez, en la primera sesión
   atendida del paquete.** Un cambio que no paga ya no termina cobrando «por
   venta» en la segunda sesión de un x3, ni al registrar después un adelanto.
2. **El regalo no queda gratis sin su tratamiento pagado.** Con el regalo sin
   hacer no se puede dejar lo pagado: primero se quita el regalo («No quiere el
   regalo»). Lo que salió de una golden offer tampoco se borra al quitarlo de
   una cita: queda pendiente hasta cerrarlo.
3. **Una golden offer lleva un solo servicio que se cobra**; los demás van de
   regalo. Con dos cobrados se habría pagado la comisión dos veces.
4. **Una asistente sólo puede quitar un tratamiento si la oferta ocupa su
   lugar**, y la venta no se combina con otros cambios de la cita.
5. **Anular una separación cancela la comisión de cabina pendiente que dependía
   de ella** (la de la oferta, o la de lo que cabina agendó). Si ya estaba
   aprobada o pagada no se toca: la revisa administración. Con un adelanto
   nuevo, vuelve a nacer.
6. **El servicio de interés que separó alguien de cabina también exige la
   separación de S/ 30** cuando se cambia en cabina.
7. **No se puede vender dos golden offers en la misma cita** (un doble clic ya
   no cobra dos separaciones).
8. **La separación de S/ 30 sólo se reparte entre tratamientos que le
   comisionan a cabina** y que se agendaron por primera vez en esa cita: un
   «Control» o un paquete reagendado de otra cita no piden la suya.
9. **En el reparto de los S/ 50, la golden offer es siempre la que reemplaza al
   servicio de interés**, aunque cabina haya agregado antes otra venta; y si
   quedaron dos servicios de interés sin hacer, se descuentan los dos.
10. **Deshacer una conclusión no devuelve a regalo un HIFU ya cobrado y pagado
    en otra orden**: primero se corrige ese pago.

## 6.4 Casos borde evaluados (3 de diciembre)

| Caso | Qué pasa |
|---|---|
| Cambio en cabina (o golden offer como cambio), el paciente se va sin atenderse y la cita se reagenda | **Corregido.** La cita nueva conserva el servicio de interés original: la vendedora cobra el suyo y cabina «por cambio». Antes la vendedora perdía su comisión y cabina cobraba como venta |
| Reabrir una atención con golden offer y volver a atender | El reparto nace otra vez igual, sin duplicar |
| Reabrir una cita con el tratamiento concluido | La pantalla no lo ofrece: explica por qué y administración deshace la conclusión ahí mismo |
| Cita con dos tratamientos concluidos | Un botón «Deshacer conclusión de …» por tratamiento; no se puede reabrir hasta deshacer los dos |
| Cita cancelada o «no asistió» cuyo tratamiento se concluyó después | El servidor rechaza reactivarla; el cuadro de confirmación se cierra y el motivo queda a la vista |
| Mover la cita atendida en el tablero (Kanban) | El tablero muestra el mismo motivo del servidor en su banda de error |
| El cambio de estado falla por cualquier otra razón (comisión ya aprobada, otra persona cambió la cita) | El cuadro de confirmación se cierra y el error se ve |

## 6.3 Lo que queda fuera

- Si la segunda cita de un paquete ya está «en atención», no se puede concluir
  el tratamiento hasta regresarla a «reservada».
- El aviso de separación para cabina en «Nueva cita» está cubierto por pruebas
  automáticas, pero no se revisó en navegador.

---

## 7. Decisiones pendientes

Ninguna. Todas las preguntas abiertas quedaron respondidas por el dueño o
decididas en la sección 6.1.
