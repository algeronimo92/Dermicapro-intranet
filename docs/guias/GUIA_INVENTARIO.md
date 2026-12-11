# Guía de Inventario para el personal

Esta guía explica cómo usar **Inventario** en la intranet: cómo arrancar,
cómo contar cada día, cómo registrar lo que llega y lo que se devuelve, y qué
hacer cuando algo salió mal. Está pensada para usarla desde el celular.

> Para quien administra: las reglas completas están en
> [REGLAS_DE_NEGOCIO.md](../negocio/REGLAS_DE_NEGOCIO.md#inventario) y la lista para la
> salida a producción en [DOCKER-README.md](../operacion/DOCKER-README.md).

---

## 1. Qué hace y qué no hace el inventario

- **Lleva la cuenta de cuántas unidades hay** de cada producto de venta
  (protectores, sérums, cremas, accesorios) y de cada insumo de la clínica
  (guantes, jeringas, gasas, inyectables, desinfectantes).
- **Avisa cuando algo se está acabando** (cuando quedan las unidades del
  mínimo o menos).
- **No vende.** Por ahora no se registran ventas de productos.
- **No guarda lote ni fecha de vencimiento.**
- **No guarda el costo de los productos.**

**La regla más importante:** el stock **nunca se escribe a mano**. Solo cambia
por tres caminos, cada uno en su pestaña:

| Qué pasó | Dónde se registra | Qué hace con el stock |
|---|---|---|
| Llegó mercadería | **Compras** | Suma |
| Devolvimos algo al proveedor | **Devoluciones** | Resta |
| Contamos lo que hay | **Conteos** | Confirma o baja |

Lo que se registra en esas tres pestañas **no se edita ni se borra**. Por eso
conviene revisar con calma antes de guardar.

Si no ves alguna pestaña o algún botón, es que tu usuario no tiene ese permiso:
pídeselo a la administración (lo da en Empleados → Privilegios).

---

## 2. Arranque del inventario (se hace una sola vez)

El objetivo es que el sistema empiece con lo que de verdad hay en los
estantes. Se hace **en un solo día**:

### Paso 1: fichas, estante por estante

1. Elige un estante o una categoría (por ejemplo «protectores solares» o
   «descartables»).
2. Entra a **Compras → Registrar compra**.
3. Por cada producto del estante: búscalo; si no existe, usa
   **«Producto nuevo»** y llena nombre, marca, presentación, si es de venta o
   insumo, y su categoría. Toma la foto si puedes.
4. Antes de crear uno nuevo, **busca bien**: el buscador entiende sin tildes y
   con varias palabras («protector isdin 50»). Un producto repetido parte el
   stock en dos fichas.

### Paso 2: la compra «Carga inicial»

En esa misma pantalla, pon en cada producto **las unidades que contaste en el
estante** y registra la compra:

- **Sin factura.**
- En la nota escribe **«Carga inicial»** y el estante, por ejemplo
  «Carga inicial – estante 2».
- Mejor varias compras pequeñas (de 20 a 40 productos, una por estante) que una
  enorme: si se corta la señal, pierdes menos.

### Paso 3: el primer conteo, el mismo día

Cuando todos los estantes tengan su carga inicial, haz el **primer conteo**
(sección 3). Como acabas de contar, casi todo debe coincidir. Si algo no
coincide, revisa esa fila: es más fácil corregir hoy que dentro de un mes.

### Paso 4: mínimos y objetivos

En **Alertas de stock** pon a cada producto:

- **Mínimo:** cuando queden estas unidades o menos, aparece en la Lista de
  compras y en la campana.
- **Objetivo (opcional):** hasta cuántas unidades te gustaría reponer. Es solo
  una referencia: el sistema no calcula cuánto pedir.

Mientras un producto nuevo tenga mínimo 0 y stock 0, aparecerá como alerta.

---

## 3. El conteo diario

### Cuándo

Una vez al día, **mejor al cierre**, cuando ya no se mueve nada. En
**Conteos** verás si el conteo de hoy ya se hizo y quién lo hizo.

### Cómo

1. Entra a **Conteos** y empieza un conteo nuevo (o continúa el que dejaste).
2. Cuenta **todos** los productos activos: el conteo no se guarda si falta
   alguno.
3. En cada fila escribe **lo que ves en el estante**. Al lado tienes lo que
   contaste la vez anterior, como referencia.
4. **Tu avance se guarda solo.** Si se cierra la pantalla, se acaba la sesión
   o cambias de celular, al volver retomas donde ibas. Cada persona tiene su
   propio conteo en curso; si otra persona está contando, la pantalla lo dice.
5. Al terminar, revisa y guarda.

### Si cuentas menos de lo que dice el sistema

Es lo normal: se gastó. Al guardar, el sistema baja el stock a lo que contaste.

**Bajas con motivo (opcional).** Si sabes que parte de lo que falta no fue uso
normal, puedes marcarlo en esa fila: «de estas N fueron baja» y el motivo
(se rompió, se venció, se regaló, error de compra u otro con una nota). Si no
marcas nada, todo lo que falta cuenta como uso normal. Marcarlo sirve para que
el ritmo de gasto de la Lista de compras no salga inflado.

### Si cuentas más de lo que dice el sistema

**No se puede guardar más de lo que dice el sistema.** Lo que entra se
registra como compra. Antes de nada, vuelve a contar esa fila.

- **Si llegó mercadería que nadie registró:** registra la compra (con su
  factura si la hay). Tu conteo se queda guardado: al volver, recuenta esa
  fila.
- **Si no llegó nada** (por ejemplo, el conteo anterior se hizo de menos):
  avisa a la administración. Este caso todavía no tiene un procedimiento
  definido.

### Si la pantalla dice que el stock cambió mientras contabas

Alguien registró una compra o una devolución mientras contabas. No se guardó
nada: vuelve a contar solo las filas marcadas y guarda de nuevo.

---

## 4. Compras

### Con factura

1. En **Compras → Registrar compra**, toca **Registrar factura**, sube su foto
   o PDF y llena (o lee con IA) sus datos. Al tocar **Usar esta factura** la
   factura queda preparada, todavía no guardada.
2. Agrega cada producto con la cantidad que llegó y toca **Revisar y
   registrar**. Recién ahí se guardan juntas la factura (en Facturas, como
   **Productos**, también cuando lo que llegó son insumos) y la compra. Si sales
   sin registrar la compra, la factura no se guarda.

Si la factura ya estaba en Facturas, usa **Elegir una ya registrada**.

Solo una **Factura** o una **Boleta** suma stock. Una **nota de crédito** o de
débito no: si devolviste productos, va en Devoluciones.

### La factura llegó después

Registra la compra **sin factura** el día que llega la mercadería. Cuando
llegue la factura, regístrala en Facturas y lígala a esa compra desde su
detalle. Se puede ligar una sola vez y la compra no cambia.

### Leer la factura con IA

Si la administración lo activó, al registrar la factura puedes subir la foto o
el PDF y usar **«Leer datos de la factura»**. El sistema propone RUC, fecha,
montos y productos.

- **Revisa siempre** lo que leyó antes de guardar: la IA puede equivocarse con
  una foto borrosa, un número cortado o una factura de otro RUC. Si la pantalla
  muestra avisos, léelos.
- En Registrar compra, las líneas leídas se proponen contra el catálogo:
  **tú eliges el producto correcto y confirmas cada una**. Nada suma stock solo.
- Si la lectura no funciona, llena los datos a mano: la factura se registra
  igual.

Consejos para la foto: con buena luz, la factura entera, derecha y sin sombras.

### Cajas o unidades

El stock se lleva en **la unidad que se cuenta en el estante**. Si la ficha
dice «Caja x100» (guantes), se cuenta y se compra por cajas. Si la ficha es
«Unidad» (jeringas) y llegó una caja de 100, registra **100**.

Antes de guardar, pregúntate: «¿cómo lo voy a contar mañana?». Registra la
compra en esa misma unidad.

---

## 5. Devoluciones al proveedor

1. Entra a **Devoluciones** y registra una nueva.
2. Elige el motivo general (vencido, dañado, producto equivocado, defectuoso u
   otro con nota). Si un producto se devuelve por otro motivo, cámbialo en su
   fila.
3. Pon las unidades que salen. No se puede devolver más de lo que hay.

**Seguimiento.** La devolución queda **pendiente** hasta que anotes qué
respondió el proveedor: **repuso** el producto, mandó una **nota de crédito**
o **rechazó** la devolución. Revisa las pendientes cada semana.

Si el proveedor repuso el producto, **registra esa reposición como una compra**
(así entra al stock).

---

## 6. Si me equivoqué al registrar

Nada se edita ni se borra. Así se corrige:

| Qué pasó | Qué hacer |
|---|---|
| Registré **de menos** en una compra (llegaron 10, puse 8) | Registra otra compra sin factura con las 2 que faltan. Nota: «Faltó en la compra del 12/03». |
| Registré **de más** en una compra (llegaron 8, puse 10) | En el próximo conteo cuenta lo que hay (8). El sistema baja 2. En esa fila marca «de estas 2 fueron baja: error de compra». |
| Devolví **menos** de lo que registré | Avisa a la administración (el caso «hay más de lo que dice el sistema» todavía no tiene procedimiento). |
| Devolví **más** de lo que registré | Registra otra devolución con la diferencia. |
| Conté **de menos** y ya se guardó | Avisa a la administración (mismo caso pendiente). |
| Creé un producto **repetido** | Avisa a la administración para que desactive la ficha repetida. |

Siempre escribe en la nota qué estás corrigiendo: quien revise después lo
entenderá.

---

## 7. Lista de compras y ritmo de gasto

En **Lista de compras** salen los productos que llegaron a su mínimo o menos,
con:

- el stock actual, el mínimo y el objetivo;
- **cuánto se gasta por semana** (lo que faltó en los conteos de los últimos
  7 días y el promedio de las últimas 4 semanas, sin contar las bajas con
  motivo);
- **para cuántos días alcanza** al ritmo actual.

La lista **no dice cuánto comprar**: lo decide quien hace el pedido, mirando el
objetivo y el ritmo de gasto. Se puede copiar, compartir o imprimir para el
proveedor.

La lista **no registra compras** ni marca lo pedido: cuando llega la mercadería,
se registra en **Compras** y el producto sale solo de la lista.

Si no hubo conteos en la semana, no hay ritmo que mostrar: por eso importa el
conteo diario.

---

## 8. Resumen

En **Resumen** se ve, para un periodo:

- el **gráfico** de cómo cambió el stock de un producto día a día;
- **lo que más sale**, **lo que está parado** (no salió nada y hay stock) y
  **lo que se agota seguido**;
- las **bajas con motivo** y los días en que hubo o no hubo conteo;
- todos los **movimientos** del inventario, con filtros y descarga a Excel.

Tocar un producto abre su gráfico o su ficha.

---

## 9. Preguntas frecuentes

**No me aparece el botón para registrar el conteo (o una compra).**
Tu usuario no tiene esa acción. La administración la da en Empleados →
Privilegios → «Dar esta acción».

**La campana dice que falta el conteo de hoy.**
Nadie registró todavía el conteo del día (en hora de la clínica). Si ya lo
empezaste, continúa el tuyo.

**Guardé y se cortó la señal. ¿Se registró dos veces?**
No. Si vuelves a enviar lo mismo, el sistema reconoce el envío y no lo duplica.
Revisa la lista de Compras, Devoluciones o Conteos.

---

## 10. Pendientes para más adelante

Estas cosas no existen todavía y quedan anotadas para cuando se construya la
**venta de productos**:

1. **Hora por fila al contar.** Hoy el conteo compara con el stock que había al
   abrir la pantalla. Cuando haya ventas, una venta durante el conteo obligaría
   a recontar esa fila. Para evitarlo hará falta guardar la hora en que se contó
   cada fila y comparar con el stock de esa hora.
2. **Permiso de ventas** separado de «editar producto», para que vender no dé
   permiso de cambiar las fichas.
3. **Motivo «Venta»** en los movimientos, ligado a cada venta.
4. **Textos de faltantes** de los productos de venta (pasarán a ser pérdida, no
   gasto).

Mientras tanto: contar **al cierre** evita casi todos los problemas.

Pendiente de decidir por la dueña: qué hacer cuando **hay más unidades de las
que dice el sistema y no llegó mercadería**.
