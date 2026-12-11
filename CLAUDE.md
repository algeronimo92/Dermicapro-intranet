# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

DermicaPro is a full-stack clinic management system for a dermatology/aesthetics clinic in Trujillo, Peru. It handles patients, appointments, medical records, treatment sessions, payment orders, payments, and sales commissions.

**Tech Stack:**
- Backend: Node.js + TypeScript, Express, Prisma ORM, PostgreSQL
- Frontend: React 18 + TypeScript, React Router v6, Vite
- Deployment: Docker + Docker Compose (development & production configurations)
- Authentication: JWT (access + refresh tokens)

## Quick Start Commands

### Docker Development (Recommended)

The project runs fully containerized with Docker Compose. All commands use the Makefile:

```bash
# Initialize project (first time setup)
make init

# Start all services (dev mode)
make up

# View logs
make logs              # All services
make logs-backend      # Backend only
make logs-frontend     # Frontend only
make logs-db          # Database only

# Database operations
make migrate          # Run Prisma migrations
make migrate-create name=migration_name  # Create new migration
make seed            # Seed database with test data
make studio          # Open Prisma Studio (database GUI on port 5555)

# Service management
make restart         # Restart all services
make down           # Stop all services
make ps             # View service status

# Access service shells
make shell-backend   # Enter backend container shell
make shell-frontend  # Enter frontend container shell
make shell-db       # Enter PostgreSQL shell

# Rebuild
make build          # Build images
make build-no-cache # Build without cache

# Database backup/restore
make backup-db                    # Create backup
make restore-db file=backup.sql  # Restore from backup

# Cleanup (DANGEROUS)
make clean      # Remove containers and volumes
make clean-all  # Remove everything including images
```

**Service URLs (Development):**
- Frontend: http://localhost:5173
- Backend API: http://localhost:5000
- Prisma Studio: http://localhost:5555 (after `make studio`)
- PostgreSQL: localhost:5432

### Production Deployment

Production is deployed by CI on every push to `main`: it runs
`scripts/deploy-prod.sh` on the VPS (blue/green, no downtime). Files:
- `docker-compose.prod-app.yml` - backend + frontend of one color
  (`COLOR=blue|green`, project `dermicapro-<color>`, containers
  `dermicapro-backend-<color>` / `dermicapro-frontend-<color>`)
- `docker-compose.prod-db.yml` - the permanent database (`dermicapro-db-prod`)
- `traefik/` - the reverse proxy with Let's Encrypt; the route for the domain is
  written by `deploy-prod.sh` to `traefik/dynamic/production.yml` (not in git,
  `priority: 1000`). No container may claim the domain with Traefik labels
- `docker-compose.observability.yml` - monitoring stack (see OBSERVABILIDAD.md)

Never start or delete projects from Hostinger's Docker Manager: deleting one
removes `/docker/dermicapro-intranet` (the repo, `.env` and Traefik route).

### Local Development (Without Docker)

If you need to run services locally without Docker:

```bash
# Backend
cd backend
npm install
npm run prisma:generate
npm run prisma:migrate
npm run prisma:seed
npm run dev    # Runs on port 5000

# Frontend
cd frontend
npm install
npm run dev    # Runs on port 5173

# Tests
npm test
npm run test:coverage
```

## Architecture

### Backend Architecture

**Layered Architecture Pattern:**
```
routes → controllers → services → repositories → prisma
```

**Key Directories:**
- `src/routes/` - API route definitions with authorization middleware
- `src/controllers/` - Request handlers, validation, response formatting
- `src/services/` - Business logic layer (analytics, dashboard, invoicing, roles/permissions)
- `src/repositories/` - Data access layer (rarely used, mostly direct Prisma)
- `src/middlewares/` - Auth, authorization, file upload, error handling
- `src/validators/` - Request validation schemas
- `src/utils/` - JWT utilities, helpers
- `src/types/` - TypeScript type definitions
- `src/mappers/` - Data transformation utilities
- `prisma/` - Database schema and migrations

**Service Layer Pattern:**
The backend uses a service layer for complex business logic:
- `services/analytics/` - Sales analytics, customer analytics, financial analytics (5 specialized services)
- `services/dashboard/` - Dashboard metrics aggregation
- `services/paymentOrder.service.ts` + `paymentOrder.factory.ts` - PaymentOrder generation
- `services/commission.service.ts` - Commission calculation
- `services/business-metrics.service.ts` - Business gauges exposed on `/metrics`

### Frontend Architecture

**Component-Based Architecture:**
```
App.tsx (routing) → Pages → Components
         ↓
    Contexts (state management)
         ↓
    Services (API calls)
```

**Key Directories:**
- `src/pages/` - Page components (Patients, Appointments, Services, Analytics, etc.)
- `src/components/` - Reusable UI components (Calendar, forms, modals)
- `src/contexts/` - React Context API for state (AuthContext, ThemeContext)
- `src/services/` - API service functions (axios wrappers)
- `src/hooks/` - Custom React hooks
- `src/utils/` - Date formatting, currency formatting, timezone utilities
- `src/styles/` - CSS stylesheets including design tokens

**State Management:**
- Uses React Context API (not Redux)
- `AuthContext` - User authentication state, JWT token management
- `ThemeContext` - Dark/Light mode toggle

### Database Schema (Prisma)

