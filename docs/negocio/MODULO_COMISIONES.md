# Módulo de Gestión de Comisiones - DermicaPro

## 📋 Descripción General

Se ha implementado un módulo completo y profesional para gestionar las comisiones de ventas de los vendedores en DermicaPro. El sistema calcula automáticamente las comisiones cuando se crean citas con servicios, y permite un flujo completo de aprobación y pago.

## ✨ Características Principales

### 1. **Configuración Flexible de Comisiones**
- La comisión es de **cada paquete** del catálogo, no del servicio: no es lo
  mismo vender 1 sesión que un paquete de 3 (ej: Hollywood Peel x1 = S/ 8,
  x3 = S/ 18)
- Puede ser un **porcentaje** del precio final de la venta o un **monto fijo**
- Es obligatoria al crear el paquete; 0 significa «no paga comisión». No hay una
  comisión por defecto del servicio de la que heredar (cambió el 2 de diciembre
  de 2026; la migración dejó escrita en cada paquete la que venía heredando)
- Cada paquete tiene **tres cuadros** (3 de diciembre de 2026), y cuál se aplica
  lo decide **el rol de quien vendió**:
  - **Vendedores** (rol ventas): por el servicio de interés con que separaron la
    cita. Es el cuadro de siempre
  - **Cabina, por cambio:** personal médico, asistentes y administración cambian
    en cabina el servicio de interés por este paquete. Paga menos que una venta
    porque la vendedora también cobra el suyo (ej: S/ 30)
  - **Cabina, por venta:** ese mismo personal vende el paquete: uno adicional en
    cabina, o separando la cita ellos mismos (ej: S/ 50)
  Los paquetes que ya existían quedaron con los dos cuadros de cabina en 0 hasta
  que administración los llene. Un cuadro de cabina en 0 no genera comisión
- **Separación mínima para cabina:** lo que el personal de cabina agenda sólo le
  comisiona si la cita se separó con al menos **S/ 30 por paquete** (un x3 paga
  una sola; dos paquetes en la cita, S/ 60). Lo que vende el mismo día de la
  atención no la necesita, y a las vendedoras no se les exige. Reglas completas:
  `ESPECIFICACION_COMISIONES_Y_GOLDEN_OFFER.md`

### 2. **Generación Automática**
- **Una comisión por paquete vendido.** Nace al atender la **primera sesión** del
  paquete (no al reservar ni al vender); las sesiones siguientes no generan nada
- Es de **quien vendió el paquete** (quien lo creó en el sistema)
- Se calcula sobre el precio final del paquete ese día (después de descuentos)
- **Es una foto:** concluir el tratamiento antes de terminar, la devolución a
  saldo o un retiro de saldo no la cambian. No hay comisiones negativas
- Si el paquete se cambia por otro **antes** de la primera sesión, la comisión
  todavía no existe y nacerá sobre el paquete nuevo

### 2.0 **Golden offer** (3-dic-2026)
- Conjunto de servicios distintos que se vende junto, con uno de regalo (hoy:
  bioestimulador a S/ 2000 + 1 sesión de HIFU Rostro + Papada de regalo)
- La vende **sólo el personal de cabina**, con la cita en atención, desde el
  botón «Golden offer» de la cita; se cobra una **separación mínima** (S/ 500)
- **Comisión total de la oferta (S/ 50), repartida:** quien separó la cita cobra
  lo de su servicio de interés y quien la vendió en cabina, el resto. El regalo
  no comisiona
- Reglas completas y decisiones: `ESPECIFICACION_COMISIONES_Y_GOLDEN_OFFER.md`

### 2.1 **Servicio de interés, venta en cabina y comisión manual** (2-dic-2026)
- La cita guarda su **servicio de interés** (con qué se separó). Cita y comisión
  muestran «vino por» y «se hizo»
- La comisión automática es de **quien separó la cita, por el servicio de
  interés**. Si en cabina ese servicio se cambió por otro, al atender nace igual
  la del servicio de interés para quien lo vendió
