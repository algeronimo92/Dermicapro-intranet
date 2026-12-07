# Reglas de Negocio - DermicaPro

## Documento de Reglas de Negocio Completas

**Última actualización:** 7 de diciembre de 2026 (secciones 9, Inventario, Tratamientos y Deudas pendientes; el resto es de diciembre de 2025 y puede usar nombres antiguos)
**Autor:** Análisis exhaustivo del código base
**Fuentes:** Backend controllers, Schema Prisma, Rutas, Middleware

---

## Tabla de Contenidos

1. [Gestión de Usuarios (Users)](#1-gestión-de-usuarios-users)
2. [Gestión de Pacientes (Patients)](#2-gestión-de-pacientes-patients)
3. [Gestión de Servicios (Services)](#3-gestión-de-servicios-services)
4. [Gestión de Paquetes (Orders)](#4-gestión-de-paquetes-orders)
5. [Gestión de Citas (Appointments)](#5-gestión-de-citas-appointments)
6. [Gestión de Servicios por Cita (AppointmentServices)](#6-gestión-de-servicios-por-cita-appointmentservices)
7. [Gestión de Sesiones de Tratamiento (TreatmentSessions)](#7-gestión-de-sesiones-de-tratamiento-treatmentsessions)
8. [Gestión de Registros Médicos (PatientRecords)](#8-gestión-de-registros-médicos-patientrecords)
9. [Gestión de Comisiones (Commissions)](#9-gestión-de-comisiones-commissions)
10. [Gestión de Facturas (Invoices)](#10-gestión-de-facturas-invoices)
11. [Gestión de Pagos (Payments)](#11-gestión-de-pagos-payments)
12. [Autenticación y Autorización](#12-autenticación-y-autorización)
13. [Flujos de Trabajo Completos](#13-flujos-de-trabajo-completos)
14. [Validaciones y Restricciones](#14-validaciones-y-restricciones)
15. [Análisis de Inconsistencias y Áreas de Mejora](#15-análisis-de-inconsistencias-y-áreas-de-mejora)
16. [Resumen Ejecutivo](#16-resumen-ejecutivo)
17. [Inventario](#inventario)
18. [Tratamientos: cambio de paquete, conclusión con devolución y retiro de saldo](#tratamientos-cambio-de-paquete-conclusión-con-devolución-y-retiro-de-saldo)
19. [Venta de productos](#venta-de-productos)

---

## 1. Gestión de Usuarios (Users)

### 1.1 Roles del Sistema

**Fuente:** `backend/prisma/schema.prisma` líneas 13-17

```prisma
enum Role {
  admin
  nurse
  sales
}
```

**Descripción:**
- **admin**: Administrador con permisos completos
- **nurse**: Enfermera/o que atiende citas y registra tratamientos
- **sales**: Personal de ventas que crea citas y gestiona pacientes

### 1.2 Creación de Usuarios

**Fuente:** `backend/src/controllers/users.controller.ts` líneas 117-176

**Reglas:**
- Solo usuarios con rol `admin` pueden crear nuevos usuarios
- Campos requeridos: `email`, `password`, `firstName`, `lastName`, `role`
- El email debe ser único en el sistema
- El rol debe ser uno de: `admin`, `nurse`, `sales`
- La contraseña se almacena hasheada (bcrypt)
- Campos opcionales: `sex`, `dateOfBirth`
- Por defecto `isActive` es `true`

**Validaciones:**
```typescript
// Validar campos requeridos
if (!email || !password || !firstName || !lastName || !role) {
  throw new AppError('Missing required fields', 400);
}

// Validar que el rol sea válido
if (!['admin', 'nurse', 'sales'].includes(role)) {
  throw new AppError('Invalid role', 400);
}

// Verificar si el email ya existe
const existingUser = await prisma.user.findUnique({ where: { email } });
if (existingUser) {
  throw new AppError('User with this email already exists', 409);
}
```

### 1.3 Actualización de Usuarios

**Fuente:** `backend/src/controllers/users.controller.ts` líneas 178-235

**Reglas:**
- Usuarios autenticados pueden actualizar `firstName`, `lastName`, `sex`, `dateOfBirth`
- Solo usuarios `admin` pueden cambiar el `role` y el estado `isActive`
- Si se proporciona una nueva contraseña, se hashea antes de guardar
- No se puede cambiar el email de un usuario

### 1.4 Desactivación de Usuarios

**Fuente:** `backend/src/controllers/users.controller.ts` líneas 237-266

**Reglas:**
- Solo usuarios `admin` pueden desactivar usuarios
- Un usuario NO puede desactivarse a sí mismo
- La desactivación es un "soft delete" (cambia `isActive` a `false`)
- Los usuarios desactivados no pueden iniciar sesión

```typescript
// No permitir que el usuario se desactive a sí mismo
if (req.user!.id === id) {
  throw new AppError('Cannot deactivate your own account', 400);
}
```

### 1.5 Estadísticas de Usuarios

**Fuente:** `backend/src/controllers/users.controller.ts` líneas 290-374

**Reglas:**
- Cualquier usuario autenticado puede ver estadísticas de usuarios
- Para usuarios con rol `sales`:
  - Se calculan comisiones totales
  - Se calculan comisiones pagadas
  - Se cuenta el número de comisiones
- Para usuarios con rol `nurse`:
  - Se cuentan las citas atendidas en los últimos 30 días

---

## 2. Gestión de Pacientes (Patients)

### 2.1 Creación de Pacientes

**Fuente:** `backend/src/controllers/patients.controller.ts` líneas 162-200

**Reglas:**
- Cualquier usuario autenticado puede crear pacientes
- Campos requeridos: `firstName`, `lastName`, `dni`, `dateOfBirth`, `sex`
- El `dni` debe ser único en el sistema
- Campos opcionales: `phone`, `email`, `address`
- El paciente queda asociado al usuario que lo crea (`createdById`)

**Validaciones:**
```typescript
if (!firstName || !lastName || !dni || !dateOfBirth || !sex) {
  throw new AppError('Missing required fields', 400);
}

const existingPatient = await prisma.patient.findUnique({ where: { dni } });
if (existingPatient) {
  throw new AppError('Patient with this DNI already exists', 409);
}
```

### 2.2 Actualización de Pacientes

**Fuente:** `backend/src/controllers/patients.controller.ts` líneas 202-224

**Reglas:**
- Cualquier usuario autenticado puede actualizar pacientes
- No se puede actualizar el `dni` (campo único e inmutable)
- No se actualiza el `createdById` (queda el usuario original)

### 2.3 Eliminación de Pacientes

**Fuente:** `backend/src/controllers/patients.controller.ts` líneas 226-238

**Reglas:**
- Solo usuarios con rol `admin` pueden eliminar pacientes
- Es una eliminación permanente (hard delete)
- Se elimina en cascada (dependiendo de las relaciones en Prisma)

### 2.4 Historial de Paciente

**Fuente:** `backend/src/controllers/patients.controller.ts` líneas 240-349

**Reglas:**
- Solo usuarios con rol `admin` o `nurse` pueden ver el historial completo
- El historial incluye:
  - Todas las citas del paciente (ordenadas por fecha descendente)
  - Servicios asociados a cada cita
  - Registros médicos (PatientRecords) de cada cita
  - Estadísticas calculadas:
    - Total de citas
    - Citas atendidas
    - Citas canceladas
    - Citas con "no show"
    - Fecha de registro
    - Fecha de última atención
    - Fecha de última cita

### 2.5 Listado de Pacientes

**Fuente:** `backend/src/controllers/patients.controller.ts` líneas 5-114

**Reglas:**
- Soporta paginación: `page`, `limit`
- Soporta búsqueda por texto: `search` (busca en firstName, lastName, dni, phone, email)
- Soporta filtro por sexo: `sex`
- Incluye información de última atención (`lastAttendedDate`, `lastAttendedBy`)

---

## 3. Gestión de Servicios (Services)

### 3.1 Servicio y paquetes: quién guarda qué

> Reescrito el 2 de diciembre de 2026. Antes el servicio tenía una «comisión
> por defecto» que sus paquetes heredaban, y el precio por sesión se escribía
> en cada paquete.

**Fuente:** `backend/src/controllers/services.controller.ts`,
`backend/src/controllers/servicePackages.controller.ts`,
`backend/src/services/servicePackagePricing.ts` y `parsePackageCommission` en
`backend/src/services/commission.service.ts`.

| Dato | De quién es | Regla |
|---|---|---|
| Nombre, descripción, activo | Servicio | `name` obligatorio |
| **Precio por sesión sin descuento** (sesión suelta) | **Servicio** | Obligatorio al crear, ≥ 0. Uno solo para todos sus paquetes |
| Sesiones y **precio de venta** | Paquete | `sessions` ≥ 1, `price` ≥ 0 |
| **Comisión** | **Paquete** | Obligatoria y completa: porcentaje (0–100 %) o monto fijo (≥ 0). 0 = no paga comisión |

- **Un paquete no puede costar más que sus sesiones sueltas**:
  `precio ≤ sesiones × precio por sesión del servicio`. Vale para todos, también
  para el de 1 sesión, que puede costar menos que la sesión suelta (una
  promoción) pero no más. El motivo: con el precio por sesión se valoran las
  sesiones hechas cuando un tratamiento se deja a medias (§ «Concluir el
  tratamiento»); si el paquete costara más, un tratamiento completo dejaría
  dinero «por devolver».
- **La comisión no se hereda.** No es lo mismo vender 1 sesión que un paquete de
  3, así que cada paquete dice la suya. Un paquete sin comisión no se guarda
  (400); para que no pague se escribe 0.
- Un servicio sin precio por sesión (sólo puede ser uno anterior a esta regla y
  sin paquetes) no admite paquetes hasta que se le complete.
- Sólo el administrador crea, edita, elimina o restaura servicios y paquetes.

### 3.2 Cambiar precios del catálogo

- **Cambiar el precio por sesión del servicio** lo cambia para todos sus
  paquetes vigentes. Se rechaza (400, nombrando el paquete) si alguno quedaría
  costando más que sus sesiones sueltas: primero se baja ese paquete.
- **Cambiar el precio o las sesiones de un paquete** se revisa contra el precio
  por sesión del servicio. Activar, desactivar o renombrar no revisa nada.
- **Restaurar un paquete eliminado**: vuelve con el precio por sesión que el
  servicio tiene hoy, y sólo si su precio todavía cabe.
- **Los paquetes ya vendidos no cambian**: cada uno guarda la foto del precio por
  sesión del día de su venta. Las comisiones ya generadas tampoco.
- En la base, el paquete lleva una copia del precio por sesión de su servicio
  (`service_packages.unit_price`): la mantiene el API y sobre ella un CHECK
  repite la regla del precio.

### 3.3 Eliminación de Servicios (Soft Delete)

**Fuente:** `backend/src/controllers/services.controller.ts` líneas 123-150

**Reglas:**
- Es una eliminación lógica (soft delete)
- Se actualiza el campo `deletedAt` con la fecha actual
- No se puede eliminar un servicio ya eliminado
- Los servicios eliminados se pueden restaurar

### 3.4 Restauración de Servicios

**Fuente:** `backend/src/controllers/services.controller.ts` líneas 152-179

**Reglas:**
- Solo se pueden restaurar servicios que tengan `deletedAt` no nulo
- La restauración pone `deletedAt` a `null`

### 3.5 Listado de Servicios

**Fuente:** `backend/src/controllers/services.controller.ts` líneas 4-31

**Reglas:**
- Por defecto solo muestra servicios activos (`deletedAt: null`)
- Se puede incluir servicios eliminados con query param `includeDeleted=true`
- Los servicios activos se filtran además por `isActive: true`
- Ordenados alfabéticamente por nombre

---

## 4. Gestión de Paquetes (Orders)

### 4.1 Modelo de Order

**Fuente:** `backend/prisma/schema.prisma` líneas 130-152

```prisma
model Order {
  id                String   @id @default(uuid())
  patientId         String   @map("patient_id")
  serviceId         String   @map("service_id")
  totalSessions     Int      @map("total_sessions")
  completedSessions Int      @default(0) @map("completed_sessions")
  originalPrice     Decimal  @map("original_price") @db.Decimal(10, 2)
  discount          Decimal  @default(0) @map("discount") @db.Decimal(10, 2)
  finalPrice        Decimal  @map("final_price") @db.Decimal(10, 2)
  notes             String?
  createdById       String   @map("created_by_id")
  createdAt         DateTime @default(now()) @map("created_at")
  updatedAt         DateTime @updatedAt @map("updated_at")

  // Relations
  patient             Patient              @relation(fields: [patientId], references: [id])
  service             Service              @relation(fields: [serviceId], references: [id])
  createdBy           User                 @relation("OrderCreatedBy", fields: [createdById], references: [id])
  appointmentServices AppointmentService[]
  invoice             Invoice?
}
```

### 4.2 Creación Automática de Orders

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 218-232

**Reglas CRÍTICAS:**
- Un Order se crea AUTOMÁTICAMENTE cuando se crea una cita SIN especificar `orderId`
- Al crear la cita, si no se proporciona `orderId` en el array `services`:
  1. Se crea un nuevo Order
  2. El Order toma los valores por defecto del servicio:
     - `totalSessions` = `service.defaultSessions`
     - `originalPrice` = `service.basePrice`
     - `discount` = 0
     - `finalPrice` = `service.basePrice`
  3. Se asigna `sessionNumber = 1` automáticamente

```typescript
// ALWAYS create an ORDER if not provided
if (!svcOrderId) {
  const newOrder = await tx.order.create({
    data: {
      patientId,
      serviceId: svc.serviceId,
      totalSessions: service.defaultSessions,
      completedSessions: 0,
      originalPrice: service.basePrice,
      discount: 0,
      finalPrice: service.basePrice,
      createdById: req.user!.id,
    },
  });
  svcOrderId = newOrder.id;
  svcSessionNumber = 1;
}
```

### 4.3 Relación Order - Invoice

**Fuente:** `backend/prisma/schema.prisma` líneas 149, 255

**Reglas:**
- La relación entre Order e Invoice es **1:1**
- Un Order puede tener máximo un Invoice
- El campo `orderId` en Invoice es `@unique`
- Un Invoice se crea cuando el cliente compra un paquete (no implementado aún en controllers)

---

## 5. Gestión de Citas (Appointments)

### 5.1 Modelo de Appointment

**Fuente:** `backend/prisma/schema.prisma` líneas 154-180

```prisma
model Appointment {
  id                    String            @id @default(uuid())
  patientId             String            @map("patient_id")
  scheduledDate         DateTime          @map("scheduled_date")
  durationMinutes       Int               @default(60) @map("duration_minutes")
  status                AppointmentStatus @default(reserved)
  reservationAmount     Decimal?          @map("reservation_amount") @db.Decimal(10, 2)
  reservationReceiptUrl String?           @map("reservation_receipt_url")
  createdById           String            @map("created_by_id")
  attendedById          String?           @map("attended_by_id")
  attendedAt            DateTime?         @map("attended_at")
  notes                 String?
  createdAt             DateTime          @default(now()) @map("created_at")
  updatedAt             DateTime          @updatedAt @map("updated_at")
}
```

### 5.2 Estados de Cita

**Fuente:** `backend/prisma/schema.prisma` líneas 25-30

```prisma
enum AppointmentStatus {
  reserved
  attended
  cancelled
  no_show
}
```

**Transiciones de Estado:**
- `reserved` → `attended` (cuando se marca como atendida)
- `reserved` → `cancelled` (cuando se cancela)
- `reserved` → `no_show` (cuando el paciente no asiste)

### 5.3 Creación de Citas

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 177-305

**Reglas CRÍTICAS:**
- Solo usuarios con rol `admin` o `sales` pueden crear citas
- Campos requeridos:
  - `patientId`
  - `scheduledDate`
  - `services` (array con al menos un servicio)
- El campo `durationMinutes` por defecto es 60
- El estado inicial es siempre `reserved`
- Una cita es un "contenedor" que puede tener múltiples servicios

**Estructura del array `services`:**
```typescript
services: [
  {
    serviceId: "uuid-del-servicio",
    orderId?: "uuid-del-order-existente",  // Opcional
    sessionNumber?: 1                       // Opcional
  }
]
```

**Lógica de creación:**
1. Se crea el Appointment como contenedor
2. Para CADA servicio en el array `services`:
   - Si NO tiene `orderId`: se crea un Order automáticamente
   - Si tiene `orderId` pero NO tiene `sessionNumber`: se calcula el siguiente disponible
   - Se crea un registro en `AppointmentService` vinculando el Appointment con el Order

**Cálculo de sessionNumber:**
```typescript
// Si el servicio tiene orderId pero no sessionNumber, calcular el siguiente
if (!svcSessionNumber) {
  const existingAppointmentServices = await tx.appointmentService.findMany({
    where: { orderId: svcOrderId },
    select: { sessionNumber: true },
  });

  const occupiedNumbers = new Set(
    existingAppointmentServices.map(as => as.sessionNumber).filter(n => n !== null) as number[]
  );

  svcSessionNumber = 1;
  while (occupiedNumbers.has(svcSessionNumber)) {
    svcSessionNumber++;
  }
}
```

### 5.4 Adelanto/Reserva (reservationAmount)

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 179, 283-294

**Reglas:**
- Es un campo opcional que indica el monto pagado como adelanto para reservar la cita
- Si se proporciona un `reservationAmount` > 0, se crea automáticamente una comisión:
  - Tasa de comisión: 10% (0.1)
  - La comisión se asigna al usuario que crea la cita (`req.user.id`)
  - Estado inicial de la comisión: `pending`

```typescript
if (reservationAmount && parseFloat(reservationAmount) > 0) {
  const commissionRate = 0.1; // 10% commission rate
  await prisma.commission.create({
    data: {
      salesPersonId: req.user!.id,
      appointmentId: appointment!.id,
      commissionRate,
      commissionAmount: parseFloat(reservationAmount) * commissionRate,
      status: 'pending',
    },
  });
}
```

### 5.5 Actualización de Citas

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 307-330

**Reglas:**
- Solo usuarios con rol `admin` o `sales` pueden actualizar citas
- Se puede actualizar: `scheduledDate`, `durationMinutes`, `notes`, `status`

### 5.6 Cancelación de Citas (Soft Delete)

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 332-347

**Reglas:**
- Solo usuarios con rol `admin` o `sales` pueden cancelar citas
- Es un "soft delete": cambia el status a `cancelled`
- NO se elimina el registro de la base de datos
- Se preservan comisiones y registros asociados

### 5.7 Marcar Cita como Atendida

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 349-424

**Reglas:**
- Solo usuarios con rol `admin` o `nurse` pueden marcar citas como atendidas
- Al marcar como atendida:
  1. Se cambia el `status` a `attended`
  2. Se registra `attendedById` con el ID del usuario que atiende
  3. Se registra `attendedAt` con la fecha/hora actual
  4. Si se proporciona información médica, se crea un `PatientRecord`

**Campos opcionales al atender:**
- `serviceId`: Si se proporciona un servicio diferente al original
- `notes` o `treatmentNotes`: Notas del tratamiento
- `weight`: Peso del paciente
- `bodyMeasurement`: Medidas corporales (JSON)
- `healthNotes`: Notas de salud
- `beforePhotoUrls`: URLs de fotos antes del tratamiento (JSON)
- `afterPhotoUrls`: URLs de fotos después del tratamiento (JSON)

**Cambio de servicio:**
Si se proporciona un `serviceId` diferente al original, se guarda el servicio original en el PatientRecord:
```typescript
const originalServiceId = originalAppointment?.serviceId;
const serviceChanged = serviceId && serviceId !== originalServiceId;

// En PatientRecord:
originalServiceId: serviceChanged ? originalServiceId : null
```

### 5.8 Listado de Citas

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 5-105

**Reglas:**
- Soporta paginación: `page`, `limit`
- Filtros disponibles:
  - `status`: Filtrar por estado de cita
  - `date`: Filtrar por fecha específica
  - `userId`: Filtrar por usuario que creó la cita (solo admin)
- **Filtro automático por rol:**
  - Si el usuario tiene rol `sales`, solo ve citas que él creó (`createdById = req.user.id`)
  - Los usuarios `admin` y `nurse` ven todas las citas

```typescript
if (req.user?.role === 'sales') {
  where.createdById = req.user.id;
}
```

### 5.9 Subida de Comprobantes

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 426-451

**Reglas:**
- Solo usuarios con rol `admin` o `sales` pueden subir comprobantes
- El comprobante se almacena en `reservationReceiptUrl`
- Formatos permitidos: JPEG, PNG, WebP (configurado en middleware)
- Tamaño máximo de archivo: definido en configuración

---

## 6. Gestión de Servicios por Cita (AppointmentServices)

### 6.1 Modelo de AppointmentService

**Fuente:** `backend/prisma/schema.prisma` líneas 239-251

```prisma
model AppointmentService {
  id            String   @id @default(uuid())
  appointmentId String   @map("appointment_id")
  orderId       String   @map("order_id")
  sessionNumber Int?     @map("session_number")
  createdAt     DateTime @default(now()) @map("created_at")

  // Relations
  appointment Appointment @relation(fields: [appointmentId], references: [id], onDelete: Cascade)
  order       Order       @relation(fields: [orderId], references: [id])
}
```

### 6.2 Propósito

**Reglas:**
- `AppointmentService` es una tabla intermedia que vincula Appointments con Orders
- Permite que una sola cita (Appointment) tenga múltiples servicios/sesiones
- Cada `AppointmentService` representa una sesión de un paquete (Order)
- El campo `sessionNumber` indica qué sesión del paquete se está consumiendo

### 6.3 Eliminación en Cascada

**Fuente:** `backend/prisma/schema.prisma` línea 247

**Reglas:**
- Cuando se elimina un Appointment, se eliminan automáticamente todos los AppointmentServices asociados (`onDelete: Cascade`)
- Cuando se elimina un Order, los AppointmentServices NO se eliminan automáticamente (no hay cascade)

---

## 7. Gestión de Sesiones de Tratamiento (TreatmentSessions)

### 7.1 Modelo de TreatmentSession

**Fuente:** `backend/prisma/schema.prisma` líneas 182-198

```prisma
model TreatmentSession {
  id            String        @id @default(uuid())
  appointmentId String        @map("appointment_id")
  sessionNumber Int           @map("session_number")
  totalSessions Int           @map("total_sessions")
  amountPaid    Decimal       @map("amount_paid") @db.Decimal(10, 2)
  paymentMethod PaymentMethod @map("payment_method")
  performed     Boolean       @default(false)
  notes         String?
  createdAt     DateTime      @default(now()) @map("created_at")
  updatedAt     DateTime      @updatedAt @map("updated_at")

  // Relations
  appointment Appointment @relation(fields: [appointmentId], references: [id])
}
```

### 7.2 Creación de Sesión

**Fuente:** `backend/src/controllers/sessions.controller.ts` líneas 20-79

**Reglas:**
- Solo usuarios con rol `admin` o `nurse` pueden crear sesiones
- Campos requeridos: `sessionNumber`, `totalSessions`, `amountPaid`, `paymentMethod`
- Por defecto `performed` es `false`
- Al crear una sesión, se puede crear automáticamente un `PatientRecord` si se proporcionan datos médicos

### 7.3 Métodos de Pago

**Fuente:** `backend/prisma/schema.prisma` líneas 32-38

```prisma
enum PaymentMethod {
  cash
  card
  transfer
  yape
  plin
}
```

---

## 8. Gestión de Registros Médicos (PatientRecords)

### 8.1 Modelo de PatientRecord

**Fuente:** `backend/prisma/schema.prisma` líneas 200-220

```prisma
model PatientRecord {
  id                String   @id @default(uuid())
  patientId         String   @map("patient_id")
  appointmentId     String   @map("appointment_id")
  originalServiceId String?  @map("original_service_id")
  weight            Decimal? @db.Decimal(5, 2)
  bodyMeasurement   Json?    @map("body_measurement")
  healthNotes       String?  @map("health_notes")
  beforePhotoUrls   Json?    @map("before_photo_urls")
  afterPhotoUrls    Json?    @map("after_photo_urls")
  createdById       String   @map("created_by_id")
  createdAt         DateTime @default(now()) @map("created_at")

  // Relations
  patient         Patient     @relation(fields: [patientId], references: [id])
  appointment     Appointment @relation(fields: [appointmentId], references: [id])
  originalService Service?    @relation("PatientRecordOriginalService", fields: [originalServiceId], references: [id])
  createdBy       User        @relation(fields: [createdById], references: [id])
}
```

### 8.2 Creación de Registro Médico

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 402-417

**Reglas:**
- Se crea AUTOMÁTICAMENTE al marcar una cita como atendida si se proporcionan datos médicos
- Condición: Al menos uno de estos campos debe tener valor:
  - `treatmentNotes`
  - `weight`
  - `bodyMeasurement`
  - `healthNotes`
  - `beforePhotoUrls`
  - `afterPhotoUrls`
- El registro queda vinculado a la cita y al paciente
- Si se cambió el servicio durante la atención, se guarda el `originalServiceId`

### 8.3 Campo originalServiceId

**Fuente:** `backend/src/controllers/appointments.controller.ts` líneas 363-370, 408

**Reglas:**
- Este campo solo se llena si el servicio se cambió durante la atención
- Permite rastrear qué servicio estaba originalmente programado
- Es útil para auditoría y análisis de cambios de servicio

---

## 9. Gestión de Comisiones (Commissions)

> Sección reescrita el 1 de diciembre de 2026. El detalle de pantallas y
> endpoints está en `docs/negocio/MODULO_COMISIONES.md`; el modelo, en
> `backend/prisma/schema.prisma` (`Commission`).

### 9.1 Una comisión por paquete vendido

- Cada paquete vendido genera **una sola comisión**. Nace cuando se atiende la
  **primera sesión** del paquete, no al reservar ni al vender, y las sesiones
  siguientes no generan nada. (Antes un x3 atendido en tres citas generaba
  tres.)
- Es de **quien vendió el paquete** (quien lo creó en el sistema), no de quien
  agendó o atendió la cita.
- Base: el precio final del paquete ese día. Comisión: la del **paquete** en el
  catálogo (porcentaje sobre esa base, o monto fijo). Cada paquete tiene la suya
  y no hay una comisión del servicio de la que heredar (§3.1); un paquete con
  comisión 0 genera una comisión de S/ 0.
- Fuente: `ensurePackageCommission` en `backend/src/services/commission.service.ts`.
  El índice único parcial `commissions_one_live_per_instance` impide que haya
  dos vivas del mismo paquete.

### 9.2 La comisión es una foto

- Una vez creada (base, tasa, monto, vendedor), **nada la cambia**: ni concluir
  el tratamiento antes de terminar, ni la devolución a saldo, ni un retiro de
  saldo. No existen comisiones negativas.
- Por eso, tras la primera sesión, el precio del paquete ya no se puede editar
  ni el paquete se puede cambiar por otro.
- Antes de la primera sesión la comisión todavía no existe: si el paquete se
  cambia por otro (§18.1), nacerá sobre el paquete nuevo.

### 9.3 Estados

`pending` → `approved` → `paid`, más `rejected` (la rechaza administración, con
motivo) y `cancelled`.

- Aprobar, rechazar y pagar: sólo administración. Ventas y el personal de
  cabina (médico, asistente) ven las suyas.
- Si se **deshace la atención** de la cita que generó la comisión: una
  `pending` la cancela el sistema (`system_cancel_reason = 'appointment_reverted'`)
  y vuelve a nacer en la siguiente sesión atendida; una `approved` o `paid`
  impide deshacer la atención.
- Las duplicadas por sesión que existían antes del cambio se cancelaron
  (`system_cancel_reason = 'duplicate_per_session'`) si no estaban pagadas; las
  ya pagadas se dejaron como estaban.

### 9.4 Totales

- Los totales de un vendedor suman sólo comisiones `pending`, `approved` y
  `paid` (`EARNED_COMMISSION_STATUSES`). Las rechazadas y canceladas no cuentan.

### 9.5 Servicio de interés y venta en cabina (2 de diciembre de 2026)

El paciente separa la cita por un servicio (HIFU) y en cabina puede terminar
haciéndose otro (un bioestimulador). Reglas del dueño:

- **Servicio de interés.** La cita guarda con qué se separó
  (`appointment_interests`: servicio, paquete, precio y quién lo vendió). No
  cambia cuando en cabina se hace otra cosa. Sólo lo corrige **quien separó la
  cita**, o administración mientras la cita sigue agendada. La cita y la
  comisión muestran «vino por» y «se hizo». Las citas anteriores al 2 de
  diciembre de 2026 quedaron con lo que tenían ese día.
- **Venta en cabina (upselling).** Lo que agrega a la cita alguien que no la
  separó (el personal de cabina, o administración con el paciente ya en
  atención) queda como `sale_origin = 'upsell'`: **no genera comisión
  automática**. La comisión de ese cambio se registra a mano (§9.6).
- **La automática es de quien separó la cita, por el servicio de interés,
  también si no se hizo.** Si en cabina el servicio de interés se cambió por
  otro (su paquete ya no existe y la cita tiene una venta en cabina), al
  atender la cita nace la comisión de ese servicio de interés para quien lo
  vendió, con la comisión de ese paquete del catálogo sobre el precio con que
  se separó. Si el paciente simplemente no quiso el servicio y no hubo venta en
  cabina, no nace nada. Fuente: `ensureInterestCommissions` en
  `backend/src/services/interestCommission.service.ts`.
- Concluir un tratamiento antes de tiempo **no** cambia su comisión (se
  mantiene §9.2). Si un paquete se cambia por otro antes de la primera sesión,
  la comisión nace sobre el paquete que quedó.

### 9.6 Comisión manual por cambio en cabina

- La registra quien hizo el cambio (ventas, médico, asistente: para sí mismo) o
  administración (para cualquier persona activa), en Comisiones → «Agregar
  comisión» o desde el detalle de la cita.
- Va siempre contra una **cita atendida** y **uno de los tratamientos** que se
  hicieron en ella. Monto a mano (mayor que 0, nunca más que el precio del
  tratamiento) y explicación obligatoria.
- Nace `pending`: administración la aprueba (puede corregir el monto) o la
  rechaza.
- **Por tratamiento puede haber una comisión automática viva y una manual
  viva** (son dos personas y dos ventas), nunca dos del mismo origen
  (`commissions.origin`; índice `commissions_one_live_per_instance` sobre
  tratamiento + origen).
- Fuente: `backend/src/services/manualCommission.service.ts`, `POST /api/commissions`.

### 9.7 Cuándo se libera una comisión

- Una comisión (automática o manual) sólo se puede **aprobar** cuando el
  paciente **vino a su cita** (atendida) y **pagó al menos una parte del
  tratamiento**. Mientras tanto se ve como «Esperando pago» y no entra en la
  aprobación en lote.
- «Pagó una parte» es lo pagado neto de la orden de pago repartido entre sus
  tratamientos en el orden en que se vendieron (el mismo reparto de «Estado de
  pago» de la cita). Una reserva o un abono de saldo todavía no es pago del
  tratamiento. Un tratamiento gratuito no tiene nada que pagar.
- La del servicio de interés que no se hizo se libera cuando hay pago de lo que
  sí se hizo en esa cita.
- Fuente: `backend/src/services/commissionRelease.service.ts`.

### 9.8 Tratamiento que queda sin cita (2 de diciembre de 2026)

- Cancelar una cita **nunca** cancela el tratamiento: puede ser para reagendar.
- Si la cancelación deja un tratamiento sin ninguna cita (ni agendada, ni hecha,
  ni una falta por reagendar), sin sesiones hechas y sin concluir, la pantalla
  pregunta: «¿El paciente va a reagendar o ya no quiere el tratamiento?».
  «Va a reagendar» no cambia nada; «Ya no lo quiere» es «Cancelar tratamiento»
  (si pagó algo, va a su saldo a favor). Nada se borra: queda en el historial.
- En Nueva cita, «Sesiones pendientes del paciente» dice por qué cada
  tratamiento sigue ahí («Sin cita agendada · su cita del 7 dic se canceló el
  2 dic», «Faltó a su cita del…», «Su cita del… quedó sin marcar») y ofrece
  «Ya no lo quiere» (o «Concluir tratamiento» si ya tiene sesiones hechas).
- «Reactivar cita» en una cita cancelada le devuelve los tratamientos que le
  quitó la cancelación (no los quitados al editar, concluir o cambiar de
  paquete). No se reactiva si esa sesión ya se agendó en otra cita, si el
  tratamiento se canceló o concluyó, o si el paquete cambió después: se crea una
  cita nueva. Así, al volver a cancelarla, la pregunta sale otra vez.

---

## 10. Gestión de Facturas (Invoices)

### 10.1 Modelo de Invoice

**Fuente:** `backend/prisma/schema.prisma` líneas 253-269

```prisma
model Invoice {
  id          String        @id @default(uuid())
  orderId     String        @unique @map("order_id")
  patientId   String        @map("patient_id")
  totalAmount Decimal       @map("total_amount") @db.Decimal(10, 2)
  status      InvoiceStatus @default(pending)
  dueDate     DateTime?     @map("due_date")
  createdAt   DateTime      @default(now()) @map("created_at")
  updatedAt   DateTime      @updatedAt @map("updated_at")

  // Relations
  order    Order     @relation(fields: [orderId], references: [id])
  patient  Patient   @relation(fields: [patientId], references: [id])
  payments Payment[]
}
```

### 10.2 Estados de Factura

**Fuente:** `backend/prisma/schema.prisma` líneas 46-51

```prisma
enum InvoiceStatus {
  pending   // No ha pagado nada
  partial   // Ha pagado algo pero no todo
  paid      // Pagado completamente
  cancelled // Cancelado/anulado
}
```

### 10.3 Relación Invoice - Order

**Reglas:**
- Relación **1:1** estricta
- `orderId` es `@unique` en la tabla `invoices`
- Un Order solo puede tener máximo una Invoice
- Una Invoice está vinculada a exactamente un Order

### 10.4 Creación de Invoice (No implementado)

**Estado:** Los modelos existen en el schema, pero NO hay controladores implementados para crear/gestionar Invoices

**Reglas esperadas (según modelo):**
- Se debería crear cuando un cliente compra un paquete (Order)
- El `totalAmount` debería ser igual al `finalPrice` del Order
- Estado inicial debería ser `pending`

---

## 11. Gestión de Pagos (Payments)

### 11.1 Modelo de Payment

**Fuente:** `backend/prisma/schema.prisma` líneas 271-292

```prisma
model Payment {
  id            String        @id @default(uuid())
  patientId     String        @map("patient_id")
  invoiceId     String?       @map("invoice_id")
  appointmentId String?       @map("appointment_id")
  amountPaid    Decimal       @map("amount_paid") @db.Decimal(10, 2)
  paymentMethod PaymentMethod @map("payment_method")
  paymentType   PaymentType   @map("payment_type")
  paymentDate   DateTime      @default(now()) @map("payment_date")
  receiptUrl    String?       @map("receipt_url")
  notes         String?
  createdById   String        @map("created_by_id")
  createdAt     DateTime      @default(now()) @map("created_at")

  // Relations
  patient     Patient      @relation(fields: [patientId], references: [id])
  invoice     Invoice?     @relation(fields: [invoiceId], references: [id])
  appointment Appointment? @relation(fields: [appointmentId], references: [id])
  createdBy   User         @relation("PaymentCreatedBy", fields: [createdById], references: [id])
}
```

### 11.2 Tipos de Pago

**Fuente:** `backend/prisma/schema.prisma` líneas 53-60

```prisma
enum PaymentType {
  invoice_payment    // Pago de factura (tiene invoiceId)
  reservation        // Adelanto/reserva de cita (tiene appointmentId, no invoiceId)
  service_payment    // Pago directo de servicio (tiene appointmentId)
  account_credit     // Abono a cuenta del paciente (solo patientId)
  penalty            // Multa o penalidad
  other              // Otro tipo de pago
}
```

### 11.3 Reglas de Asociación de Pagos

**Reglas:**
- `patientId` es **SIEMPRE requerido** (todo pago está asociado a un paciente)
- `invoiceId` es **opcional** (solo para pagos tipo `invoice_payment`)
- `appointmentId` es **opcional** (solo para pagos tipo `reservation` o `service_payment`)

**Por tipo de pago:**

| PaymentType       | invoiceId | appointmentId | Descripción                                    |
|-------------------|-----------|---------------|------------------------------------------------|
| invoice_payment   | Requerido | No            | Pago de una factura de paquete                 |
| reservation       | No        | Requerido     | Adelanto para reservar una cita                |
| service_payment   | No        | Requerido     | Pago directo de un servicio en la cita         |
| account_credit    | No        | No            | Abono a cuenta del paciente (crédito)          |
| penalty           | No        | Puede tener   | Multa o penalidad (ej. por cancelación tardía) |
| other             | No        | Puede tener   | Otro tipo de pago no categorizado              |

### 11.4 Creación de Payments (No implementado)

**Estado:** Los modelos existen en el schema, pero NO hay controladores implementados para crear/gestionar Payments

---

## 12. Autenticación y Autorización

### 12.1 Sistema de Autenticación

**Fuente:** `backend/src/controllers/auth.controller.ts`

**Reglas:**
- Sistema basado en JWT (JSON Web Tokens)
- Dos tipos de tokens:
  - **Access Token**: Token de corta duración para acceder a recursos
  - **Refresh Token**: Token de larga duración para renovar el access token

### 12.2 Login

**Fuente:** `backend/src/controllers/auth.controller.ts` líneas 7-56

**Reglas:**
- Campos requeridos: `email`, `password`
- El usuario debe existir y estar activo (`isActive: true`)
- La contraseña se verifica con bcrypt
- Si las credenciales son válidas, se generan ambos tokens
- Los tokens incluyen: `id`, `email`, `role`

### 12.3 Refresh Token

**Fuente:** `backend/src/controllers/auth.controller.ts` líneas 58-96

**Reglas:**
- Permite renovar el access token sin volver a ingresar credenciales
- Se debe proporcionar un `refreshToken` válido
- Se verifica que el usuario siga activo
- Se generan nuevos access token y refresh token

### 12.4 Middleware de Autenticación

**Fuente:** `backend/src/middlewares/auth.ts` líneas 5-26

**Reglas:**
- Todas las rutas protegidas requieren un token en el header `Authorization`
- Formato: `Bearer <token>`
- Si no hay token o es inválido: Error 401 (Unauthorized)
- Si el token es válido, se decodifica y se almacena en `req.user`

### 12.5 Middleware de Autorización

**Fuente:** `backend/src/middlewares/auth.ts` líneas 28-42

**Reglas:**
- Permite restringir endpoints a roles específicos
- Se usa como: `authorize('admin', 'nurse')`
- Si el usuario no tiene uno de los roles permitidos: Error 403 (Forbidden)

### 12.6 Permisos por Endpoint

#### Usuarios (Users)
**Fuente:** `backend/src/routes/users.routes.ts`

| Método | Endpoint              | Roles permitidos | Descripción                  |
|--------|-----------------------|------------------|------------------------------|
| GET    | /api/users            | admin            | Listar todos los usuarios    |
| GET    | /api/users/:id        | Todos (autenticado) | Ver un usuario            |
| GET    | /api/users/:id/stats  | Todos (autenticado) | Ver estadísticas          |
| POST   | /api/users            | admin            | Crear nuevo usuario          |
| PUT    | /api/users/:id        | Todos (autenticado) | Actualizar usuario        |
| POST   | /api/users/:id/deactivate | admin        | Desactivar usuario           |
| POST   | /api/users/:id/activate   | admin        | Activar usuario              |

#### Pacientes (Patients)
**Fuente:** `backend/src/routes/patients.routes.ts`

| Método | Endpoint                | Roles permitidos     | Descripción                  |
|--------|-------------------------|----------------------|------------------------------|
| GET    | /api/patients           | Todos (autenticado)  | Listar pacientes             |
| GET    | /api/patients/:id       | Todos (autenticado)  | Ver un paciente              |
| GET    | /api/patients/:id/history | admin, nurse       | Ver historial completo       |
| POST   | /api/patients           | Todos (autenticado)  | Crear paciente               |
| PUT    | /api/patients/:id       | Todos (autenticado)  | Actualizar paciente          |
| DELETE | /api/patients/:id       | admin                | Eliminar paciente            |

#### Citas (Appointments)
**Fuente:** `backend/src/routes/appointments.routes.ts`

| Método | Endpoint                          | Roles permitidos | Descripción                     |
|--------|-----------------------------------|------------------|---------------------------------|
| GET    | /api/appointments                 | Todos (autenticado) | Listar citas (filtro automático por rol sales) |
| GET    | /api/appointments/:id             | Todos (autenticado) | Ver una cita                 |
| POST   | /api/appointments                 | admin, sales     | Crear cita                      |
| PUT    | /api/appointments/:id             | admin, sales     | Actualizar cita                 |
| DELETE | /api/appointments/:id             | admin, sales     | Cancelar cita                   |
| POST   | /api/appointments/:id/attend      | admin, nurse     | Marcar como atendida            |
| POST   | /api/appointments/:id/upload-receipt | admin, sales  | Subir comprobante de reserva    |
| POST   | /api/appointments/upload-photos   | admin, nurse     | Subir fotos de tratamiento      |

#### Sesiones (Sessions)
**Fuente:** `backend/src/routes/sessions.routes.ts`

| Método | Endpoint                                    | Roles permitidos | Descripción                  |
|--------|---------------------------------------------|------------------|------------------------------|
| GET    | /api/sessions/appointments/:id/sessions     | Todos (autenticado) | Listar sesiones de una cita |
| POST   | /api/sessions/appointments/:id/sessions     | admin, nurse     | Crear sesión                 |
| PUT    | /api/sessions/:id                           | admin, nurse     | Actualizar sesión            |
| POST   | /api/sessions/:id/upload-photos             | admin, nurse     | Subir fotos de sesión        |

#### Servicios (Services)
**Fuente:** `backend/src/routes/services.routes.ts`

| Método | Endpoint                  | Roles permitidos     | Descripción                  |
|--------|---------------------------|----------------------|------------------------------|
| GET    | /api/services             | Todos (autenticado)  | Listar servicios             |
| GET    | /api/services/active      | Todos (autenticado)  | Listar servicios activos     |
| GET    | /api/services/:id         | Todos (autenticado)  | Ver un servicio              |
| POST   | /api/services             | Todos (autenticado)  | Crear servicio (debería ser admin) |
| PUT    | /api/services/:id         | Todos (autenticado)  | Actualizar servicio (debería ser admin) |
| DELETE | /api/services/:id         | Todos (autenticado)  | Eliminar servicio (debería ser admin) |
| POST   | /api/services/:id/restore | Todos (autenticado)  | Restaurar servicio (debería ser admin) |

**NOTA:** Los endpoints de servicios deberían tener autorización `admin` para POST, PUT, DELETE, pero actualmente no la tienen implementada en las rutas.

---

## 13. Flujos de Trabajo Completos

### 13.1 Flujo: Cliente nuevo + Primera cita con adelanto

**Actores:** Usuario con rol `sales`

**Pasos:**
1. **Crear paciente** (POST /api/patients)
   - Validar DNI único
   - Guardar datos: firstName, lastName, dni, dateOfBirth, sex, etc.

2. **Crear cita con adelanto** (POST /api/appointments)
   - Proporcionar: patientId, scheduledDate, reservationAmount
   - Proporcionar array `services` con al menos un servicio
   - Sistema crea:
     - Appointment (status: reserved)
     - Order automáticamente (si no se proporciona orderId)
     - AppointmentService (vincula Appointment con Order)
     - Commission (10% del reservationAmount, status: pending)

3. **Subir comprobante de pago** (POST /api/appointments/:id/upload-receipt)
   - Guardar receiptUrl en el Appointment

**Resultado:**
- Paciente registrado
- Cita reservada
- Orden creada
- Comisión pendiente para el vendedor

### 13.2 Flujo: Atender una cita

**Actores:** Usuario con rol `nurse` o `admin`

**Pasos:**
1. **Listar citas del día** (GET /api/appointments?date=YYYY-MM-DD&status=reserved)

2. **Marcar cita como atendida** (POST /api/appointments/:id/attend)
   - Proporcionar datos del tratamiento:
     - treatmentNotes
     - weight, bodyMeasurement
     - healthNotes
     - beforePhotoUrls, afterPhotoUrls
   - Sistema actualiza:
     - Appointment.status = 'attended'
     - Appointment.attendedById = usuario actual
     - Appointment.attendedAt = fecha/hora actual
   - Sistema crea:
     - PatientRecord con todos los datos médicos

3. **Opcional: Crear sesión de tratamiento** (POST /api/sessions/appointments/:id/sessions)
   - Si se requiere registrar pago específico de la sesión

**Resultado:**
- Cita marcada como atendida
- Historial médico del paciente actualizado
- Sesión registrada (si aplica)

### 13.3 Flujo: Cliente compra paquete de sesiones

**Actores:** Usuario con rol `sales` o `admin`

**Estado:** Parcialmente implementado

**Pasos esperados:**
1. **Crear Order manualmente** (NO implementado aún)
   - Seleccionar servicio
   - Definir totalSessions, discount, finalPrice
   - Asociar a paciente

2. **Crear Invoice del Order** (NO implementado aún)
   - totalAmount = Order.finalPrice
   - status = 'pending'

3. **Registrar pago inicial** (NO implementado aún)
   - paymentType = 'invoice_payment'
   - invoiceId = Invoice.id
   - Actualizar Invoice.status según monto pagado:
     - Si pago parcial: status = 'partial'
     - Si pago completo: status = 'paid'

4. **Crear citas consumiendo el paquete** (POST /api/appointments)
   - Proporcionar orderId existente en el array `services`
   - El sistema asigna automáticamente el sessionNumber

**Resultado esperado:**
- Paquete vendido
- Invoice generada
- Pagos registrados
- Citas pueden consumir sesiones del paquete

### 13.4 Flujo: Consumir sesión de un paquete existente

**Actores:** Usuario con rol `sales` o `admin`

**Pasos:**
1. **Consultar paquetes del paciente** (GET /api/patients/:id)
   - Ver los Orders existentes con sesiones disponibles

2. **Crear cita usando el Order** (POST /api/appointments)
   - Proporcionar en el array `services`:
     ```json
     {
       "serviceId": "uuid-del-servicio",
       "orderId": "uuid-del-paquete-existente",
       "sessionNumber": 2  // Opcional, se calcula automáticamente
     }
     ```
   - Sistema crea:
     - Appointment
     - AppointmentService vinculando a la sesión del Order

3. **Atender la cita** (ver flujo 13.2)

**Resultado:**
- Cita creada usando sesión del paquete
- sessionNumber asignado
- Sesión consumida del Order

### 13.5 Flujo: Registrar historial médico completo

**Actores:** Usuario con rol `nurse` o `admin`

**Pasos:**
1. **Subir fotos antes del tratamiento** (POST /api/appointments/upload-photos)
   - Subir múltiples fotos (máximo 10)
   - Obtener URLs

2. **Atender la cita con datos completos** (POST /api/appointments/:id/attend)
   - Proporcionar:
     - weight, bodyMeasurement (JSON)
     - healthNotes, treatmentNotes
     - beforePhotoUrls (array de URLs)

3. **Durante/después del tratamiento: subir fotos después** (POST /api/sessions/:id/upload-photos)
   - type = 'after'
   - Se agregan a PatientRecord.afterPhotoUrls

4. **Ver historial completo del paciente** (GET /api/patients/:id/history)

**Resultado:**
- Historial médico completo con fotos antes/después
- Evolución del paciente documentada
- Medidas y peso registrados

---

## 14. Validaciones y Restricciones

### 14.1 Restricciones de Base de Datos

**Fuente:** `backend/prisma/schema.prisma`

#### Campos Únicos
- `User.email` (@unique)
- `Patient.dni` (@unique)
- `Invoice.orderId` (@unique)

#### Campos Requeridos (NOT NULL)
**User:**
- email, passwordHash, firstName, lastName, role

**Patient:**
- firstName, lastName, dni, dateOfBirth, sex, createdById

**Service:**
- name, basePrice, defaultSessions, isActive

**Order:**
- patientId, serviceId, totalSessions, originalPrice, discount, finalPrice, createdById

**Appointment:**
- patientId, scheduledDate, durationMinutes, status, createdById

**TreatmentSession:**
- appointmentId, sessionNumber, totalSessions, amountPaid, paymentMethod, performed

**PatientRecord:**
- patientId, appointmentId, createdById

**Commission:**
- salesPersonId, appointmentId, commissionRate, commissionAmount, status

**AppointmentService:**
- appointmentId, orderId

**Invoice:**
- orderId, patientId, totalAmount, status

**Payment:**
- patientId, amountPaid, paymentMethod, paymentType, createdById

### 14.2 Relaciones en Cascada (onDelete)

| Modelo            | Relación          | onDelete  | Descripción                                    |
|-------------------|-------------------|-----------|------------------------------------------------|
| Appointment       | AppointmentService| CASCADE   | Al borrar cita, se borran sus servicios        |
| Order             | Patient           | RESTRICT  | No se puede borrar paciente con órdenes        |
| Order             | Service           | RESTRICT  | No se puede borrar servicio con órdenes        |
| Invoice           | Order             | RESTRICT  | No se puede borrar orden con factura           |
| Payment           | Invoice           | SET NULL  | Si se borra factura, pago queda sin invoice    |
| Payment           | Appointment       | SET NULL  | Si se borra cita, pago queda sin appointment   |

### 14.3 Valores por Defecto

| Modelo            | Campo             | Valor por defecto |
|-------------------|-------------------|-------------------|
| User              | isActive          | true              |
| Service           | defaultSessions   | 1                 |
| Service           | isActive          | true              |
| Order             | completedSessions | 0                 |
| Order             | discount          | 0                 |
| Appointment       | durationMinutes   | 60                |
| Appointment       | status            | reserved          |
| TreatmentSession  | performed         | false             |
| Commission        | status            | pending           |
| Invoice           | status            | pending           |

### 14.4 Validaciones de Negocio en Código

#### Usuarios
- Email único
- Rol válido: admin, nurse, sales
- No puede desactivarse a sí mismo

#### Pacientes
- DNI único
- Campos requeridos: firstName, lastName, dni, dateOfBirth, sex

#### Servicios
- basePrice >= 0
- defaultSessions >= 1
- Nombre y precio requeridos

#### Citas
- Debe tener al menos un servicio en el array `services[]`
- Campos requeridos: patientId, scheduledDate, services
- La eliminación es soft (cambia status a 'cancelled')

#### Comisiones
- Se crean automáticamente solo si reservationAmount > 0
- Tasa fija del 10%

#### Archivos subidos
- Formatos permitidos: JPEG, JPG, PNG, WebP
- Tamaño máximo: definido en configuración
- Máximo 10 fotos por vez

### 14.5 Reglas de Paginación

**Por defecto:**
- page = 1
- limit = 10

**Se aplica en:**
- GET /api/users
- GET /api/patients
- GET /api/appointments

### 14.6 Reglas de Búsqueda y Filtros

#### Pacientes
- Búsqueda por: firstName, lastName, dni, phone, email (case insensitive)
- Filtro por: sex

#### Citas
- Filtro por: status, date, userId (solo admin)
- Filtro automático: sales solo ve sus propias citas

#### Usuarios
- Búsqueda por: firstName, lastName, email (case insensitive)
- Filtro por: role, isActive

#### Servicios
- Filtro por: isActive (por defecto true)
- Opción de incluir eliminados: includeDeleted=true

---

## 15. Análisis de Inconsistencias y Áreas de Mejora

### 15.1 Funcionalidades NO Implementadas

**CRÍTICO - Modelos sin controladores:**
1. **Orders**: Existe el modelo pero NO hay controladores para:
   - Crear Order manualmente (solo se crea automáticamente al crear cita)
   - Listar Orders
   - Actualizar Orders
   - Ver detalle de un Order

2. **Invoices**: Existe el modelo pero NO hay controladores para:
   - Crear Invoice
   - Listar Invoices
   - Actualizar status de Invoice
   - Ver detalle de una Invoice

3. **Payments**: Existe el modelo pero NO hay controladores para:
   - Registrar Pagos
   - Listar Pagos
   - Ver detalle de un Pago
   - Actualizar Invoice.status basado en pagos

### 15.2 Inconsistencias Detectadas

1. **Permisos en Servicios:**
   - Los endpoints de servicios (POST, PUT, DELETE) no tienen restricción de rol
   - Cualquier usuario autenticado puede crear/modificar/eliminar servicios
   - **Recomendación:** Agregar `authorize('admin')` en las rutas

2. **Doble sistema de sesiones:**
   - Existe `TreatmentSession` (modelo completo)
   - Existe `AppointmentService` con `sessionNumber`
   - **Pregunta:** ¿Son complementarios o redundantes?

3. **Falta actualizar completedSessions:**
   - El campo `Order.completedSessions` nunca se actualiza en el código
   - **Recomendación:** Actualizar cuando una cita se marca como atendida

4. **Falta cálculo de Invoice.status:**
   - No hay lógica para actualizar Invoice.status basado en pagos recibidos
   - **Recomendación:** Implementar trigger o función que calcule:
     - pending: 0% pagado
     - partial: >0% y <100% pagado
     - paid: 100% pagado

5. **reservationAmount vs Payment:**
   - `Appointment.reservationAmount` es solo un Decimal
   - No se crea un `Payment` con tipo `reservation` automáticamente
   - **Recomendación:** Crear Payment automáticamente al crear cita con reservationAmount

### 15.3 Validaciones Faltantes

1. **No se valida disponibilidad de horario:**
   - Se puede crear múltiples citas en el mismo horario
   - **Recomendación:** Validar conflictos de horario

2. **No se valida totalSessions vs citas creadas:**
   - Se pueden crear más citas de las sesiones disponibles en un Order
   - **Recomendación:** Validar que sessionNumber <= Order.totalSessions

3. **No se valida cantidad de fotos:**
   - Aunque el middleware permite máximo 10, no hay validación adicional

4. **No se valida monto de pago vs monto de factura:**
   - Cuando se implemente Payments, falta validar que no se pague más del total

### 15.4 Mejoras de Seguridad

1. **Filtrado de datos sensibles:**
   - El passwordHash se excluye en algunos endpoints pero no en todos
   - **Recomendación:** Crear un tipo genérico que siempre excluya passwordHash

2. **Rate limiting:**
   - No hay protección contra ataques de fuerza bruta en login
   - **Recomendación:** Implementar rate limiting

3. **Validación de ownership:**
   - Un usuario `sales` puede actualizar citas de otro usuario `sales`
   - **Recomendación:** Validar que solo pueda editar sus propias citas

### 15.5 Mejoras de UX/Negocio

1. **Notificaciones:**
   - No hay sistema de notificaciones o recordatorios
   - **Recomendación:** Implementar recordatorios de citas

2. **Auditoría:**
   - No hay logs de auditoría de cambios críticos
   - **Recomendación:** Implementar audit log

3. **Reportes:**
   - No hay endpoints para reportes de ventas, comisiones, etc.
   - **Recomendación:** Implementar módulo de reportes

4. **Calendario de disponibilidad:**
   - No hay forma de ver disponibilidad de horarios
   - **Recomendación:** Implementar endpoint de disponibilidad

---

## 16. Resumen Ejecutivo

### Estadísticas del Sistema

- **Total de modelos:** 12
- **Total de enums:** 6
- **Total de controladores:** 6
- **Total de rutas:** 6
- **Total de roles:** 3

### Modelos Implementados Completamente
1. User
2. Patient
3. Service
4. Appointment
5. TreatmentSession
6. PatientRecord
7. Commission
8. AppointmentService

### Modelos Implementados Parcialmente
1. **Order** - Modelo existe, se crea automáticamente, pero falta CRUD manual

### Modelos NO Implementados
1. **Invoice** - Solo existe el schema
2. **Payment** - Solo existe el schema

### Reglas Críticas Identificadas

1. **Order se crea automáticamente** al crear una cita sin orderId
2. **Comisión del 10%** se crea automáticamente con reservationAmount
3. **Las citas son soft deleted** (status = 'cancelled')
4. **Los servicios son soft deleted** (deletedAt)
5. **Rol sales solo ve sus propias citas** (filtro automático)
6. **AppointmentService vincula múltiples servicios a una cita**
7. **PatientRecord guarda el servicio original** si se cambió durante atención
8. **Relación 1:1 entre Order e Invoice**
9. **sessionNumber se calcula automáticamente** buscando el siguiente disponible

### Flujos Principales Soportados

1. Registro de paciente nuevo
2. Creación de cita con adelanto
3. Atención de cita con registro médico
4. Gestión de usuarios y roles
5. Gestión de servicios con soft delete
6. Subida de fotos y comprobantes
7. Historial médico completo del paciente
8. Estadísticas de comisiones por vendedor

### Flujos Pendientes de Implementar

1. Venta de paquetes (Orders + Invoices)
2. Registro de pagos
3. Actualización de estado de facturas
4. Cálculo de saldos
5. Reportes de ventas
6. Notificaciones y recordatorios

---

## Inventario

**Última actualización:** 29 de noviembre de 2026. Fuentes: decisiones de la
dueña, `backend/src/services/inventory/`, `backend/src/constants/modules.ts` y
`backend/prisma/schema.prisma`. Guía para el personal: [GUIA_INVENTARIO.md](../guias/GUIA_INVENTARIO.md).

### Decisiones de la dueña

1. **Inventario es sólo control de stock.** Vender es otro módulo
   ([Venta de productos](#venta-de-productos), desde el 3 de diciembre de
   2026), que usa el mismo catálogo y baja el stock con su propia salida
   «Venta». El precio de venta de la ficha es el que cobra ese módulo.
2. **Sin lote ni fecha de vencimiento** por producto.
3. **Devoluciones sólo al proveedor**, con motivo (por producto).
4. **Productos de venta e insumos de clínica**, cada tipo con sus categorías. La
   factura de una compra es siempre de categoría «Productos» (también cuando lo
   que llegó son insumos).
5. **Conteo de todo:** cada conteo incluye todos los productos activos; el avance
   es un borrador de cada persona; **no se puede contar más** de lo que dice el
   sistema (lo que entra va por Compras); al contar se ve el conteo anterior.
6. **Lista de compras sin cantidad sugerida:** muestra el ritmo de gasto semanal,
   que sale de la diferencia entre conteos.
7. **El stock nunca se edita a mano:** sólo cambia con compras, devoluciones al
   proveedor, conteos y ventas (y la anulación de una venta). Compras, devoluciones y conteos **no se editan ni se
   borran**. Cada pestaña mantiene su trabajo (la lista de compras no registra
   compras, el conteo no registra entradas).
8. **Lectura de facturas con IA (Google Gemini):** la clave la guarda el admin en
   Configuración → Integraciones; se envía la foto o el PDF con instrucciones y
   un esquema de respuesta; el servidor normaliza lo leído; la persona revisa
   antes de guardar; en Registrar compra las líneas leídas se proponen y la
   persona confirma cada una.
9. **Personal no técnico, muchas veces en celular:** botones grandes, textos sin
   jerga, nada que dependa de saber SQL.
10. **Sin «ya lo pedí» en la lista de compras. Sin costo por producto.** Sí listas
    en Resumen (más salida, parados, se agotan seguido). Sí bajas con motivo
    dentro del conteo, **opcionales**: por defecto todo faltante es uso normal.

### Productos

- Una ficha se crea sólo desde Registrar compra («Producto nuevo»), siempre con
  stock 0: sus unidades entran con esa misma compra. La API rechaza
  `initialStock`, `stock` e `invoiceId` al crear.
- Cada ficha tiene tipo (`retail` de venta / `supply` insumo), categoría acorde
  al tipo, presentación, foto, mínimo (`minStock`) y objetivo opcional
  (`targetStock`).
- **Alerta de stock:** `stock <= minStock`. El objetivo es sólo una referencia
  de hasta cuánto reponer; nada calcula una cantidad a partir de él.
- Cada cambio de la ficha (también mínimo, objetivo, foto y activo/inactivo)
  queda en su historial de cambios con quién y cuándo.
- Una ficha inactiva no entra en el conteo; su historial queda.

### Movimientos

- Todo cambio de stock deja un movimiento inmutable con tipo (entrada/salida),
  motivo, cantidad y el stock que quedó. `Product.stock` sólo cambia junto con su
  movimiento, en la misma transacción.
- Motivos que se generan hoy: `purchase` (compra), `supplier_return`
  (devolución al proveedor) y `adjustment` (ajuste por conteo). `initial`,
  `sale`, `internal_use` y `loss` existen sólo por datos antiguos.

### Compras

- Una compra suma stock y deja una entrada ligada a cada línea. Máximo 200
  líneas; cantidades enteras de 1 a 100 000, en **unidades** (si llegó una caja
  de 100, se registran las unidades que se van a contar).
- Puede ligar una factura de categoría Productos, de tipo Factura o Boleta, que
  no esté ligada a otra compra. Una nota de crédito o débito no suma stock: si se
  devolvió mercadería, va en Devoluciones.
- Si la factura llega después, se liga una vez a la compra registrada sin ella;
  un trigger de la base sólo deja llenar ese dato (`PURCHASE_IMMUTABLE`,
  `PURCHASE_INVOICE_ALREADY_LINKED`). Una factura ligada no cambia de categoría
  ni se elimina.
- Reintentar el mismo envío (se cortó la señal al guardar) devuelve la compra ya
  registrada en vez de duplicarla (`clientRequestId`). Igual en devoluciones y
  conteos.

### Devoluciones al proveedor

- Motivo general obligatorio (vencido, dañado, producto equivocado, defectuoso,
  otro; «otro» exige nota) y motivo por línea (el general si no se indica otro).
- Resta stock sólo si alcanza. Se anota después qué respondió el proveedor
  (repuso, nota de crédito, rechazó): la devolución queda «pendiente» hasta
  entonces.

### Conteos

- Siempre de todos los productos activos; si falta alguno no se guarda.
- Cada línea guarda lo que mostraba el sistema (`expectedStock`) y lo contado.
  Contado mayor que el sistema se rechaza. Contado menor fija el stock en lo
  contado con una salida de ajuste por la diferencia.
- Si el stock de algún producto cambió mientras se contaba (entró una compra),
  no se guarda nada: esas filas se vuelven a contar.
- **Bajas con motivo, opcionales:** de lo que faltó, la persona puede indicar
  cuántas unidades fueron baja (dañado, vencido, regalo, error de compra, otro;
  «otro» con nota, hasta 200 caracteres). No mueve stock aparte: explica parte
  del faltante y no cuenta como gasto.
- **Baja inusual:** faltante sin contar la baja con motivo de 3 o más unidades
  y (la mitad o más de lo esperado, o más del doble del promedio semanal cuando
  lo hay). El admin recibe aviso de los conteos de los últimos 3 días con alguna.
- El borrador es de cada persona (seguridad por fila en la base): lo autoguarda
  la pantalla y se borra al registrar. Otras personas ven sólo un resumen de los
  conteos en curso de hoy (nombre, cuántos lleva, hora).

### Lista de compras y ritmo de gasto

- Muestra los productos en alerta con stock, mínimo, objetivo y cuánto se gasta
  por semana; nunca una cantidad sugerida.
- El gasto de cada línea de conteo es su faltante menos la baja con motivo,
  repartido por igual entre los días desde la línea anterior de ese producto (o
  desde su primera compra). Se informa lo de los últimos 7 días y el promedio
  semanal de las últimas 4 semanas. Sin conteos no hay ritmo que mostrar.

### Quién puede qué

- Inventario y Facturas no dependen del rol sino de los privilegios de
  PostgreSQL que el admin da en Empleados → Privilegios. Cada acción (Ver
  inventario, Crear producto, Editar producto y alertas, Ver historial de
  cambios, Ver compras, Registrar compra, Ligar factura después, Ver
  devoluciones, Registrar devolución, Ver conteos, Registrar conteo; y en
  Facturas: ver, registrar, editar, eliminar) exige los pares tabla/privilegio
  de `constants/modules.ts`, más los de ver el módulo.
- Por defecto: el rol inventario maneja el stock, ventas y asistentes consultan,
  contabilidad sólo lee facturas. El admin tiene todo.
- Consecuencia conocida: editar producto, registrar compra, devolución y conteo
  comparten el permiso de modificar productos.

### Pendiente de decidir

- **Hay más unidades en el estante y no llegó mercadería** (por ejemplo, un
  conteo anterior se hizo de menos): hoy no se puede registrar el conteo con esa
  fila y no hay procedimiento acordado. Lo define la dueña.

---

## Tratamientos: cambio de paquete, conclusión con devolución y retiro de saldo

> Añadido el 1 de diciembre de 2026. Decisiones de la dueña. Código:
> `backend/src/services/packageChange.service.ts`,
> `packageAdjustment.service.ts` y `balanceWithdrawal.service.ts`.

### Principios

- **El monto lo calcula el sistema; nadie lo escribe.** Cada pantalla muestra
  un resumen en soles antes de confirmar y, si algo cambió entre el resumen y
  la confirmación, no se guarda nada.
- **Nunca se devuelve dinero directamente.** Siempre son dos pasos y dos
  registros: primero el dinero pasa a **saldo a favor** del paciente, y después,
  si se le entrega, se registra un **retiro de saldo**.
- **No se acredita saldo mientras la misma orden de pago tenga deuda.** Lo
  pagado se mira sobre la orden completa: si la orden cubre otro tratamiento,
  lo pagado lo cubre primero.
- Todo queda en el historial (`service_instance_adjustments`,
  `balance_withdrawals`), que sólo se inserta: deshacer o anular es otro
  registro.

### Antes de la primera sesión: cambiar paquete

- Desde el detalle de la cita (reservada o en atención), botón «Cambiar
  paquete» en cada tratamiento. Lo usan administración, ventas, personal médico
  y asistentes.
- Se cambia por **otro paquete activo del mismo servicio** (x3 → x1, o al
  revés).
- El paquete nuevo entra **a su precio de catálogo**. Una rebaja pactada a mano
  en el paquete anterior no se arrastra.
- Se conserva la sesión de la cita desde la que se pide. Si el paquete nuevo
  tiene menos sesiones, se quedan las más próximas, renumeradas desde la 1; las
  demás se dan de baja y su cita reservada se cancela. Una cita «no asistió»
  pierde su sesión pero sigue contando como inasistencia.
- La orden de pago se recalcula. Lo pagado por encima del nuevo total pasa a
  saldo a favor; si el paquete nuevo es más caro, sólo sube la deuda.
- Sólo es posible mientras el paquete no tenga ninguna sesión realizada ni
  comisión, y no haya otra cita en atención con él.

### Después de la primera sesión: concluir el tratamiento

- No existe «pasar a un paquete más chico» una vez empezado: el paciente sigue
  con su paquete y, cuando decide parar, el tratamiento se **concluye** desde su
  ficha (o se **cancela**, si no se hizo ninguna sesión).
- Las sesiones realizadas se cobran al **precio de sesión suelta** (sin el
  descuento del paquete). Ese precio es el del **servicio** en el catálogo el
  día de la venta («Precio por sesión sin descuento», §3.1); cambiarlo después
  no cambia los paquetes ya vendidos.

  ```
  valor consumido = sesiones realizadas × precio de sesión suelta
  precio nuevo    = el menor entre el precio actual y el valor consumido
  a saldo         = lo pagado neto de la orden − el nuevo total de la orden, si es positivo
  ```

- El precio nunca sube y el paciente nunca termina debiendo más.

  | x3 de S/ 400, sesión suelta S/ 180 | Resultado |
  |---|---|
  | Pagado, 2 sesiones hechas | Precio S/ 360, **S/ 40 a saldo** |
  | Vendido con descuento a S/ 360, 2 hechas | Devolución S/ 0 |
  | Pagó S/ 300, 2 hechas | Devolución S/ 0; la deuda baja de 100 a 60 |
  | Pagado, ninguna hecha | **S/ 400 a saldo**; la orden se cancela sin anular sus pagos |
  | x6 de S/ 900 (sesión suelta S/ 200), 5 hechas | Devolución S/ 0 |

- Motivo obligatorio, de lista: el paciente no desea continuar, reacción al
  tratamiento, mudanza o viaje, otro (con nota).
- Las sesiones que quedaban agendadas se dan de baja y la cita reservada que
  queda vacía se cancela. Una cita en atención con ese tratamiento impide
  concluir hasta que termine.
- Un tratamiento concluido no recibe más sesiones, su precio ya no se edita y
  los pagos de su orden ya no se pueden anular si hubo devolución.
- Si no tenía orden de pago, lo ya realizado sigue pendiente de cobro al precio
  que dejó la conclusión.
- La comisión del vendedor no cambia (§9.2).
- **Deshacer una conclusión:** sólo administración, con motivo. El tratamiento
  vuelve a su precio y a estar activo, y el saldo acreditado se descuenta; si el
  paciente ya lo usó o lo retiró, no se puede deshacer. No devuelve las citas
  canceladas: se vuelven a agendar.

### Retiro de saldo a favor («Devolver dinero al paciente»)

- Lo registran **administración y personal médico**. Asistentes y ventas no.
- Se puede retirar **todo** el saldo a favor, venga de una devolución, de una
  reserva o de un abono.
- Se entrega en efectivo, Yape, Plin o transferencia (nunca a tarjeta), con una
  **nota obligatoria**: a quién se entregó y la referencia.
- No se puede retirar más que el saldo disponible.
- **Anular un retiro:** sólo administración, con motivo. El dinero vuelve al
  saldo y el retiro queda registrado como anulado.
- **Caja de hoy** (panel de administración): Cobrado, Retiros de saldo y Neto.
  Por método se muestran cobrado y retirado por separado, sin restar, y cada
  retiro con quién lo registró.
- «Cobrado» no cambia con una devolución a saldo (el dinero sigue en la
  clínica); la caja baja sólo con el retiro, en su fecha.

### Pagos de una orden

- No se acepta un pago por encima de lo que falta de la orden. Si el paciente
  deja dinero de más, se registra con «Agregar saldo».
- **Un pago mal registrado no se borra ni se edita: se anula.** Sólo
  administración y **con motivo obligatorio**. Queda en el historial como
  anulado, con quién lo anuló, cuándo y por qué, y la orden vuelve a deber ese
  monto. Se hace desde **Pagos** o desde el detalle de la orden de pago («Anular
  pago» junto a cada pago).
- No se puede anular un abono de saldo o una reserva cuyo saldo ya se usó, ni un
  pago de una orden que ya devolvió dinero a saldo (primero se deshace eso).
- **Corregir pago** (detalle de la orden, sólo administración): cuando el monto
  o el método estaban mal, anula el pago equivocado y registra el correcto en un
  solo paso, con motivo. El pago corregido **conserva la fecha y los
  comprobantes del original**, para que el dinero siga contando en el día en que
  entró. Sólo para pagos de una orden que no se hicieron con saldo a favor, y el
  monto corregido no puede pasar de lo que la orden debe sin ese pago.
- **Caja de hoy** lista los «Pagos anulados hoy» (tachados, con motivo y quién):
  ya no cuentan en Cobrado. Si el pago era de otro día lo dice, porque lo
  cobrado de aquel día cambió; si fue una corrección, en su lugar quedó otro
  pago con la misma fecha.

---

## Deudas pendientes

Módulo **Deudas** del menú (sólo administración): la lista de todos los
pacientes que todavía deben, para hacer seguimiento de cobranza. La deuda sólo
se consulta: el cobro se sigue registrando en la orden de pago del paciente.
Desde la lista sí se puede ordenar la agenda de lo que se debe (registrar que
no asistió, reagendar o cancelar una cita); ninguna de esas acciones cambia la deuda.

### Qué es deuda

- Lo que falta pagar de cada **orden de pago** no cancelada (los pagos anulados
  no cuentan y lo devuelto a saldo vuelve a deberse).
- Más los **paquetes vendidos que todavía no tienen orden de pago**, a su precio
  final.
- Es la misma cuenta que «Deuda pendiente» en la ficha del paciente y que las
  cuentas por cobrar de Analíticas: los tres números coinciden.
- El **saldo a favor no se resta**: se muestra aparte, porque el sistema no lo
  aplica solo a una deuda.
- Una orden pagada de más no le resta deuda a otra orden del mismo paciente.

### Situación del paciente

| Situación | Cuándo |
|-----------|--------|
| **Sin ningún pago** | No ha pagado nada de lo que debe (tenga o no orden de pago) |
| **Pagando por partes** | Ya pagó algo de alguna de las órdenes que todavía debe |

### Lo que muestra

- Resumen de toda la clínica: total por cobrar, pacientes que deben y cuánto
  corresponde a cada situación.
- Por paciente, en una fila de tres renglones: nombre (lleva a la ficha), **de
  qué tratamientos es la deuda** (el primero y «+N más») y teléfono; cuánto debe
  y, debajo, «incluye S/ X de sesiones hechas» (sesiones hechas sin pagar); cuánto pagó
  de lo que debe; **sesiones hechas** (citas atendidas sobre el total) y, sólo si
  faltó, «No asistió N veces»; **última cita** (Asistió, No asistió, Falta registrar,
  Agendada, En atención) y la próxima; último pago y **deuda desde** («hace 12
  días» y la fecha).
- **Una sola señal por paciente**, bajo el nombre, la primera que aplique:
  «Falta registrar si asistió» (la cita ya pasó y nadie registró si el paciente
  asistió), «No asistió y sin nueva fecha» (si la sesión quedó libre
  por una cancelación dice «Sesión sin nueva fecha») o «Sesiones hechas sin pagar». Si
  aplican más, se indica «+1 más». La situación (sin ningún pago / pagando por
  partes) no se repite en la fila: queda como filtro y en el resumen.
- Al desplegarlo: DNI y teléfono; primero el bloque **«Por resolver»** con las
  citas que piden una acción y sus botones; debajo, el historial sin botones:
  cada orden de pago (total, pagado, debe) con sus tratamientos y una línea por
  cita (sesión, fecha y estado: Asistió, No asistió, Cancelada con quién y
  cuándo, Falta registrar si asistió, Agendada, En atención; «ya tiene nueva fecha» si esa
  sesión se volvió a agendar). Toda la línea abre la cita. Los contadores
  completos del tratamiento, sin ceros; la próxima cita; el saldo a favor sólo
  si tiene.
- La cita, la orden de pago y la agenda se abren **en otra pestaña**, para no
  perder el sitio en la lista. La pantalla recuerda en su dirección la búsqueda,
  el aviso, los filtros, el orden, la página y las filas abiertas: al volver con
  «Atrás» está como se dejó, en la última fila que se tocó.
- En celular cada paciente es una tarjeta de tres renglones (nombre y deuda,
  tratamientos, señal y botón «Llamar»); el resto se ve al abrirla.
- **Antigüedad:** días desde la deuda más antigua del paciente (la fecha de la
  orden de pago o, sin orden, la de la venta), en tramos de hasta 30, 31 a 60,
  61 a 90 y más de 90 días. Las órdenes no tienen fecha de vencimiento en uso,
  así que no hay «vencido».
- Búsqueda por nombre, DNI o teléfono; orden por mayor deuda, deuda más antigua,
  más tiempo sin pagar, más sesiones hechas sin pagar o próxima cita más cercana (quien
  no tiene próxima cita va al final); descarga a Excel de la lista filtrada (hojas «Pacientes», «Detalle» y «Tratamientos», esta última con una
  fila por tratamiento que se debe).

### Asistencia a las citas de lo que debe

Son hechos contados, sin porcentaje ni puntaje, y **ninguno cambia la deuda**.
Sólo se miran las citas de los tratamientos que el paciente todavía debe. «Hoy»
es el día de la clínica.

| Contador | Qué cuenta |
|----------|------------|
| **Asistió** | Citas atendidas. Es lo mismo que «sesiones hechas» |
| **No asistió** | Citas marcadas como «no asistió» |
| **Canceladas** | Citas que se cancelaron y siguen canceladas. El sistema no sabe quién pidió cancelar (el paciente o la clínica); sí guarda quién la canceló en el sistema y cuándo |
| **Falta registrar si asistió** («Falta registrar» en el detalle) | Citas de un día anterior a hoy que siguen reservadas o en atención: nadie registró si el paciente asistió. Es un pendiente de la clínica, no una falta del paciente. Una cita de hoy todavía no cuenta, aunque su hora ya haya pasado |
| **Cambios de fecha** | Veces que una sesión cambió de fecha, la haya cambiado el paciente o la clínica (ver abajo) |
| **Sesiones sin nueva fecha** | Sesiones que quedaron libres por una falta o una cancelación y que hoy no están en ninguna cita reservada, en atención ni atendida. Un tratamiento concluido no cuenta: ya no recibe sesiones |

- En cada tratamiento se cuentan sesiones. En el paciente, Asistió, No asistió,
  Canceladas y Falta registrar si asistió cuentan **citas distintas** (una cita con dos
  tratamientos cuenta una vez); Cambios de fecha y Sesiones sin nueva fecha son la suma
  de sus tratamientos.
- **Cambios de fecha** suma dos cosas:
  1. La misma sesión en más de una cita: faltó o se canceló y se le dio otra
     cita para esa sesión. Esto se conoce de siempre, también para citas
     antiguas.
  2. La misma cita movida de fecha al editarla o con «Reagendar». **Esto sólo se
     conoce desde esta versión del sistema** (2 de diciembre de 2026): antes, al
     cambiar la fecha de una cita, la fecha anterior no quedaba guardada. Los
     cambios de fecha anteriores no se pueden recuperar, así que el número puede
     ser menor que la realidad en pacientes antiguos.
- Las sesiones antiguas sin número de sesión no entran en Cambios de fecha ni en
  Sesiones sin nueva fecha.
- No se cuentan como canceladas las sesiones que se quitaron al concluir un
  tratamiento, al cambiar de paquete o al quitar un tratamiento editando la cita.
- **Las faltas no se pierden al concluir un tratamiento ni al cambiar de
  paquete.** Esas dos operaciones quitan la sesión de la cita «no asistió», pero
  la falta se sigue contando en No asistió y puede ser la última cita. Ya no
  pide nueva fecha ni entra en Cambios de fecha.
- Un cambio de paquete vuelve a numerar las sesiones. Una cancelación anterior
  al cambio se sigue contando en Canceladas, pero ya no entra en Cambios de fecha ni en
  Sesiones sin nueva fecha (su número era del paquete anterior).
- Las citas canceladas hace tiempo (cuando cancelar todavía no quitaba las
  sesiones de la cita) también cuentan en Canceladas y en Sesiones sin nueva
  fecha; de esas no se sabe quién las canceló ni cuándo.

### Sesiones hechas sin pagar

Cuánto de la deuda corresponde a **sesiones que el paciente ya recibió**. Es
informativo y siempre es parte de la deuda, nunca más que ella.

- Lo recibido de un tratamiento = sesiones hechas × precio de una sesión suelta
  (el que tenía el paquete al venderse), con tope en el precio del paquete.
- Lo pagado es de la orden de pago entera: cubre primero lo ya recibido. Sesiones hechas
  sin pagar = lo recibido de la orden menos lo pagado; si pagó más de lo que
  recibió, es cero.
- Un paquete sin orden de pago no tiene pagos: debe todo lo que ya recibió.
- Ejemplo: paquete de 4 sesiones a S/ 400, sesión suelta S/ 120, 2 sesiones
  hechas y S/ 100 pagados. Recibió S/ 240, pagó S/ 100: sesiones hechas sin pagar
  S/ 140 (de una deuda de S/ 300).

### Por resolver

Franja de avisos encima del resumen. Cada aviso es un botón que filtra la lista
y cuenta pacientes de toda la clínica; los que están en cero se muestran
apagados, no se ocultan. Pulsar el aviso activo (o «Todos») quita el filtro.

| Aviso | Paciente que… | Orden con el que empieza |
|-------|---------------|--------------------------|
| **Vienen hoy o mañana** | tiene su próxima cita hoy o mañana (día de la clínica); una cita de hoy cuya hora ya pasó sigue contando mientras esté agendada o en atención | Próxima cita más cercana |
| **Falta registrar si asistieron** | tiene una cita que ya pasó y en la que nadie registró si asistió | Mayor deuda |
| **No asistieron y no tienen nueva fecha** | no asistió a una sesión, esa sesión no tiene nueva fecha y el tratamiento no está concluido | Mayor deuda |
| **Sesiones hechas sin pagar** (con el monto) | ya recibió sesiones que no ha pagado | Más sesiones hechas sin pagar primero |
| **Sin próxima cita** | no tiene ninguna cita agendada de hoy en adelante | Mayor deuda |

- Con «Falta registrar si asistieron» y «No asistieron y no tienen nueva fecha» las filas de
  la página se abren solas, porque el detalle empieza en «Por resolver».
- Si todos están en cero: «Nada por resolver.»
- Cuando un aviso no tiene a nadie, la lista lo dice con sus palabras («Todas las citas pasadas ya tienen registrado si asistieron. Todo al día.») en vez de un mensaje genérico.

### Acciones desde la lista

Aparecen en el bloque «Por resolver» del detalle, sólo donde hay algo por hacer
(una línea por cita), y cada una pide confirmación en una ventana corta: los
datos de la cita, una frase con lo que va a pasar y hasta tres avisos. El botón
para salir siempre dice «Volver». **Ninguna cobra, perdona ni cambia la deuda.**

Después de actuar la lista se vuelve a cargar sin perder el sitio y en la fila
queda una línea verde («Listo: se registró que no asistió», «Listo: reagendada para
el 9 dic, 4:00 p. m.», «Listo: cita cancelada»). Si el paciente dejó de cumplir
el aviso activo, su fila se queda atenuada y sin botones hasta cambiar de
página, de aviso o recargar. Si la cita ya fue cambiada por otra persona, la
ventana lo dice y ofrece «Cerrar y actualizar».

| Dónde | Acciones |
|-------|----------|
| Cita pasada en la que falta registrar si asistió | «No asistió», «Reagendar», «Cancelar cita» |
| «No asistió» sin nueva fecha | «Reagendar» |

- **No asistió:** queda registrado que el paciente no asistió y a esa sesión
  se le podrá dar nueva fecha. Si el paciente sí asistió, no se registra aquí:
  se abre la cita y se registra la atención (es lo que genera la comisión y el
  registro médico).
- **Reagendar** (administración, personal médico y ventas; motivo opcional):
  - Cita **reservada**: la misma cita pasa a la nueva fecha y el cambio queda en
    el historial de la cita.
  - Cita **«no asistió»**: se crea una **cita nueva** para la misma sesión de los
    tratamientos que todavía no tienen otra fecha. La anterior queda como «no
    asistió»: **la falta sigue contando**. Si faltó dos veces a la misma sesión,
    se reagenda desde la última falta.
  - Si la cita a la que faltó tenía varios tratamientos y alguno ya tiene otra
    cita (o ya se concluyó), ese no pasa a la cita nueva: sólo pasan los que
    siguen sin fecha.
  - No se puede: una cita en atención, atendida o cancelada (para una cancelada
    se crea una cita nueva); una falta en la que **todas** sus sesiones ya están
    agendadas o hechas en otra cita, o son de tratamientos concluidos.
  - Si otra persona cambió la cita (su estado o su fecha) mientras la lista
    estaba abierta, la acción se rechaza con «La cita ya fue cambiada por otra
    persona. Actualice la lista y revise cómo quedó.» y no se cambia nada. Lo
    mismo al registrar «No asistió» o cancelar.
  - La fecha tiene que ser futura. El sistema **no revisa si el horario está
    libre** ni avisa al paciente.
  - No se vende nada ni se toca dinero: ni orden de pago, ni pagos, ni comisión.
  - Si el paciente tiene sesiones hechas sin pagar, la ventana lo avisa antes de darle
    nueva fecha; no lo impide.
- **Cancelar cita** (motivo obligatorio en la ventana): se cancela la cita
  completa, con todos sus tratamientos; sus sesiones salen de la agenda y sus
  números quedan libres. Cancelar **no cuenta como falta**: si el paciente
  simplemente no vino, se usa «No asistió».
  - **La deuda no cambia y el paciente sigue en la lista.**
  - Único cambio posible: si era la única cita de un tratamiento, ese tratamiento
    no está concluido ni tuvo cambios de paquete, y su orden de pago no tiene
    ningún pago registrado (ni anulado), el tratamiento sale de la orden y queda
    **«Sin orden de pago»**, debiéndose al mismo precio. Para cobrarlo hay que
    generar la orden otra vez, y «deuda desde» pasa a ser la fecha de la venta.
    Si la orden no tenía otro tratamiento, queda cancelada.
  - En cualquier otro caso (el tratamiento tiene otra cita, o la orden ya tiene
    un pago) la orden y su deuda quedan exactamente igual.
  - Los pagos no se tocan. Una reserva pagada queda como saldo a favor; no se
    devuelve sola.
  - No se deshace del todo: una cita cancelada que se reactiva vuelve sin
    tratamientos.
  - Una cita «no asistió» no se cancela desde aquí.
  - Si la cita ya pasó, la ventana ofrece «Marcar No asistió en su lugar».
- Una **cancelación sin nueva fecha** no tiene botón: se agenda una cita nueva
  para esa sesión desde Citas.

### Historial de la cita

Desde esta versión cada cambio de fecha y cada cambio de estado de una cita
(reservada, en atención, atendida, no asistió, cancelada) queda guardado con
quién lo hizo, cuándo y, si se escribió, el motivo. También cuando la cita se
cancela sola porque se concluyó su tratamiento o se cambió de paquete y quedó
sin tratamientos (el motivo dice cuál de las dos). No se edita ni se borra. Es
lo que permite contar «Cambios de fecha»; de los cambios anteriores no hay registro.

### Pendiente de decidir

- Si ventas debe ver el módulo (todos los pacientes o sólo los que vendió).
- Recordatorios por WhatsApp y compromisos de pago con fecha.
- Si al reagendar se debe revisar que el horario esté libre.
- Dónde mostrar el historial de cambios de una cita (hoy sólo se guarda y se
  usa para contar «Cambios de fecha»).

---

### Marcar como pagado (regla del dueño, 7 de diciembre de 2026)

Sólo administración. En **Deudas** cada paciente tiene una casilla; con uno o
varios elegidos aparece **Marcar como pagado**, que registra de una vez el pago
completo de todo lo que deben.

- Se confirma dos veces: primero se revisa a quiénes y cuánto (y se elige el
  método: efectivo, tarjeta, transferencia, Yape o Plin), después hay que marcar
  una casilla de «revisé la lista» antes de guardar.
- Son **pagos normales** con fecha de hoy: entran en la caja del día, en Pagos y
  en Analíticas, y liberan las comisiones como cualquier pago. Su nota empieza
  con «Marcado como pagado desde Deudas».
- Todo o nada: si mientras se confirmaba cambió lo que debían, no se guarda nada
  y se vuelve a revisar. Máximo 200 pacientes por vez.
- Un tratamiento sin orden de pago recibe una orden para poder registrar el pago.
- Para corregir un error, cada pago se anula desde Pagos (uno por uno).
- El filtro **No vienen desde** (hace 2, 3, 4, 6 meses, 1 año o un rango de
  fechas de la última visita; el mismo de Leads) facilita elegir a los clientes
  antiguos, pero no restringe: se puede marcar a cualquier paciente con deuda.
- En **Leads** se puede filtrar «Con deuda pendiente» / «Sin deuda pendiente» y
  cada paciente muestra cuánto debe.

## Venta de productos

**Última actualización:** 3 de diciembre de 2026. Fuentes: decisiones de la
dueña, `backend/src/services/productSales/productSales.service.ts`,
`backend/src/constants/modules.ts` (módulo `productSales`) y la migración
`20261203040000_product_sales`.

### Decisiones de la dueña

1. **Aparte de los servicios.** Una venta de productos no es un paquete, no usa
   órdenes de pago, pagos (`payments`), saldo a favor ni la tabla de comisiones
   de tratamientos. Tiene sus propias tablas: `product_sales`,
   `product_sale_items`, `product_sale_payments`, `product_sale_commissions`.
2. **Sin fiado.** La venta se cobra completa en el momento, con uno o varios
   métodos (efectivo, tarjeta, transferencia, Yape, Plin). Lo pagado debe ser
   exactamente el total. Nunca con saldo a favor. Por eso las ventas no aparecen
   en Deudas.
3. **Sin descuentos.** El precio es siempre el de la ficha del producto
   (`salePrice`) en ese momento; el servidor lo lee de la base e ignora
   cualquier precio de la pantalla. Cada línea guarda una copia del precio.
4. **Sin comprobante.** No se emite boleta ni ticket; la venta queda como
   registro interno con un número (V-000123).
5. **Comisión: S/ 5 por unidad vendida** (3 cremas = S/ 15), para quien vendió.
   El monto es configurable (Configuración, `product_sale_commission_per_unit`)
   y cada comisión guarda el monto con que nació. En 0 no se crea comisión.
6. **Vende el personal de cabina** (administración, médico, asistente). Ventas
   no tiene acceso. Administración puede registrar una venta a nombre de otra
   persona de cabina (ella gana la comisión).

### Reglas

- Sólo se venden productos de tipo «de venta» (`retail`), activos y con precio.
  Los insumos de clínica nunca.
- No se vende más de lo que hay: los productos se bloquean al vender
  (`FOR UPDATE`, en orden), así que dos ventas a la vez no venden la última
  unidad dos veces. Si no alcanza, responde 409 con la lista de lo que falta y
  no se guarda nada.
- Cada línea deja una salida de inventario «Venta» ligada a la línea. Las
  alertas de stock, la lista de compras, el ritmo de gasto (Lista de compras) y
  la rotación (Resumen) ya cuentan las ventas.
- Un reintento con el mismo `clientRequestId` no vende dos veces (devuelve la
  venta registrada; si cambió el contenido, 409).
- **No se edita ni se borra** (triggers en la base). Un error se corrige
  **anulando** la venta (por defecto sólo administración, con motivo): vuelve el
  stock con una entrada «Venta anulada» ligada a la misma línea y la comisión
  pendiente se cancela (`system_cancel_reason = 'sale_voided'`). Si la comisión
  ya se aprobó o se pagó, no se anula: primero hay que rechazarla.
- Comisión: pendiente → aprobada → pagada, o rechazada; aprobar, pagar y
  rechazar es sólo de administración. Cada persona ve sólo las suyas.
- Caja de hoy (panel de administración): las ventas de productos se muestran en
  un bloque aparte de lo cobrado por tratamientos, por método; el total de la
  caja suma ambos. Las ventas anuladas hoy se listan y no suman.
- Conteos: si se vende un producto mientras se cuenta, su stock cambió y el
  conteo pide volver a contar sólo ese producto (el mismo aviso de siempre).

### Privilegios (Empleados → Privilegios de BD)

Módulo `productSales`: `view` (ver ventas y las comisiones propias), `sell`
(vender: inserta venta, líneas, pagos y comisión; `SELECT/UPDATE` en
`products`; `SELECT/INSERT` en `inventory_movements`) y `void` (anular:
`UPDATE` en `product_sales` y `product_sale_commissions`). Por defecto
`app_medical_staff` y `app_assistant` ven y venden; nadie fuera de
administración anula. Darle `products` `SELECT` al médico hace que también vea
Inventario en sólo lectura.

### Pendiente

- Devolución de un producto por el cliente (hoy sólo se anula la venta entera).
- Costo de compra por producto para calcular el margen.
- Reportes de ventas por producto y vendedor, y su Excel.

---

**Fin del documento de Reglas de Negocio**