**Core Models** (as defined in `prisma/schema.prisma`):
- `Role` - Roles with permissions (RBAC)
- `User` - System users with roles (admin, medical_staff, assistant, sales)
- `Patient` - Customer records with DNI (Peruvian ID). CRM imports can omit date of birth and sex
- `Service` - Treatment services (HIFU, laser, etc.). `unitPrice` is the price of one loose session without package discount ("Precio por sesión sin descuento" in the service form): it belongs to the service, one value for all its packages; required by the API (`parseServiceUnitPrice`), nullable in the DB only for a service that has none yet (it accepts no packages until it is filled). A service has **no commission** (the `commission*` columns are obsolete and unused: kept only because the deploy is blue-green and the previous version still reads them; `services.controller.ts` leaves them out of the responses with `omit`; a later deploy drops them)
- `ServicePackage` - Purchasable variants of a `Service`: its own `price`, number of sessions and **its own commission** (`commissionType` `percentage` with `commissionRate`, or `fixed` with `commissionFixedAmount`; required and complete, 0 = pays no commission; never inherited from the service: `parsePackageCommission` in `services/commission.service.ts`). That commission is the **sales** table; a package has two more with the same shape for cabin staff (`cabinChangeCommission*`, `cabinSaleCommission*`; optional in the API, `parseCabinCommissions`; no type = pays nothing): see "Commission tables by role". A package cannot cost more than its loose sessions: `price <= sessions * Service.unitPrice`, also the 1-session one, which may cost less than the loose session but never more (API `services/servicePackagePricing.ts` `resolvePackagePricing`). `ServicePackage.unitPrice` is only a copy of `Service.unitPrice` kept by the API so the DB CHECK `service_packages_unit_price_covers_price` can still compare (a CHECK cannot look at another table): saving the service copies it to its non-deleted packages (rejected with the package's name if one would no longer fit, `assertPackagesFitUnitPrice`), and restoring a deleted package re-syncs and re-checks it. Service and package writes take turns with `lockServiceCatalog`. `unitPrice` sent in a package request is ignored
- `ServiceInstance` - A package sold to a patient; tracks `totalSessions` vs `completedSessions`. `unitSessionPrice` is a snapshot of the catalog's price per loose session (the service's, read from the package's copy) taken when it is sold (`soldPackageSnapshot`, source `sale`; packages sold before the column got the catalog value, source `backfill`). Changing the catalog later does not change it
- `ServiceInstanceAdjustment` - Insert-only history of what happened to a sold package after the sale (`kind`: `package_change`, `early_conclusion`, `conclusion_reversal`), with before/after of package and payment order and the balance credited. Written by concluding a treatment and undoing it (`services/packageAdjustment.service.ts`) and by changing the package before the first session (`services/packageChange.service.ts`)
- `BalanceWithdrawal` - Money handed back to the patient against their account balance (cash, transfer, yape, plin; never a `Payment`). Voiding is `voided*` fields. Written by `services/balanceWithdrawal.service.ts` (see "Balance withdrawals"). `services/patientBalance.service.ts` `adjustPatientBalance(tx, patientId, delta)` is the helper new balance movements must use (locks the patient row, 409 if the balance is not enough)
- `GoldenOffer` / `GoldenOfferItem` / `GoldenOfferSale` - A golden offer is a set of packages of different services sold together, one of them a gift (owner's rules: `docs/negocio/ESPECIFICACION_COMISIONES_Y_GOLDEN_OFFER.md`). Catalog: `GET /golden-offers` (staff; `?includeInactive=true` admin), `POST/PUT/DELETE` admin only; screen: Servicios → «Golden offers» (`GoldenOffersPanel`, `GoldenOfferFormModal`). It is sold only by cabin staff (admin, medical_staff, assistant) with the appointment `in_progress`, through `PUT /appointments/:id` `sessionOperations.goldenOffer` `{ goldenOfferId, reservationAmount, reservationPaymentMethod, scheduleToday }` (`services/goldenOffer.service.ts` `sellGoldenOffer`; an assistant may send only `goldenOffer` and one `toDelete`, see `appointmentPermissions.ts`): it charges the reservation (an `account_credit` payment ≥ `minReservation`, never a `reservation` one: an appointment admits a single live reservation and usually already has it; becomes balance), writes the insert-only sale and creates one `ServiceInstance` per item (`saleOrigin` `upsell`, `goldenOfferSaleId`, `isGift`; the gift at 0 with its list price as `originalPrice`). With `scheduleToday` the paid items get session 1 in this appointment; the rest stay pending. Commission: `commissionTotal` minus what the booker earns for the interest it replaced goes to the cabin seller when the first session of the paid package is attended (`goldenOfferCabinCommission`); a gift never commissions; a voided reservation pays nothing. Concluding the paid package while a gift of the same sale already has attended sessions charges that gift at list price (`giftCharges` in `packageAdjustment.service.ts`, undone by the reversal); a gift is concluded only with reason `gift_declined`, and the paid package cannot be concluded while a gift of its sale is still pending and not done (blocker). An offer has exactly one charged item; one sale per appointment; offer packages are never physically deleted by Editar cita
- `Appointment` - Scheduled visits (can have multiple sessions)
- `AppointmentAttendee` - Staff assigned to an appointment
- `AppointmentNote` - Notes attached to appointments
- `AppointmentChange` - Insert-only history of an appointment (`appointment_changes`): `kind` is `rescheduled` (with `fromDate`/`toDate`) or `status_changed` (with `fromStatus`/`toStatus`), optional `reason` (max 500), author and date. Written in the same transaction by `updateAppointment` (only when the date or the status really changes; optional body field `changeReason`), `deleteAppointment`, `markAsAttended`, the reschedule endpoint, and concluding a treatment or changing the package when they cancel a `reserved` appointment left empty (`cancelEmptiedAppointments`, reason «Tratamiento concluido» / «Cambio de paquete») (`services/appointmentChanges.service.ts`). Rescheduling a `no_show` appointment creates a new appointment: the row lives on the new one and `replacedAppointmentId` points to the missed one. No data before the table existed. Whoever can INSERT/UPDATE `appointments` needs SELECT+INSERT here (the migration grants it; a role given UPDATE on `appointments` later from Privilegios must also get this table)
- `AppointmentInterest` - What the appointment was booked for ("servicio de interés", `appointment_interests`): one row per treatment with its own copy of service, package, price and seller, because the sold package may stop existing (`serviceInstanceId` becomes null when it is replaced in the cabin). Written when the appointment is created or a missed one is rescheduled (`addAppointmentInterests`), and corrected in Editar cita only by a "booking edit" (`isBookingEdit` in `services/appointmentInterest.service.ts`: the person who booked it, or an admin while it is still `reserved`). Appointments older than the table were backfilled with what they had (`source = 'backfill'`); `20261202030000_reconcile_appointment_interests` filled the ones left out (created by the old backend during the blue-green window, and cancelled ones, from the sessions removed by «Cita cancelada»). Whoever can INSERT/UPDATE `appointments` has SELECT+INSERT+DELETE here (the migration grants it)
- `Session` - Links an appointment to a `ServiceInstance` and its `sessionNumber`
- `PatientRecord` - Medical history, photos, measurements
- `PaymentOrder` - Bills covering one or more `ServiceInstance`s
- `Payment` - Payment records with various types
- `Commission` - Sales commissions
- `SystemSetting` - Key/value configuration
- `Product` - What the clinic keeps in stock: `kind` is `retail` (dermocosmetics for sale) or `supply` (clinic supplies: gloves, syringes...), each kind with its own categories (`categoryFitsKind`). Has photo, optional sale price (what «Ventas de productos» charges; a `retail` product without it cannot be sold), `stock`, `minStock` (stock alert: `stock <= minStock`) and optional `targetStock` (reference of how far to restock; nothing computes a suggested quantity from it). A product is created only from Registrar compra ("Producto nuevo", same `POST /inventory/products`), always with stock 0 (the API rejects `initialStock`/`stock`/`invoiceId`); the purchase adds its units. Productos only lists and edits
- `InventoryMovement` - Immutable stock history (in/out + reason); `Product.stock` only changes together with a movement. No manual in/out: stock changes only through purchases, supplier returns, stock counts and product sales (`sale` out / `sale_void` in, linked through `productSaleItemId`)
- `ProductSale` / `ProductSaleItem` / `ProductSalePayment` / `ProductSaleCommission` - Product sales, a module apart from services (never `Payment`, `PaymentOrder`, balance or `Commission`; owner's rules 2026-12-03, `docs/negocio/REGLAS_DE_NEGOCIO.md` «Venta de productos»). `services/productSales/productSales.service.ts` `sellProducts`: only active `retail` products with `salePrice`, always at the catalog price (no discounts: a price/discount in the request is 400), products locked `FOR UPDATE` in id order (409 `shortages` if stock is short), paid in full at once with one or more methods (cash, card, transfer, yape, plin; never `account_credit`; payments must add up exactly to the total), no receipt. Each line leaves a `sale` movement and a commission of `quantity × product_sale_commission_per_unit` (system setting, default S/ 5, copied on the row; 0 = no row) for the seller (who registers; admin may pick another active cabin user). Correlative `saleNumber` (`V-000123`), `clientRequestId` replay like purchases. Never edited or deleted (triggers): `voidProductSale` (`POST /product-sales/:id/void`, reason required) returns the stock with `sale_void` movements and cancels pending commissions (`system_cancel_reason = 'sale_voided'`); an approved/paid commission blocks it (409). Commissions pending → approved → paid / rejected, admin only (`/product-sales/commissions/approve|pay|:id/reject`); non-admins only see their own. Privilege-driven module `productSales` (view/sell/void): by default `app_medical_staff` and `app_assistant` view and sell, `sales` has no access, only admin voids. Cash box: `cashToday.productSales` apart from treatments, `totalNet` adds both
- `Purchase` / `PurchaseItem` - A purchase from a supplier: adds stock (a `purchase` movement linked to each line through `purchaseItemId`) and may link its invoice (`invoiceId`, unique; only Factura or Boleta of category `products`, never a credit/debit note). A product arriving for the first time is created from the purchase form itself. Never edited or deleted: the trigger `purchases_only_link_invoice` only lets `invoice_id` be filled once later (`PUT /inventory/purchases/:id/invoice`, action `purchaseInvoice`). Registering shows a review step first; the form keeps a per-user draft in localStorage. An invoice registered from Registrar compra is only prepared in the modal (`InvoiceEntryForm` `onPrepared`, `components/inventory/pendingInvoice.ts`) and saved (`POST /invoices`) right before the purchase, so leaving without registering leaves no stray invoice; a prepared invoice is not kept in the draft (it carries files)
- `ProductInvoiceAlias` - How a supplier (issuer RUC) writes a product in its invoices (`description_key`, see `utils/textKey.ts` = frontend `utils/productSearch.ts`) → catalog product. Learned when a purchase is registered from AI-read lines; proposed first next time
- `ProductChange` - Insert-only history of a product's card (min, target, price, active, name, photo...), written in the same transaction as the edit; `GET /inventory/products/:id/changes` (action `changes`)
- `SupplierReturnFollowup` - Insert-only answer of the supplier to a return (replaced, credit_note, rejected); the latest sets the return `status` ('pending' when none)
- `SupplierReturn` / `SupplierReturnItem` - Products returned to the supplier with a required general `reason` (expired, damaged, wrong_item, defective, other; `other` requires a note, CHECK); each line stores its own `reason` (the general one unless the form says otherwise; null on old returns), so one return can mix expired and damaged products. `GET /inventory/returns/:id` shows what left and why. Subtracts stock only if there is enough (a `supplier_return` movement linked through `supplierReturnItemId`). Never edited or deleted
- `StockCount` / `StockCountItem` - Physical stock count, always of the whole inventory: it must include every active product (otherwise 400 with `missing`). Each line keeps `expectedStock` (what the screen showed) and `countedStock`. A count can only confirm or lower stock: `countedStock > expectedStock` is rejected (stock that arrives is a purchase). Lines counted lower set the stock to the counted value with an `out` `adjustment` movement linked through `stockCountItemId`. Part of a line's shortage can be marked as a write-off with a reason (`lossQuantity`/`lossReason`/`lossNote`: damaged, expired, gift, purchase_error, other; optional, CHECKs in the DB); it does not move stock separately and is excluded from the usage rate. `isUnusualDrop` flags lines that dropped far more than usual (admin gets a bell notice). If a product's stock changed while counting, nothing is saved and the API returns 409 with `conflicts` (rows locked with `FOR UPDATE`). Never edited or deleted
- `StockCountDraft` - The count a person has in progress (at most one per user, `items` JSON `{ productId: { counted, expected } }`). The count screen autosaves it so the progress survives a reload, a session timeout or a change of device; registering the count deletes it. Row-level security: each employee only sees their own. Never touches stock
- `RegisteredInvoice` - Purchase invoices received by the clinic (Facturas). `category` is `treatments` or `products`; a purchase may only link a `products` invoice (also when what arrived are clinic supplies), and a linked invoice cannot change category (triggers)
- `IntegrationSetting` - External services configured by the admin in Configuración → Integraciones (owner-only table, no GRANTs, key encrypted with `utils/secretCipher.ts`). For now only `invoice_ai`: the Google Gemini API key and model used to read invoices

> Naming note: `ServiceInstance` was previously called `Order` and `Session` was
> called `AppointmentService`; `PaymentOrder` replaced `Invoice`. Older docs in
> this repo may still use the old names.

**Key Relationships:**
- One Appointment can have multiple Sessions (multi-service visits)
- One PaymentOrder can cover multiple ServiceInstances
- A ServiceInstance is auto-created when an appointment is created with
  `tempPackageId` instead of an existing `orderId`
- One Commission per ServiceInstance: it is generated when the first session of
  the package is marked as `attended`, not when the ServiceInstance is created
  and not once per attended session

**Important Enums:**
- `AppointmentStatus`: reserved, in_progress, attended, cancelled, no_show
- `PaymentOrderStatus`: pending, partial, paid, cancelled
- `PaymentType`: payment_order_payment, reservation, service_payment, account_credit, penalty, other
- `CommissionStatus`: pending, approved, paid, cancelled, rejected
- `PaymentMethod`: cash, card, transfer, yape, plin, account_credit
- `Sex`: M, F, Other

### Authentication & Authorization

**JWT Token System:**
- Access tokens (short-lived) stored in localStorage
- Refresh tokens (long-lived) for token renewal
- Backend middleware: `authenticate` (verify token), `authorize` (check roles - deprecated)
- New RBAC system: `requireRole` and `requirePermission` for granular permission checks
- **Forgot password (email):** `POST /api/auth/forgot-password` always returns the same message and sends a single-use link valid for 30 minutes (`services/passwordReset.service.ts`; only the SHA-256 of the token is stored in `password_reset_tokens`, an owner-only table with no GRANTs). The link is `APP_URL/reset-password#<token>`. Resetting sets `users.sessions_revoked_at`, so `authenticate` and `/refresh` reject tokens issued before it (`utils/sessionRevocation.ts`), and it also unlocks the PIN. Where mail goes out from is resolved in `services/mail/mailer.ts`, in this order: the account connected in Configuración → Correo de envío (OAuth), the SMTP set up there, or the `.env` SMTP (`SMTP_HOST/PORT/SECURE/USER/PASS`, `MAIL_FROM`). `APP_URL` builds the links. In dev, the `.env` SMTP is the `mailpit` container (inbox at http://localhost:8025).
- **Correo de envío (admin, `/api/settings/email`):** stored in the single-row `mail_settings` table (owner-only, no GRANTs). SMTP and OAuth are mutually exclusive. The SMTP password and the OAuth refresh token are encrypted with AES-256-GCM (`utils/secretCipher.ts`, key `SETTINGS_ENCRYPTION_KEY` or derived from `JWT_SECRET`) and never returned to the browser. The SMTP host typed by the admin must resolve to public IPs and the connection is pinned to the validated IP (`services/mail/smtpGuard.ts`); only ports 25/465/587/2525 are allowed. `SMTP_ALLOW_INTERNAL_HOSTS=true` (dev only) also allows Mailpit, port 1025 and no TLS. "Conectar con Google/Microsoft/Zoho" (`services/mail/mailOAuth.ts`) shows a provider only if its `*_OAUTH_CLIENT_ID/SECRET` are set; the provider returns to `GET /api/integrations/email/callback`, validated by a signed `state` plus a single-use nonce and PKCE (`services/mail/oauthState.ts`).

**Role Hierarchy:**
- `admin` - Full system access, manages users/roles/commissions
- `medical_staff` - Medical doctor, performs procedures
- `assistant` - Attends appointments, records medical data (previously "nurse")
- `sales` - Creates appointments, manages patients; sees and edits every appointment (since `addb5b5`; the `userId` filter of the list is admin only)
- `accountant` - Only the privilege-driven modules it is granted (by default: read-only invoices); blocked from the rest of the API in `authenticate`
- `inventory` - Only the privilege-driven modules it is granted (by default: products and stock movements); blocked from the rest of the API in `authenticate`

**Database Privileges (PostgreSQL):**
- Every app role except admin has a NOLOGIN Postgres group role `app_<role>` holding the table privileges. Every employee (except admins) has their own NOLOGIN role `emp_<user id without dashes>`, member of their `app_<role>` and commented with their name; `services/employeeDbRoles.service.ts` creates it and keeps the membership in sync on each authentication (and at startup).
- After `authenticate`, the request runs inside `dbRoleContext` (`config/dbRoleContext.ts`) and the `pg` pool (`config/database.ts`) runs `SET ROLE emp_<id>` when handing out each connection: Postgres enforces the inherited privileges and `current_user` identifies the person (`session_user` stays the app's DB user). Admin, `/api/auth`, own-photo upload, unauthenticated routes and background jobs run as the DB owner.
- The app's DB user needs `CREATEROLE` (it is the Postgres superuser in our Docker setup).
- Admins manage object privileges (SELECT/INSERT/UPDATE/DELETE per table) in Empleados → Privilegios de BD (`/api/db-privileges`). Only tables in `constants/dbPrivileges.ts` are manageable; INSERT/UPDATE/DELETE require SELECT (Prisma uses RETURNING). A table may set `allowed` to cap what the screen can grant (history tables: `service_instance_adjustments` only SELECT/INSERT, `balance_withdrawals` only SELECT); a privilege outside the cap can only come from a migration, shows as fixed (`fixedGrants`) and the screen never grants or revokes it. `INSERT` on `balance_withdrawals` is fixed to `app_medical_staff` (owner's decision: only medical staff and admin hand money back).
- A Postgres `42501` is turned into a 403 `DB_PRIVILEGE_DENIED` by `middlewares/dbPrivilegeErrors.ts`.
- **Inventario tabs:** Productos (catalog, no creation), Resumen (the daily stock chart of a product — `GET /inventory/daily-stock?productId&from&to`, closing stock of each day rebuilt backwards from the current stock, clinic days, max 366 — plus the period lists and movements described below), Compras (stock in, with invoice), Devoluciones (to the supplier), Conteos (shows whether today's count is done and who did it; the form shows each product's previous count as a reference), Lista de compras (view only: products in alert with stock, minimum, target and how fast they are used, no suggested quantity; can be copied, shared or printed; the purchase is registered in Compras, each tab keeps its own job) and Alertas de stock (edit `minStock`/`targetStock` in bulk). Each tab shows according to its module action.
- **Notifications (bell in the sidebar):** `services/notifications.service.ts`. The low-stock notice goes only to admin and inventory (`LOW_STOCK_ROLES`), and only if they can view Inventario. `GET /api/auth/me/notifications` returns the products with `stock <= minStock`; the bell links to Lista de compras. Whoever can register counts also gets `dailyCount` (is today's count done, in clinic time).
- **Retries never duplicate (compras, devoluciones, conteos):** the form sends a `clientRequestId` (unique per user). A retry with the same id returns the saved record (200 `replayed`) if it carries the same stock-relevant content (`utils/requestReplay.ts`); if products, quantities, reasons or write-offs changed, it answers 409 `replayMismatch` with `existingId` and the screen starts a new id. For purchases, a different invoice alone still counts as the same purchase.
- **Resumen (`/inventory/reports/*`, `services/inventory/reports.service.ts`):** besides the daily stock chart: rotation per product (más salida, parados, se agotan seguido, bajas con motivo), days with/without a count, movements of the whole inventory with filters, and Excel downloads (products, movements, rotation, one count).
- **Usage rate (Lista de compras):** `services/inventory/stockUsage.service.ts`. What was used is what the counts found missing (minus write-offs), spread evenly over the days since that product's previous count, plus product sales (net of voided ones) on the day they happened (counts never include them: the stock already dropped when selling); the rate is scaled to a week over the days the counts cover (last 7 days, and the weekly average of the last 4 weeks). `GET /inventory/shopping-list` returns the products in alert with `usageLast7Days`, `usageWeeklyAverage` and `daysLeft`. Without counts in the week there is no rate to show.
- **Reading invoices with AI (Inventario):** up to 5 files per read (pages of one invoice, images reduced in the browser), series and number saved on the invoice (duplicates answer 409), `unitsPerPackage` per line (the purchase screen asks whether stock is kept by unit or by box), own rate limit (60/h), `POST /settings/integrations/invoice-ai/test` lets the admin try a real invoice, and the last success/failure shows in Integraciones (event `invoice_ai_failed` in the logs, see docs/operacion/OBSERVABILIDAD.md). Details: `services/integrations/`. If the admin saved a Gemini key (`/api/settings/integrations/invoice-ai`, admin only; the key is validated against Gemini before saving, stored encrypted and never returned, only its last 4 characters), `GET /invoices/defaults` returns `aiAvailable` and the invoice form puts the attachment first with «Leer datos de la factura». `POST /invoices/extract` (needs `invoices.create`; up to 5 files of 5 MB: JPG, PNG, WebP, HEIC/HEIF or PDF, list in `constants/invoiceFiles.ts`; the browser converts any other photo it can open to JPEG, and sends HEIC/WebP as-is when it cannot) sends the file to Gemini and returns `fields`, `documentNumber`, `items` and `warnings`; it saves nothing. The model's answer is never trusted as-is: `normalizeExtraction` keeps only valid values (11-digit RUC, real non-future date, amounts) and warns about what is missing, amounts that do not add up or an invoice issued to another RUC. In Registrar compra the lines read are proposed against the catalog (`frontend/src/utils/productMatch.ts`); the person picks the product and adds each one, nothing adds stock by itself. The integration table is read as DB owner even in a non-admin request (`asOwner` in `invoiceAi.service.ts`: Prisma queries are lazy, so they must be awaited inside `dbRoleContext.run`). `gemini.client.ts` calls the REST API directly (key in the `x-goog-api-key` header); `GEMINI_API_BASE_URL` is honoured only outside production (local simulator).
- **Invoices by category (row-level security):** `registered_invoices` and its attachments have RLS. Members of `app_inventory` only see and insert `products` invoices; every other role sees both. Admin and background jobs run as the table owner and are not subject to it.
- **New tables are invisible to every app role** until granted: add the GRANTs in the same migration that creates the table, and add the table to `constants/dbPrivileges.ts`.
- **Privilege-driven modules (Facturas, Inventario, Ventas de productos):** who sees the module and each action is decided by the DB privileges, not by the role. `constants/modules.ts` maps each action (view/create/edit/delete, and for inventory purchases/purchase, returns/return and counts/count) to the (table, privilege) pairs it needs; `requireModule(module, action)` guards the routes, and `GET /api/auth/me/modules` tells the frontend which menu items, routes and buttons to show (`AuthContext.modules`). Admin always has everything.

**Critical Authorization Rules:**
- Sales users see and edit every appointment, not only their own (the old `createdById` filter was removed on purpose); what they may do in each state is `authorizeAppointment` (`middlewares/appointmentPermissions.ts`)
- Only admins can manage users, services, and view all appointments
- Only assistant/admins can mark appointments as attended and create medical records
- Facturas, Inventario and Ventas de productos: decided by Empleados → Privilegios (see Privilege-driven modules above); the default grants keep accountant read-only on invoices, inventory managing stock, sales/assistant consulting stock, and medical_staff/assistant selling products

### Business Logic Patterns

**Auto-Generation Rules (CRITICAL):**

1. **ServiceInstance Auto-Creation:** A session in the request carries either an
   existing `orderId` (a `ServiceInstance` id) or a `tempPackageId`. With a
   `tempPackageId`, `appointments.controller.ts` creates the `ServiceInstance`
   inside the transaction, deriving `totalSessions`, `originalPrice` and
   `discount` from the chosen `ServicePackage`, then maps the temp id to the
   real one before creating the `Session` rows.

2. **sessionNumber is required, not inferred.** The controller rejects any
   session without `servicePackageId` and `sessionNumber`
   (`'Cada sesión debe tener servicePackageId y sessionNumber'`). The caller
   decides the number; the backend does not pick the next free slot, but it
   checks it (see "Appointment sessions" below).

3. **Commission Creation:** one commission per `ServiceInstance`, created when
   its first session is marked as `attended` (`POST /appointments/:id/attend`,
   the only path: `PUT` rejects `status: 'attended'`). It belongs to whoever
   created the `ServiceInstance` and later sessions create nothing
   (`ensurePackageCommission` in `services/commission.service.ts`; the partial
   unique index `commissions_one_live_per_instance`, SQL only, is the safety net).
   The amount comes from the sold package's own commission in the catalog
   (`resolveEffectiveCommission(servicePackage)`: percentage of `finalPrice` or
   fixed amount); there is no service-level default, and an empty percentage is
   0 (it used to pay a hidden 5 %; the migration wrote it into each package).
   If the attendance is undone (the appointment leaves `attended`), a `pending`
   commission born in that appointment is cancelled by the system
   (`system_cancel_reason = 'appointment_reverted'`) and is born again at the next
   attended session; an `approved` or `paid` one blocks undoing it (409). Totals
   only add `pending`, `approved` and `paid` (`EARNED_COMMISSION_STATUSES`).

4. **Interest, cabin sales and manual commissions (owner's rules, 2026-12-02):**
   - `ServiceInstance.saleOrigin` is `booking` (sold by whoever booked the
     appointment) or `upsell` (added in Editar cita by an edit that is not a
     booking edit: cabin staff, or an admin once the patient is `in_progress`).
     An `upsell` package gets its automatic commission from the cabin tables.
   - **Commission tables by role (owner's rules, 2026-12-03):** the seller's
     role decides which table of the package pays (`commissionSchemeFor`):
     `sales` role → the sales table; everybody else (medical_staff, assistant
     and **admin** = cabin staff) → `cabin_change` when the package took the
     place of an interest that was not performed (`cabinChangePackageIds`: one
     `upsell` package per unperformed interest, in the order they were added)
     or `cabin_sale` otherwise (an extra cabin sale, or cabin staff booking the
     appointment themselves). `commissions.scheme` keeps which one was used
     (null on manual ones). A cabin table at 0 creates no commission row.
     A cabin commission is decided once, at the package's first attended
     session (`isFirstAttendedAppointment`): a change that pays nothing is not
     re-asked later, where it would look like a sale. Voiding the reservation it
     depended on cancels a still-pending one (`system_cancel_reason`
     `reservation_voided`, which like `appointment_reverted` lets another be
     born; `cancelCommissionsOfVoidedReservation`, called from `voidPaymentInTx`).
     Cabin staff only earn on what they **booked** (`saleOrigin` `booking`) when
     the appointment holding the package's first session has non-voided
     `reservation` payments of at least `CABIN_MIN_RESERVATION` (S/ 30) per
     cabin-booked package scheduled there (`hasCabinReservation`,
     `services/cabinReservation.service.ts`); an `upsell` needs none, and sales
     are never asked. A reservation registered after the first session was
     attended creates the commission then (`ensureCommissionsAfterReservation`). Full rules: `docs/negocio/ESPECIFICACION_COMISIONES_Y_GOLDEN_OFFER.md`.
   - The automatic commission belongs to whoever booked, for the service of
     interest, even when it was not performed: on attend,
     `ensureInterestCommissions` (`services/interestCommission.service.ts`)
     creates one per interest whose package no longer exists when the
     appointment has an `upsell` package (`commissions.appointmentInterestId`,
     no `serviceInstanceId`; unique index `commissions_one_live_per_interest`).
     Without a cabin sale nothing is created. The cabin sale itself pays its
     seller through `ensurePackageCommission(..., { replacedInterest })`.
   - Manual commission (for special cases now that cabin sales pay by themselves; `POST /commissions`, `services/manualCommission.service.ts`;
     admin for anyone, sales/medical_staff/assistant only for themselves):
     against an `attended` appointment and one of its treatments, amount by hand
     (> 0, never above the treatment price), note required, born `pending`.
     `commissions.origin` is `automatic` or `manual`; per treatment one live of
     each origin may coexist (`commissions_one_live_per_instance` is now on
     treatment + origin). Approving a manual one may correct its amount.
   - Release (`services/commissionRelease.service.ts`): a commission can only be
     approved (single or batch) when its appointment is `attended` and the
     patient paid at least part of the treatment (order paid net allocated to
     its packages in sale order, same as `allocatePaidByPackage`; a free
     treatment needs no payment; an interest commission looks at what was done
     in that appointment). `GET /commissions` returns `release` (`waitingFor`:
     `attendance` | `payment` | null) for every row; non-admins only get their own.
   - Concluding a treatment still does not touch its commission.

**Appointment sessions (`services/appointmentSessions.service.ts`):**
- An **occupied** session is a non-deleted session in a `reserved`,
  `in_progress` or `attended` appointment (`OCCUPYING_STATUSES`). `no_show` and
  `cancelled` appointments free their session number, so the patient can
  reschedule that same session. The frontend uses the same definition
  (`frontend/src/utils/sessionOccupancy.ts`).
- Creating or editing an appointment only checks what the request changes (an
  old appointment with odd data can still be edited). New sessions: package of
  the same patient, not concluded, integer `1 ≤ sessionNumber ≤ totalSessions`,
  not occupied and not repeated in the request (`assertCanSchedule`, with the
  packages locked by `lockPackagesForScheduling`, so two appointments cannot
  take the same session). A new package always takes `totalSessions` from the
  catalog, never from the request.
- Editar cita (`sessionOperations`): the appointment must keep at least one
  treatment; `toDelete` is rejected on an attended appointment, and when it
  would leave without occupied sessions a package that has a payment order or
  a commission (`assertCanRemove`). Selling another package of the same service
  in the request that removes a session of a started package (attended session
  or commission) is rejected: after the first session there is no "change
  package" from Editar cita. A package left without sessions is physically
  deleted only if it has no payment order, commission, adjustment or conclusion.
- Status changes (`assertStatusChangeAllowed`): an appointment with a session of
  a concluded package cannot go to `reserved`/`in_progress` nor be attended;
  `no_show`/`cancelled` → `reserved`/`in_progress` is rejected if one of its
  session numbers was already rescheduled in another appointment, and a
  `no_show` appointment without treatments cannot be reactivated.
  The appointment detail does not offer those transitions while a treatment of
  the appointment is concluded (`concludedTreatments` in
  `StateTransitionSelector`): it shows why and, to an admin, «Deshacer
  conclusión» (`RevertConclusionModal`) right there; the confirmation dialog
  closes when a transition fails, so the error is not hidden behind it.
  Reactivating a `cancelled` appointment first gives back the sessions its
  cancellation removed (`restoreCancelledSessions`: only `deleteReason` «Cita
  cancelada» of its latest cancellation, one per package + number), so those
  checks see them; 409 «Cree una cita nueva» if the package changed after the
  cancellation or the number no longer fits. It locks packages only (no payment
  order: reactivating needs no UPDATE on it), and the same request cannot also
  carry `sessionOperations` (400: reactivate first, then edit). Before this, a reactivated appointment came back empty (those
  older ones stay empty until cancelled and reactivated again).
- Cancelling an appointment releases the unpaid debt of a package left without
  sessions (`releaseOrphanedServiceInstanceDebt`), except for a concluded
  package or one with adjustments.
- Cancelling never cancels the treatment, but it asks: `PUT /appointments/:id`
  with `status: 'cancelled'` and `DELETE /appointments/:id` return
  `packagesWithoutAppointment` (packages of that appointment left with no live
  session in any non-cancelled appointment, no attended session and not
  concluded; the packages are locked first so two concurrent cancels cannot both
  miss it; for a billed package that takes `lockPaymentOrder`, so cancelling needs UPDATE on `payment_orders`, which the default grants give sales, medical_staff and assistant). The screens then ask «¿va a reagendar o ya no lo quiere?»
  (`PackagesWithoutAppointmentPrompt`); «Ya no lo quiere» is the normal
  conclusion flow (paid money goes to balance). «Sesiones pendientes» in
  Nueva cita says why each treatment is still there (`utils/pendingTreatment.ts`)
  and offers the same action. `GET /patients/:id` returns per treatment
  `servicePackage` and `lastCancelledAppointment` (latest cancellation whose
  session number has no new appointment, same rule as `withoutNewDate` in
  Debts, `cancelledSessionNumber` for renumbered packages).
- `ServiceInstance.completedSessions` is never written (always 0). Sessions done
  are counted from attended appointments (`countAttendedSessions`); the payment
  order endpoints return them as `attendedSessions`.

**Rescheduling (`services/appointmentReschedule.service.ts`, `POST /appointments/:id/reschedule` `{ scheduledDate, reason? }`):**
- Roles: admin, medical_staff, sales (same as cancelling). `scheduledDate` must parse and be in the future (400).
- `reserved`: the same appointment gets the new date. `no_show`: a NEW `reserved` appointment is created for the same
  patient, same duration and same `createdById`, with only the sessions (package + `sessionNumber`) that can still be
  scheduled: a session whose number is already occupied or whose package is concluded is left out (it needs no date);
  409 only when none is left (same messages as `assertCanSchedule`). The old one stays `no_show` (the miss keeps
  counting). Packages locked with `lockPackagesForScheduling`. No package is sold, no payment order or commission is touched.
  The new appointment keeps the original's interests, not what it had scheduled when missed (`carryAppointmentInterests`):
  an interest whose package was replaced in the cabin is copied, and a carried `upsell` package never becomes an interest,
  so a cabin change (or a golden offer sold as change) followed by a no-show still pays the booker's interest and the
  cabin «change» when the new appointment is attended.
- Any other status → 409; so do a `no_show` appointment left without treatments or with a session without number.
  A `reserved` appointment sent its own date is 400. Response `{ appointment: { id, scheduledDate, status }, created,
  carriedSessions, skippedSessions }` (200 moved, 201 created; a moved appointment carries all its sessions, skipped 0). No `clientRequestId`: a retry of a `no_show` reschedule answers 409 (number already
  taken), never a duplicate. The time slot is not checked: several appointments at the same hour are normal (many cabins).
- Every change leaves an `appointment_changes` row (`recordReschedule`/`recordStatusChange`, nothing is written when
  the value did not change). The optional reason is `reason` here and `changeReason` in `PUT /appointments/:id` and in
  the body of `DELETE /appointments/:id` (`parseChangeReason`: text, max 500, 400 otherwise).
- Stale lists (`services/appointmentExpectation.ts`): `PUT /appointments/:id` and the reschedule endpoint accept optional
  `expectedStatus` and `expectedScheduledDate` (ISO). With the appointment locked, if either differs from the current
  value the answer is 409 «La cita ya fue cambiada por otra persona. Actualice la lista y revise cómo quedó.» and
  nothing changes (`assertAppointmentAsExpected`); absent = no check, unreadable = 400. `authorizeAppointment` answers
  the same 409 (instead of its 403) when `expectedStatus` no longer matches.

**Soft Deletes:**
- Appointments: Changed to status `cancelled` (not deleted)
- Services: Set `deletedAt` timestamp (can be restored)
- Sessions: Have soft delete fields (`deletedAt`, `deletedById`, `deleteReason`)

**PaymentOrder Generation:**
Uses factory pattern in `services/paymentOrder.factory.ts`, with methods for a
single instance, a consolidated order, creation from a list of
`ServiceInstance` ids, and creation with an automatic payment date.

**PaymentOrder total, paid and status (one definition, `services/paymentOrderBalance.service.ts`):**
- "Paid" of an order = its `payment_order_payment` payments that are not voided,
  minus what the order already refunded to the patient's balance
  (`getOrderPaidNet`, or `orderBalance(...)` over payments already loaded). Never
  sum `payments` by hand: voided ones must not count. `balance` is never
  negative (an overpaid order does not reduce another order's debt).
- `recalculatePaymentOrder(tx, id)` is the only place that writes
  `totalAmount` (sum of `finalPrice` of its packages) and `status`. Status is
  derived, never set by hand; a cancelled order never revives. Call it inside
  the transaction that changed payments or prices.
- Lock order everywhere: appointment (when the operation starts from one,
  `lockAppointment`; concluding a treatment locks every appointment that has a
  session of the package, in id order) → payment order (`lockPaymentOrder`) → package
  (`lockPackageCommissions`, an advisory lock) → patient (`adjustPatientBalance`).
- A payment above what the order still owes is rejected (409, `lockOrderForPayment`
  with `getOrderDebt`); money left on top goes through «Agregar saldo».
- `POST /payments` (`services/payments.service.ts` `validateNewPayment`) only
  takes order payments (`payment_order_payment` with `paymentOrderId`),
  `service_payment`, and `penalty`/`other` without an order and not paid with
  balance. Balance top-ups only through `POST /patients/:id/add-credit`,
  reservations only through the appointment.
- Voiding a payment (`voidPayment`, `POST /payments/:id/void`, admin only) needs
  a reason (`parseVoidReason`: 400 without it; validated in the API, not by a
  CHECK, because old voided payments have none). It runs locked inside the
  transaction, moves the balance (a voided top-up or reservation takes its
  balance back: 409 if it was already spent) and is rejected if the order
  already refunded money. Screens: Pagos and «Anular pago» next to each payment
  of the payment order detail (`VoidPaymentModal`).
- Correcting a payment (`correctPayment`, `POST /payments/:id/correct`
  `{ reason, amountPaid, paymentMethod, notes? }`, admin only, «Corregir» in the
  payment order detail): one transaction that voids the wrong payment (reason
  `Corrección: …`, `CORRECTION_REASON_PREFIX`) **first** and then registers the
  right one, so the debt limit no longer counts the original. Only for
  `payment_order_payment` not paid with `account_credit`, and the new method
  cannot be `account_credit`. The new payment keeps the original `paymentDate`
  and receipts (its `createdAt` is now): everything that reports collected money
  filters by `paymentDate`, never `createdAt`. There is no column linking both
  payments, only the reason prefix and the `payment_corrected` log.
- `cashToday.voidedPayments`: payments voided today (not the ones paid with
  balance), informative; `collected`/`net` do not change. `fromEarlierDay` and
  `isCorrection` say whether another day's total changed and whether a
  replacement payment exists.
- The negotiated price of a sold package (`setNegotiatedPrice`, used by
  `orderPriceUpdates` in Editar cita and `priceOverrides` when creating the
  order) can only change while the package has no attended session, commission,
  adjustment, conclusion or payment in its order; `discount` is always
  `originalPrice - finalPrice` (negative when the price was raised above the list price, which is allowed).
- `PUT /payment-orders/:id/status` and `POST /payment-orders/:id/cancel` are
  admin only; the first one only recalculates.
- A Postgres CHECK violation (`23514`) becomes a 409 `DB_CHECK_VIOLATION`
  through `middlewares/dbPrivilegeErrors.ts` (same mechanism as `42501`).

**Concluding a treatment (`services/packageAdjustment.service.ts`, routes `/api/service-instances/:id/conclude...`):**
- One operation, amount calculated by the server (`calculateConclusion`):
  `consumed = attended sessions × unitSessionPrice`, `finalPrice = min(finalPrice, consumed)`,
  `credit = max(0, order paid net − new order total)`. The price never goes up
  and the patient never ends up owing more. What was paid is measured over the
  whole payment order, not per package (an order with another treatment covers
  that one first). The credit goes to the patient's account balance, never out
  as money (handing money back is a balance withdrawal, a different record).
- `POST .../conclude/preview` saves nothing and returns the summary (figures,
  `noCreditReason`, sessions that will be removed, `blockers`). `POST .../conclude`
  takes `{ reason, note?, clientRequestId, expectedCreditAmount }`: `reason` is a
  code of `CONCLUDE_REASONS` (`other` requires `note`); if the amount no longer
  matches the preview it answers 409 «Los montos cambiaron» and saves nothing.
  Roles: admin, sales, medical_staff, assistant.
- Effects: `finalPrice`/`discount` and `concludedAt`/`concludedById`/`concludeReason`
  on the package (`totalSessions` is never touched); sessions in `reserved` and
  `no_show` appointments are soft-deleted (`deleteReason` «Tratamiento concluido»)
  and a `reserved` appointment left empty becomes `cancelled`; an `in_progress`
  appointment with the package blocks the operation; the order is recalculated,
  and if its total drops to 0 it is cancelled with audit fields **without voiding
  its payments or unlinking the package**; one `early_conclusion` row in
  `service_instance_adjustments`. The commission never changes.
- Undo (`POST .../conclude/revert`, admin only, `{ reason, clientRequestId }`):
  restores price and discount from the adjustment, takes the credited amount back
  from the balance (409 «El saldo devuelto ya se usó» if it is not there any
  more), clears the conclusion, and writes a `conclusion_reversal` row pointing to
  the original (`revertsAdjustmentId`, unique). The order that the conclusion
  itself cancelled is revived (the only exception to "a cancelled order never
  revives"). Removed sessions and cancelled appointments are not restored. A
  conclusion older than this history (only the date was set) is undone without
  an adjustment row.
- Retries: same `clientRequestId` by the same user returns the saved adjustment
  (200, `replayed`); used for something else it is 409.
- A concluded package without a payment order is still pending billing when it
  has done sessions (`PENDING_BILLING` in `services/paymentOrder.service.ts`):
  what was done is still owed at the price the conclusion left.
- `GET /patients/:id/credit-history` returns `movements`
  (`services/patientBalanceHistory.service.ts`): every balance movement with its
  `direction` (`in`/`out`) and `label` already resolved, including refunds from
  concluded treatments and undone conclusions. Screens paint those; they do not
  infer the sign from the payment.

**Changing the package before the first session (`services/packageChange.service.ts`, button «Cambiar paquete» on each treatment of the appointment detail):**
- `GET /service-instances/:id/change-package/options?appointmentId=`,
  `POST .../change-package/preview` `{ appointmentId, newServicePackageId }` and
  `POST .../change-package` (plus `clientRequestId`, `expectedCreditAmount`,
  optional `reason`). Roles: admin, sales, medical_staff, assistant
  (`canChangePackage` in `frontend/src/config/appointmentStates.config.ts`: only
  with the appointment `reserved` or `in_progress`).
- Only while the package has no attended session and no binding commission, is
  not concluded, and no *other* appointment with it is `in_progress`. After the
  first session there is no change: the treatment is concluded instead.
- The same `ServiceInstance` is modified in place (never delete + create):
  `servicePackageId`, `totalSessions` from the catalog, `originalPrice =
  finalPrice =` the new package's catalog price, `discount = 0` (a negotiated
  price of the old package is not carried over) and a new `unitSessionPrice`
  snapshot. The new package must be an active package of the same service.
- Sessions (`planSessions`): the one in the appointment the change is requested
  from is always kept; up to the new size, the nearest ones; kept sessions are
  renumbered 1..N by date; the rest (and every session in a `no_show`
  appointment) are soft-deleted with «Cambio de paquete»; a `reserved`
  appointment left empty becomes `cancelled`.
- The order is recalculated and what was paid above the new total goes to the
  account balance (`package_change` row in `service_instance_adjustments`). A
  bigger package only raises the debt. The commission does not exist yet: it is
  born on the new package when its first session is attended.

**Package history on screen (`services/packageHistory.service.ts`):**
- `getPackageEvents(db, where)` reads `service_instance_adjustments` ready to
  paint (`PackageEvent`: kind, package before/after, price before/after, order
  total before/after, sessions done and unit price used, signed `balanceDelta`,
  `reasonText`, `reverted`). Screens never rebuild these figures.
- Returned by `GET /patients/:id/history` (`packageEvents`, whole patient),
  `GET /payment-orders/:id` and `GET /patients/:id` (`orders[].packageEvents`).
  `GET /patients/:id` also returns `totalPaid`, `balance` and `refundedNet` on
  each `orders[].paymentOrder` (the single account, see below).
- Frontend: `utils/packageEvents.ts` puts an event in words and
  `components/PackageEventNote.tsx` paints it (order detail, appointment
  detail); the patient history shows them as timeline items, so a package change
  that moved no balance is still visible.
- Appointment detail, «Estado de Pago»: payments belong to the payment order, so
  `utils/packagePayments.ts` `allocatePaidByPackage` spreads the order's paid net
  over its packages in the order they were sold, capped at each price (display
  only; the real debt is the order's).

**Balance withdrawals (`services/balanceWithdrawal.service.ts`):**
- `POST /patients/:id/balance-withdrawals` `{ amount, method, note, clientRequestId }`
  (admin and medical_staff only, owner's decision): hands money back against the
  account balance. `method` is cash, transfer, yape or plin; `note` (who got the
  money and the reference) is required. The balance is checked with the patient
  row locked (`adjustPatientBalance`): more than the balance is 409 «El saldo
  disponible es S/ X». Same `clientRequestId` returns the saved withdrawal (200
  `replayed`); with a different patient, amount or method it is 409.
- `POST /balance-withdrawals/:id/void` `{ reason }` (admin only) gives the money
  back to the balance; the row keeps who voided it and why. Never deleted.
- `GET /balance-withdrawals` (admin only, like `GET /payments`): every
  withdrawal of the clinic, newest first; filters `method`, `search` (patient
  name or DNI), `includeVoided=true`, `page`, `limit`; `totals` cover everything
  that matches the filters, not just the page. Shown in Pagos → «Dinero
  devuelto» (`components/payments/WithdrawalsPanel.tsx`), where it can be voided.
- Giving money back is always two records: first the money becomes balance
  (concluding a treatment, changing package) and then it is withdrawn here.
- Cash: `services/dashboard/cashBox.metrics.ts` → `cashToday` in the admin
  dashboard: collected, withdrawn and net of the clinic day, by method in
  separate columns (never netted per method), and today's withdrawals with their
  author (voided ones are listed but do not add up). Historical analytics still
  show "Cobrado" only.
- Balance movements include withdrawals (`out`) and their voiding (`in`).

**Money that came in: one definition (Pagos, dashboard, analytics):**
- Income = `COLLECTED_PAYMENTS` (`services/collectedPayments.ts`): payments not voided and **not paid with
  `account_credit`** (a payment with balance spends money that already came in with the reservation or top-up), by
  `paymentDate`. `getPeriodCash(db, { gte, lt })` returns the period's «cuadre»: `collected` (treatments),
  `productSales`, `withdrawn` (money handed back) and `net`; product sales and withdrawals go by `createdAt`.
  Anything that shows "how much came in" uses it, never its own sum.
- Periods are clinic days (`services/clinicPeriod.ts`): `parseClinicPeriodQuery` (`period` = `today`, `week` =
  today−6, `month` = one calendar month ending today, `3months`; or `dateFrom`/`dateTo`, both included; unreadable =
  400), `rollingPeriodKeys` (dashboard/analytics periods) and `clinicDaysToInstants` → `{ gte, lt }`.
- `GET /payments` (admin, `services/paymentListing.ts`): filters `period`/`dateFrom`/`dateTo`, `paymentMethod`,
  `paymentType`, `search`, `includeVoided`; returns `totals` of everything that matches (not the page): `collected`,
  `paidWithBalance` (shown apart, never added), `byMethod`, and `period` (the cuadre, by dates only), plus `range`.
  `GET /balance-withdrawals` takes the same period filters. Screen `PaymentsAdminPage` (state in the URL) +
  `components/payments/PaymentsSummary.tsx`.
- Dashboard admin `financials` and Analíticas (Finanzas, Resumen) come from the same functions and clinic-day ranges,
  so the same period gives the same figures as Pagos; the dashboard cards link to `/payments?period=…`. Figures that
  are prices of what was sold (not money) are labelled «Vendido», never «Ingresos».
- «Según las citas del periodo» (`services/appointmentSales.service.ts`, `appointmentSales` in `GET /payments`, card
  `AppointmentSalesCard`): by appointment date, prices of treatments, not money. `expected` = each new treatment once,
  at its first live appointment, at the price it was booked with (follow-up sessions add nothing; a no-show without
  new date goes to `missed`). In attended/in-progress appointments: `extras` (cabin sale besides what was booked),
  changes that replaced what was booked (another treatment, or a `package_change` made on the visit day) split into
  `upgrades`, `downgrades` and `sameValue`; **upselling = extras + upgrades**; `dropped` = booked, not done and not
  replaced; `finalAmount = attendedAmount − dropped + upselling − downgrades`. A golden offer counts as one sale.
  Product sales are never upselling. Only tracked since `appointment_interests` exists (`trackedSince`).

**Pending debts (`services/debts.service.ts`, menu «Deudas», `/debts`):**
- `GET /debts` and `GET /debts/export` (Excel), admin only, read-only. Who owes
  in the whole clinic, one row per patient with its `items` (a payment order
  with balance, or a package without payment order).
- Same definition as «Deuda pendiente» on the patient card
  (`getPaymentOrderSummary`): `orderBalance` of every non-cancelled order plus
  `PENDING_BILLING` packages at `finalPrice`. The account balance is shown but
  never subtracted. Anything that needs "who owes / how much is receivable"
  uses `getDebtors` (Analíticas → Clientes and Finanzas already do), never its
  own sum.
- `situation`: `partial` if the patient paid something of what they still owe,
  else `unpaid`. `daysOwing` are clinic days since the oldest item (`since` =
  order date or, without order, sale date); age buckets 0-30, 31-60, 61-90, 90+.
  `PaymentOrder.dueDate` is not used (no screen sets it).
- Each treatment carries its `sessions` (date and appointment status; see
  attendance below); `attendedSessions` counts the attended ones, same as
  `countAttendedSessions` and always equal to `counters.attended`. Per patient:
  `attendedSessions`/`totalSessions` of what they owe, `lastAppointment` (most
  recent appointment of an owed treatment already past **at this instant**, any
  status but cancelled) and `nextAppointment` (first `reserved`/`in_progress`
  appointment of the patient from today on).
- Filters (`search`, `situation`, `age`, `attention`), `sort` (`debt`, `oldest`,
  `lastPayment`, `attendedUnpaid`, `nextAppointment` = soonest first, none last) and pagination are applied in memory after building the list;
  `summary` is always of the whole clinic and `filtered` of what matches.
- Attendance of what is owed (facts, never a score; none changes the debt). "Today" is the start of the clinic day.
  Each treatment has `packageLabel`, `counters` and its `sessions`, now including the ones of an appointment still
  `cancelled` (`deleteReason` «Cita cancelada», with `cancelledAt`/`cancelledBy`; or not soft-deleted at all in
  appointments cancelled before that existed, with both null) and the no-shows whose session was removed by concluding
  the treatment or changing the package (appointment still `no_show`; read with `sessionNumber: null`, so they count in
  `noShow`/`lastAppointment` and nothing else). A cancellation older than the package's last `package_change` is also
  read without number (`cancelledSessionNumber`: the change renumbered the sessions).
  `counters`: `attended`, `noShow`, `cancelled`, `unmarked` (`reserved`/`in_progress` before today), `rescheduled`
  (per package + session number, distinct appointments that held it − 1, plus `rescheduled` rows of
  `appointment_changes` without `replacedAppointmentId`; those rows only exist since the table was created, so older
  date changes made by editing the same appointment are not counted) and `withoutNewDate` (numbers released by a no-show or a
  cancellation that no `reserved`/`in_progress`/`attended` appointment holds; 0 in a concluded package; a null
  `sessionNumber` never counts). Per patient the first four count distinct appointments; the last two are summed
  (one appointment with two owed treatments moved once adds 2 to `rescheduled`). A `reserved` appointment of today
  is never `unmarked`, even if its hour already passed (it can already be `lastAppointment`).
- Each session carries `needsAction` (`unmarked`, or `missed` = the latest no-show of a number without new date in a
  non-concluded package) and `rescheduledIn` (the appointment that holds that number today); `pendingActions` counts
  those appointments per patient. A cancellation without new date counts in `withoutNewDate` but has no `needsAction`
  (a cancelled appointment cannot be rescheduled: a new one is created).
- `attendedUnpaid` (informative, part of the debt): per order `min(Σ finalPrice, Σ min(finalPrice, attended ×
  unitSessionPrice)) − paid net`, floored at 0 and capped at the order debt; an unbilled package owes all it received;
  a package without `unitSessionPrice` counts 0. Also on each item.
- `attention` filter: `unmarked`, `missed`, `attendedUnpaid`, `noNextAppointment`, `comingSoon` (`needsAttention`);
  `comingSoon` = `nextAppointment` today or tomorrow in clinic days (`isComingSoon`: before the start of the day after
  tomorrow). `summary.attention` counts patients for each of the five (and the amount of `attendedUnpaid`). An unknown
  value is 400.
- Excel: sheet «Pacientes» (with the counters and «Sesiones hechas sin pagar»), «Detalle» (one row per debt) and
  «Tratamientos» (one row per owed treatment with package, price, sessions, counters, seller, concluded). Same words as
  the screen (Asistió, No asistió, Canceladas, Falta registrar si asistió, Agendada, En atención, Cambios de fecha; `ATTENTION_LABELS`,
  `lastAppointmentLabel` in `controllers/debts.controller.ts`).
- Actions on the screen (`DebtsPage`, only where `needsAction` says so; the debt never changes): on an `unmarked`
  appointment «No asistió» (`PUT { status: 'no_show' }`, `AppointmentNoShowModal`), «Reagendar»
  (`AppointmentRescheduleModal`, disabled while `in_progress`) and «Cancelar cita» (`PUT { status: 'cancelled',
  changeReason }`, reason required by the modal, `AppointmentCancelModal`); on a `missed` one only «Reagendar».
  Attending is not offered here (it needs the appointment screen). Texts live in `frontend/src/utils/debtTexts.ts`.
- Old clients (`months` or `from`+`to`, the same «No vienen desde» as Leads: `services/lastVisitAbsence.ts`
  `parseLeadAbsence`/`matchesAbsence`, frontend `components/AbsenceFilter.tsx` shared by both screens): filters by
  `lastVisitAt` (latest `attended` appointment of the patient, any treatment; never attended = never matches). `GET /debts`
  also returns `filteredPatients` (`{ id, debt }` of everyone matching the filters, all pages: what the checkboxes can
  select) and `absence`. The Excel says the filter in its filters line.
- «Marcar como pagado» (owner's request 2026-12-07, admin only, `services/debtSettlement.service.ts`): checkboxes on the
  rows (page checkbox in the sheet header, «Elegir a los N que cumplen los filtros»; the selection survives page and
  sort changes and is dropped when a filter changes) → `SettleDebtsModal`, two steps: review (patients, total, method,
  optional note) and re-confirmation (a checkbox must be ticked). `POST /debts/settle/preview` `{ patientIds }` saves
  nothing; `POST /debts/settle` `{ patientIds (max 200), paymentMethod (cash/card/transfer/yape/plin), note?,
  expectedTotal }` registers, in one transaction (all or nothing), a real `payment_order_payment` dated now for the
  whole debt of every order of those patients (notes start with «Marcado como pagado desde Deudas»); unbilled packages
  first get one payment order per patient. If the total no longer equals `expectedTotal` → 409 «Los montos cambiaron»
  and nothing is saved. They are ordinary payments: today's cash box, Pagos, Analíticas, commission release; undone
  one by one with «Anular pago». Any debtor can be selected: the antiquity filter only makes old clients easy to pick.
- Cancelling an appointment never removes its debt from this list. `releaseOrphanedServiceInstanceDebt` unlinks the
  package from its order only when the package has no session left in any appointment, is not concluded, has no
  adjustment and the order has no payment row (voided ones count); the package then becomes a package without payment
  order (`PENDING_BILLING`) at `finalPrice`: same amount, `kind: 'unbilled'`, `since` = sale date. Otherwise the order
  and its debt stay as they were. Payments, the reservation (stays as balance) and the commission are not touched.

**Leads (`services/leads.service.ts`, menu «Leads», `/leads`):**
- `GET /leads`, `GET /leads/export` (Excel) and `GET /leads/export/pdf` (PDF, `pdfkit`, A4 landscape), admin only,
  read-only. Every registered patient (also those who never came) with contact data, age, attended appointments,
  last visit (date of the latest `attended` appointment, `daysSinceLastVisit` in clinic days) and each sold package
  with its sessions done (non-deleted sessions in `attended` appointments, same as `countAttendedSessions`), first/last
  session date and days since. A package with no session done shows as «Comprado sin sesiones hechas».
- Filters `search` (name, DNI, phone, email), `serviceId` (patients with at least one session done of that service),
  `recency` (`0-30`, `31-90`, `91-180`, `181-365`, `365+`, `never`), `sort` (`recent`, `oldest`, `name`,
  `registered`), pagination in memory. `summary.byRecency` ignores the recency filter (the screen chips).
- Reactivation filter (owner's request 2026-12-07: campaigns for old clients; `parseLeadAbsence`, `matchesAbsence`):
  `months` (1–60, «no viene hace N meses o más» = clinic day of the last visit ≤ today minus N calendar months,
  recalculated every day) **or** `from` + `to` (last visit between both days, YYYY-MM-DD, included); both kinds
  together, one date alone or `from > to` are 400. Whoever never attended has no last visit and never matches (chip
  «Nunca asistió»). It filters the same thing as `recency`, so the screen keeps only one of them (choosing one clears
  the other) and `summary.byRecency` ignores both; `byTier` respects it. The response returns `absence` with the
  resolved dates; Excel/PDF say it in the filters line (`absenceText`). Screen: «No vienen desde», a `Select`
  (Cualquier antigüedad, Hace 2, 3, 4, 6 meses o más, Hace 1 año o más, Personalizado…; `ABSENCE_MONTH_PRESETS`) that
  shows the two dates only for Personalizado, prefilled from what was being viewed; URL `months` or `from`/`to`. It
  replaced the «Última visita» Select of the filters row (the chips already do that).
- Each patient has `requestedTreatments` (packages sold) and `completedTreatments` (`completed`: every session done or
  concluded early); `leadTotals` sums them. `GET /leads` returns `total`/`filtered` (what matches the filters = exactly
  what the downloads bring) and `allPatients`; the screen shows on the buttons and under them how many will be
  downloaded.
- Excel: sheet «Leads» (one row per patient, numbered, with pedidos/concluidos/pendientes) and «Tratamientos» (one
  row per package). Both files start with the totals line and the filters used (or «Sin filtros»). «Hace» texts come
  from `timeAgoText` (backend) = `frontend/src/utils/leadTexts.ts`. PDF: the page-number footer is written with
  `margins.bottom = 0`, otherwise pdfkit adds a blank page per page.
- Spending (`spent`, owner's request 2026-12-03): per patient `treatments` = non-voided `payment_order_payment` payments
  of its orders (also those paid with balance) minus `balanceDelta` of its adjustments with an order (money refunded to
  balance; a reverted conclusion adds back), `products` = non-voided product sales with that `patientId`, `total`, and
  `last12Months` (same, only movements of the last 365 days); none goes below 0. Reservations and top-ups count only
  when the balance pays an order. `averageTicket` = total / attended appointments (null without visits).
- Pending debt: each lead carries `debt` (from `getDebtors`, the same figure as Deudas; 0 = owes nothing). Filter
  `debt=with|without` (Select «Con o sin deuda»), `filtered.debtors`/`filtered.debt`, Excel column «Deuda pendiente»;
  the row shows «Debe S/ X» linking to `/debts?q=<dni>`.
- Tiers by fixed amounts (`tier`: `vip`, `high`, `medium`, `low` = spent something below medium, `none`), «from» amount
  included. Thresholds in `system_settings` `lead_tier_vip_min` / `lead_tier_high_min` / `lead_tier_medium_min`
  (defaults 3000 / 1000 / 300; unreadable or out of order → defaults, `loadSpendTiers`). `GET /leads/tiers` returns
  them plus every patient's total spent (Configuración → «Categorías de gasto», `LeadTierSetting`, previews how many
  fall in each before saving); `PUT /leads/tiers` saves the three together (`parseSpendTiers`: > 0, 2 decimals,
  medium < high < vip). Filter `tier`, sort `spent`; `summary.byTier` ignores the tier filter and `byRecency` the
  recency one (each chip says how many would remain). Excel/PDF carry the tier and spent columns and the ranges used.

**Analytics System:**
Complex analytics architecture in `services/analytics/`:
- `sales.analytics.service.ts` - Revenue, conversion metrics
- `customer.analytics.service.ts` - CLV, retention, churn
- `financial.analytics.service.ts` - Payment trends, pending amounts
- `appointment.analytics.service.ts` - Appointment patterns
- `service.analytics.service.ts` - Service popularity metrics

## Common Workflows

### Creating an Appointment
1. POST `/api/appointments` with:
   - `patientId` (required)
   - `scheduledDate` (required)
   - `services[]` array with serviceId (required)
   - `orderId` (optional - auto-creates if missing)
   - `durationMinutes` (optional, default 60)
2. System auto-creates the ServiceInstance when `tempPackageId` is used
3. System creates the Session rows
4. No commission yet: it is born when the first session of the package is attended, from the package's own commission
5. Input checks (`services/appointmentInput.ts`, 400 with the reason, never a 500): the patient must exist (404), a
   valid date and duration (`parseAppointmentSchedule` in `services/appointmentListing.ts`, 15–720 min, same as `PUT`), the reservation (here and in `upload-receipt`) > 0 and paid with
   cash/card/transfer/yape/plin only (`RESERVATION_METHODS`, also used by the golden offer: paying it with
   `account_credit` would create balance out of nothing), and `customPrice` ≥ 0 with 2 decimals (`parseNegotiatedPrice`, also used by
   `setNegotiatedPrice`): it may be below the list price (discount) or above it (more work was done; owner's rule
   2026-12-07, `discount` is then negative; only a typo guard of S/ 99,999). `upload-receipt` locks the appointment,
   so two uploads at once register a single reservation. `DELETE /appointments/:id` (admin, not used by the UI)
   never cancels an `attended` appointment (409, as `PUT`: undo the attendance first); on a cancelled one it is a no-op.

### Attending an Appointment
1. POST `/api/appointments/:id/attend` with:
   - Medical data (weight, measurements, notes)
   - Photo URLs (before/after)
2. Updates appointment status to `attended`
3. Creates PatientRecord with medical data
4. Records attendedBy and attendedAt

### Creating a PaymentOrder
The factory builds the DTO; it does not touch the database itself:
```typescript
import { PaymentOrderFactory } from '../services/paymentOrder.factory';

const dto = PaymentOrderFactory.createFromServiceInstanceIds(
  serviceInstanceIds,
  patientId,
  req.user.id,
  dueDate, // opcional
);
```
Other methods: `createSingleServiceInstancePaymentOrder`,
`createConsolidatedPaymentOrder`, `createWithAutoPaymentDate`.

### Receiving an Appointment from the CRM
The CRM (`sugerencias-chat`) and this ERP are two parts of the same product. When
a sales user books an appointment in the CRM, the CRM sends it here so it shows
up on the ERP calendar like any other appointment.

- `POST /api/integrations/crm/appointments` (multipart) and
  `GET /api/integrations/crm/ping`, both under `routes/integrations.routes.ts`.
- Auth is a Bearer token, not a staff JWT (`middlewares/integrationAuth.ts`). An
  admin generates it in Configuración → "Integración con el CRM" and pastes it
  in the CRM; it can be regenerated or deactivated there
  (`services/crmIntegrationConfig.service.ts`, routes under
  `/api/settings/crm-integration`, admin only). Only its SHA-256 hash is stored
  (table `integration_configs`), so it is shown once. With no token generated
  the endpoints answer `503`: closed by default.
- `services/crmAppointment.service.ts` does everything in one transaction:
  finds the patient by DNI or creates it, creates a new `ServiceInstance` for the
  chosen `ServicePackage` and a `Session` with `sessionNumber: 1`, the
  `Appointment` (`reserved`, `externalSource: 'crm'`), a note, and, if an advance
  was declared, a `reservation` `Payment` with its receipt plus the increment of
  `accountBalance`.
- Idempotent on `externalId` (`@@unique([externalSource, externalId])`): a
  repeated send returns the same appointment with `200` and creates nothing.
- The appointment is attributed to the ERP user whose email matches the CRM
  seller (so the commission is theirs); otherwise to the fallback user chosen
  on that same settings section. With neither, the appointment is rejected.
- A patient created this way has no `dateOfBirth` or `sex` (both nullable). The
  UI labels it "Datos por completar"; manual creation still requires both.
- Token and fallback user live in the database, not in environment variables,
  on purpose: when the ERP becomes multi-tenant each business has its own.
  `integration_configs` is separate from `system_settings` because
  `GET /api/settings` returns every row of that table to any logged-in user.

### Managing Commissions
Commissions have a workflow: pending → approved → paid
- Only admins can approve/reject commissions, and only once released (appointment
  attended and treatment partly paid)
- Only admins can mark commissions as paid
- Sales, medical_staff and assistant users can view their own commissions and
  register a manual one for a cabin sale (upselling)

## Important Notes

### Docker-Specific Considerations

**Volume Management:**
- `postgres_data` - Database persistence (DO NOT DELETE in production)
- `backend_uploads` - User-uploaded files (receipts, photos)
- `backend_node_modules`, `frontend_node_modules` - Prevent local/container conflicts
- `backend_dist` - Compiled TypeScript output

**Networking:**
- All services communicate via `dermicapro-network` bridge network
- Frontend proxies API requests to backend via Vite proxy in dev
- In production, Nginx handles routing

**Environment Variables:**
Always configure via `.env` file. Key variables:
- `DATABASE_URL` - PostgreSQL connection string
- `JWT_SECRET` - Secret for JWT signing
- `CORS_ORIGIN` - Allowed frontend origins
- `NODE_ENV` - development or production
- `VITE_API_URL` - Frontend API endpoint

### Date Handling
The system uses ISO 8601 strings for all date/time values. Key utilities in `frontend/src/utils/`:
- `formatDateForDisplay()` - Display dates in local format
- `formatDateTimeForInput()` - Format for datetime-local inputs
- `parseLocalDateTime()` - Parse local datetime strings
- **Always use these utilities** to avoid timezone issues

### File Uploads
- Handled by Multer middleware
- Stored in `backend/uploads/` directory (Docker volume: `backend_uploads`)
- Max 10 files per upload
- Formats: JPEG, PNG, WebP
- Routes: `/api/appointments/upload-photos`, `/api/appointments/:id/upload-receipt`

### Appointment calendar (Citas → Calendario)
- Backend list (`GET /appointments`, `services/appointmentListing.ts`): `dateFrom`/`dateTo` are clinic days, both included (`clinicDayRange` in `utils/dateUtils.ts`; an evening appointment belongs to its Lima day; unreadable date = 400). `limit` is capped at `MAX_APPOINTMENTS_PER_PAGE` (1000). Each appointment carries patient `phone`, `attendees`, `rescheduleCount` (rows `rescheduled` of `appointment_changes`) and its sessions through `visibleSessions`: the live ones, or for a `cancelled` appointment the ones its latest «Cita cancelada» removed (so it still says what it was for).
- `PUT /appointments/:id` validates `scheduledDate` and `durationMinutes` (integer 15–720) with `parseAppointmentSchedule`: 400 instead of saving an invalid date or a 0-minute appointment.
- Frontend: `components/calendar/` (`Calendar`, `TimeGrid` shared by day and week, `MonthView`, `AgendaView` for the week on a phone, `AppointmentPopover`, `CalendarMoveModal`) + `utils/calendarGrid.ts` (days, ranges, `packColumns`), `utils/calendarAppointments.ts` (filters, permissions, overlaps), `utils/calendarTexts.ts`, `hooks/useCalendarAppointments.ts` (loads exactly the days on screen, refreshes every 90 s and on focus) and `styles/calendar.css` (`cal-` prefix).
- Moving or stretching a block never saves by itself: `CalendarMoveModal` shows before/after, says nothing about other appointments at that hour and sends `expectedStatus`/`expectedScheduledDate`; «Deshacer» stays 10 s. Who can drag = `canMoveAppointment` (same rule as editing; never to a past day; touch never drags). The calendar keeps its day in the URL as `date` (+ `calendarView`); `dateFrom`/`dateTo` belong to Lista and Tablero only (an old link with `dateFrom` opens that week).
- **Several appointments at the same hour are intended** (the clinic has many cabins): nothing blocks or warns about it, on the server or on screen. The only mark is `staffConflicts`: the same person listed as attending two appointments at once.
- The grid places appointments in the browser's time zone, like the rest of the frontend (a device outside Peru sees shifted hours).

### Pagination
Default pagination for list endpoints:
- `page=1` (default)
- `limit=10` (default)
- Returns: `{ data, total, page, totalPages, limit }`

### Search & Filters
- Patients: search by firstName, lastName, dni, phone, email; filter by sex
- Appointments: filter by status, date, userId (admin only)
- Services: filter by isActive, includeDeleted
- Commissions: filter by salesPersonId, status, date range

### Testing
- User credentials (after running `make seed`):

  | Rol | Email | Contraseña |
  |-----|-------|------------|
  | admin | `admin@dermicapro.com` | `admin123` |
  | medical_staff | `diego@dermicapro.com` | `medico123` |
  | assistant | `estefany@dermicapro.com` | `asistente123` |
  | assistant | `astrid@dermicapro.com` | `asistente123` |
  | sales | `grecia@dermicapro.com` | `ventas123` |
  | sales | `antonella@dermicapro.com` | `ventas123` |

### Database Migrations

Always use Prisma migrations via Docker:
```bash
# Create new migration
make migrate-create name=add_field_to_table

# Apply migrations
make migrate

# Reset database (WARNING: deletes all data)
make migrate-reset
```

**Important:** Migrations run automatically when starting services via `docker-compose up`.

### API responses never carry hashes
`app.set('json replacer', stripSecrets)` (`utils/responseSecrets.ts`) removes `passwordHash`, `pinHash` and `tokenHash` from every JSON response, whatever the query included.

## Known Issues & Incomplete Features

1. **Session Validation:** `sessionNumber <= ServiceInstance.totalSessions` and "no repeated occupied number" are enforced by the API when a session is created (see "Appointment sessions"), not by the database: a Postgres CHECK cannot express them (they span two tables). Sessions saved before that validation may still break them; the `dermicapro_sessions_over_package` metric detects those.
2. **Service Permissions:** Some service endpoints should be admin-only but currently allow all authenticated users

## Code Conventions

- Use TypeScript strict mode
- Follow Prisma naming conventions: camelCase in code, snake_case in database
- Use `@map()` for database column names that differ from code
- Error handling: Use custom `AppError` class with HTTP status codes
- API responses: Consistent format `{ data, message, error }`
- Always validate input in controllers before calling services
- Use transactions for multi-step operations (Prisma `.$transaction()`)
- Date/time: Always use ISO 8601 format, use utility functions for formatting

## Debugging in Docker

**View real-time logs:**
```bash
make logs-backend    # Watch backend logs
make logs-frontend   # Watch frontend logs
```

**Access container shell:**
```bash
make shell-backend   # Inspect backend container
make shell-frontend  # Inspect frontend container
```

**Database inspection:**
```bash
make studio          # Open Prisma Studio GUI
make shell-db        # Access PostgreSQL CLI
```

**Restart after code changes:**
In development mode, hot-reload is enabled for both frontend and backend. If changes aren't reflected:
```bash
make restart         # Restart all services
```

## External Documentation

All docs live in `docs/` (index: `docs/README.md`); `docs/historico/` holds old
plans and summaries that may be outdated, never use them as the reference.
For detailed business rules, see `docs/negocio/REGLAS_DE_NEGOCIO.md`.
For Docker setup details, see `docs/operacion/DOCKER-README.md`.
For analytics implementation, see `docs/arquitectura/ANALYTICS_ARCHITECTURE.md`.
For commission system details, see `docs/negocio/MODULO_COMISIONES.md`.
For monitoring, logs, dashboards and alerting, see `docs/operacion/OBSERVABILIDAD.md`.
