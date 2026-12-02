# Especificación: comisiones por rol y golden offer

**Estado:** borrador para revisión del dueño · 2 de diciembre de 2026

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
   hasta S/ 50 (sección 4). 🔧
5. El monto sale del cuadro «Vendedores» de cada paquete (sección 5). ✅
6. Concluir un tratamiento antes de tiempo **no recalcula** la comisión: la
   comisión es por el servicio. ✅

---

## 3. Comisión del personal de cabina

### 3.1 Qué se paga

| Situación | Cabina cobra | Estado |
|---|---|---|
| Agenda una cita del paciente **con separación pagada** | **S/ 10 por paquete** (una vez, sea x1 o x3) | 🔧 (en el PR de separación mínima) |
| Vende un servicio **adicional** el mismo día de la atención | **S/ 10**, sin exigir separación | ✅ |
| **Cambia** un servicio normal por otro | **Nada** | ✅ en los servicios ya cargados |
| **Golden offer** (sección 4) | Hasta **S/ 50**: lo que queda después de la comisión de la vendedora | 🔧 |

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
   Un adelanto anulado no cuenta. 🔧 (en el PR de separación mínima)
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

### 3.3 Cómo funciona hoy en producción

Lo desplegado el 2 de diciembre (PR #145 y #146) es una versión anterior de
estas reglas:

- Cada paquete tiene dos cuadros de cabina, «por cambio» y «por venta».
- La comisión nace cuando la cita se **atiende**, que es lo que pide la regla.
- **No** exige separación ni monto mínimo (falta construirlo).
- «Por venta» paga cuando cabina separa la cita o agrega un servicio adicional.
- «Por cambio» paga cuando cabina reemplaza el servicio de interés.

- Paga una sola vez por paquete, en su primera sesión atendida (correcto).

Para acercarse a la regla final sin tocar código, los cuadros «por cambio» están
en S/ 0 (salvo bioestimuladores, S/ 30) y los «por venta» en S/ 10.

---

## 4. Golden offer 🔧

Nada de esta sección existe todavía en el sistema.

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

## 6. Qué falta construir

1. **Separación obligatoria para la comisión de cabina:** al menos S/ 30 por
   paquete, salvo lo vendido el mismo día de la atención. Programado y probado
   en el PR de separación mínima; falta fusionarlo. Los S/ 500 de la golden
   offer van con ella.
2. **Golden offer:** catálogo de ofertas, opción «Cambiar por golden offer» solo
   para cabina, separación mínima de S/ 500, regalo visible, cobro a precio de
   lista si abandona, «el cliente desistió del regalo», y el reparto de los
   S/ 50 entre vendedora y cabina.

Fuera de comisiones, encontrado durante las pruebas:

- La API devuelve el `passwordHash` del portal del paciente en
  `GET /patients/:id` y al crear una orden de pago. Hay que quitarlo.
- Si la segunda cita de un paquete ya está «en atención», no se puede concluir
  el tratamiento hasta regresarla a «reservada».
- Al cancelar una cita sin usar el paquete, este solo deja de sugerirse si el
  personal elige «Ya no lo quiere».

---

## 7. Decisiones pendientes

| # | Pregunta |
|---|---|
| 1 | ¿«Control» (servicio gratuito) paga comisión a cabina? Hoy está en S/ 0. |

Resueltas el 2 de diciembre: el bioestimulador sin golden offer paga S/ 10 a cabina; en una golden offer, si la vendedora ya cobra S/ 50 o más por su servicio de interés, cabina no cobra nada; la golden offer cuesta S/ 2000; el HIFU de regalo es
Rostro + Papada; la comisión de cabina es una por paquete; la separación de
S/ 30 es por paquete y solo se exige a cabina; lo vendido el mismo día comisiona
sin separación; los S/ 10 se cargaron en todo el catálogo.