- Lo que el personal de cabina agrega a una cita ajena es **venta en cabina**
  (upselling). Desde el 3 de diciembre de 2026 genera su comisión **automática**
  al atender, para quien lo agregó, con el cuadro de cabina del paquete: «por
  cambio» si ocupó el lugar de un servicio de interés que no se hizo (uno por
  cada servicio de interés sin hacer, en el orden en que se agregaron) y «por
  venta» si fue una venta más
- La comisión **manual** («Agregar comisión»: cita atendida, tratamiento, monto
  y explicación; nace pendiente de aprobación) queda para casos especiales. No
  se puede registrar a nombre de quien ya cobra la automática de ese tratamiento
- Por tratamiento: como mucho una automática viva y una manual viva
- **Liberación:** una comisión sólo se puede aprobar cuando la cita fue atendida
  y el paciente pagó al menos una parte del tratamiento. Antes aparece como
  «Esperando pago»
- Detalle de reglas: `docs/negocio/REGLAS_DE_NEGOCIO.md` §9.5 a §9.7

### 3. **Flujo de Estados**
```
PENDING → APPROVED → PAID
   ↓          ↓
REJECTED  CANCELLED
```

- **Pending**: Generada, esperando aprobación del administrador
- **Approved**: Aprobada, lista para pagar
- **Paid**: Pagada al vendedor
- **Rejected**: Rechazada por el administrador (con motivo)
- **Cancelled**: Cancelada. La cancela el sistema si se deshace la atención de la
  cita que la generó y todavía estaba pendiente (vuelve a nacer en la siguiente
  sesión atendida); una aprobada o pagada impide deshacer esa atención

### 4. **Gestión Completa**
- Vista filtrable de todas las comisiones
- Filtros por: estado, vendedor, fecha, servicio
- Aprobación individual o masiva
- Pago individual o masivo
- Rechazo con motivo obligatorio
- Historial completo de aprobaciones y pagos

### 5. **Reportes y Resúmenes**
- Resumen por estado con totales
- Vista por vendedor
- Exportable para contabilidad

## 🗄️ Cambios en la Base de Datos

### Comisión en el catálogo
```prisma
model ServicePackage {
  // ... sesiones, precio
  commissionType        String?   // 'percentage' o 'fixed'
  commissionRate        Decimal?  // Porcentaje (0.1000 = 10%), si es 'percentage'
  commissionFixedAmount Decimal?  // Soles, si es 'fixed'
  commissions           Commission[]
}
```
El servicio ya no tiene comisión. Sus columnas `commission_*` siguen en la tabla
`services` sin uso (el despliegue es blue-green y la versión anterior aún las
lee); se borran en un despliegue posterior.

### Modelo de Comisión (mejorado)
```prisma
model Commission {
  id               String           @id @default(uuid())
  salesPersonId    String           // El vendedor
  appointmentId    String           // La cita que generó la comisión
  orderId          String?          // El paquete específico
  serviceId        String?          // El servicio

  commissionRate   Decimal          // Tasa aplicada (copia del momento de venta)
  baseAmount       Decimal          // Precio del paquete
  commissionAmount Decimal          // Monto final de comisión
  status           CommissionStatus // Estado actual

  // Aprobación
  approvedAt       DateTime?
  approvedById     String?

  // Pago
  paidAt           DateTime?
  paidById         String?
  paymentMethod    PaymentMethod?
  paymentReference String?          // Número de transferencia, etc.

  // Metadata
  notes            String?
  rejectionReason  String?
  createdAt        DateTime
  updatedAt        DateTime
}
```

### Estados Posibles
```typescript
enum CommissionStatus {
  pending      // Esperando aprobación
  approved     // Aprobada, lista para pagar
  paid         // Pagada
  cancelled    // Cancelada
  rejected     // Rechazada
}
```

## 🔌 API Endpoints

### Consulta
```
GET    /api/commissions                    // Listar con filtros
GET    /api/commissions/:id                // Ver detalle
GET    /api/commissions/summary            // Resumen por vendedor
```

### Gestión (solo admin)
```
POST   /api/commissions/:id/approve        // Aprobar
POST   /api/commissions/:id/reject         // Rechazar
POST   /api/commissions/:id/pay            // Marcar como pagada
POST   /api/commissions/:id/cancel         // Cancelar
POST   /api/commissions/batch/approve      // Aprobar varias
POST   /api/commissions/batch/pay          // Pagar varias
```

### Permisos
- **Vendedores**: Pueden ver solo sus propias comisiones
- **Administradores**: Pueden ver todas y gestionar (aprobar/rechazar/pagar)

## 📱 Interfaz de Usuario

### Página de Comisiones (`/commissions`)

**Componentes principales:**

1. **Cards de Resumen**
   - Total pendiente
   - Total aprobado
   - Total pagado
   - Total rechazado/cancelado

2. **Filtros**
   - Por estado
   - Por vendedor
   - Por rango de fechas
   - Por servicio

3. **Tabla de Comisiones**
   - Checkbox para selección múltiple
   - Información del vendedor
   - Servicio y paciente
   - Montos: base, tasa, comisión
   - Estado con badge colorido
   - Acciones según estado

4. **Acciones Masivas**
   - Aprobar seleccionadas
   - Marcar como pagadas
   - Limpiar selección

5. **Modales**
   - Modal de aprobación (con notas opcionales)
   - Modal de pago (método, referencia, notas)
   - Modal de rechazo (motivo obligatorio)

## 💻 Uso del Sistema

### Para Administradores

#### 1. Configurar la comisión de cada paquete
En Servicios, al crear o editar un paquete («Comisión de este paquete»):
```typescript
// POST /services/:serviceId/packages  ·  PUT /services/packages/:id
{
  sessions: 3,
  price: 400,
  commissionType: "percentage",  // o "fixed"
  commissionRate: 0.12,          // 12 % del precio final de la venta
  commissionFixedAmount: null    // soles, cuando es "fixed"
}
```
Sin comisión el paquete no se guarda; para que no pague se escribe 0.

#### 2. Revisar Comisiones Pendientes
1. Ir a `/commissions`
2. Filtrar por estado "Pendiente"
3. Revisar cada comisión
4. Aprobar o rechazar

#### 3. Pagar Comisiones Aprobadas
1. Filtrar por estado "Aprobada"
2. Seleccionar las que se van a pagar
3. Clic en "Marcar como pagadas"
4. Indicar método y referencia de pago
5. Confirmar

### Para Vendedores

#### 1. Ver Sus Comisiones
- Solo verán sus propias comisiones
- Pueden filtrar por estado y fecha
- No pueden aprobar ni pagar

#### 2. Seguimiento
- Ver estado actual de cada comisión
- Ver cuándo fueron aprobadas
- Ver cuándo fueron pagadas

## 🔄 Flujo de Trabajo

### 1. Creación Automática
```
Se atiende la primera sesión de un paquete vendido
  ↓
¿El paquete ya tiene una comisión?
  ├── SÍ: no se crea otra (sesiones 2, 3…)
  └── NO: el sistema calcula la comisión con:
        - Precio final del paquete
        - Comisión del paquete en el catálogo (porcentaje o monto fijo)
        ↓
      Se crea Commission con status: PENDING,
      a nombre de quien vendió el paquete
```

| Momento | Qué pasa con la comisión |
|---|---|
| Cambio de paquete antes de la 1.ª sesión | Aún no existe: nacerá sobre el paquete nuevo |
| Sesiones 2, 3… | No crean otra |
| Concluir el tratamiento, con o sin devolución | Sin cambios |
| Deshacer una conclusión | Sin cambios |
| Retiro de saldo | Sin cambios |
| Se deshace la atención que la generó | Pendiente → cancelada por el sistema; renace en la siguiente sesión atendida. Aprobada o pagada → no se puede deshacer la atención |

### 2. Aprobación
```
Administrador revisa comisión
  ↓
¿Es correcta?
  ├── SÍ: Aprobar → status: APPROVED
  └── NO: Rechazar con motivo → status: REJECTED
```

### 3. Pago
```
Administrador filtra aprobadas
  ↓
Selecciona las que va a pagar
  ↓
Indica método y referencia de pago
  ↓
Se marcan como: PAID
```

## 📊 Ejemplo de Cálculo

```typescript
// Paquete: Láser Corporal x3
// Precio del paquete: S/ 500
// Descuento pactado: S/ 50
// Precio final: S/ 450
// Comisión del paquete: 12%

const baseAmount = 450;  // Precio final del paquete
const commissionRate = 0.12;  // 12%
const commissionAmount = 450 * 0.12 = 54;  // S/ 54

// La comisión generada:
{
  salesPersonId: "vendedor-id",
  baseAmount: 450,
  commissionRate: 0.12,
  commissionAmount: 54,
  status: "pending"
}
```

## 🔒 Seguridad

- Solo usuarios autenticados pueden acceder
- Vendedores solo ven sus comisiones
- Solo administradores pueden aprobar/rechazar/pagar
- Todas las acciones quedan registradas con usuario y fecha
- No se pueden modificar comisiones pagadas

## 📁 Archivos Creados/Modificados

### Backend
```
✓ backend/prisma/schema.prisma (actualizado)
✓ backend/prisma/migrations/20251229_add_commission_enhancements/migration.sql
✓ backend/src/controllers/commissions.controller.ts (nuevo)
✓ backend/src/routes/commissions.routes.ts (nuevo)
✓ backend/src/routes/index.ts (actualizado)
✓ backend/src/controllers/appointments.controller.ts (actualizado)
✓ backend/src/controllers/services.controller.ts (actualizado)
```

### Frontend
```
✓ frontend/src/services/commissions.service.ts (nuevo)
✓ frontend/src/pages/CommissionsPage.tsx (nuevo)
✓ frontend/src/styles/commissions-page.css (nuevo)
```

## 🚀 Próximos Pasos

### 1. Agregar Ruta al Router
Editar `frontend/src/App.tsx` y agregar:
```typescript
import CommissionsPage from './pages/CommissionsPage';

// En las rutas:
<Route path="/commissions" element={<CommissionsPage />} />
```

### 2. Agregar al Menú de Navegación
Agregar enlace en el menú principal (solo para admin):
```typescript
{userRole === 'admin' && (
  <Link to="/commissions">Comisiones</Link>
)}
```

### 3. Página de Servicios
La comisión se escribe en el formulario de **cada paquete**
(`ServicePackageFormModal`); el formulario del servicio pide el precio por
sesión sin descuento y no tiene comisión.

## 📈 Mejoras Futuras Opcionales

1. **Dashboard de Comisiones**
   - Gráficas de comisiones por mes
   - Ranking de vendedores
   - Proyecciones

2. **Notificaciones**
   - Email al vendedor cuando se aprueba su comisión
   - Email cuando se paga

3. **Exportación**
   - Exportar a Excel/PDF
   - Generar reportes contables

4. **Metas de Ventas**
   - Configurar metas mensuales
   - Bonos por cumplimiento

5. **Comisiones Variables**
   - Por volumen de ventas
   - Por temporada
   - Por tipo de cliente

## ❓ Preguntas Frecuentes

### ¿Qué pasa si cancelo una cita que ya tiene comisión?
La comisión puede ser cancelada manualmente por un administrador.

### ¿Se puede editar una comisión?
No directamente. Si hay un error, se debe rechazar y generar una nueva manualmente.

### ¿Qué pasa si cambio el precio o la comisión de un paquete?
Las comisiones ya generadas no cambian: guardan la base y la tasa del día en que nacieron. El cambio vale para las que nazcan después.

### ¿Los vendedores pueden ver cuánto van a ganar?
Sí, pueden ver todas sus comisiones y filtrar por estado para saber cuánto tienen pendiente, aprobado o ya pagado.

---

## 🎉 ¡Listo!

El módulo de comisiones está completamente implementado y listo para usar. Solo falta agregarlo al router y menú de navegación del frontend.
