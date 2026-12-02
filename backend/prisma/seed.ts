import { PrismaClient, ProductCategory, ProductKind } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import bcrypt from "bcrypt";

const prisma = new PrismaClient({
  adapter: new PrismaPg(process.env.DATABASE_URL!),
});

interface RawServiceTemplate {
  name: string;
  basePrice: number;
  defaultSessions: number;
  commissionType?: string;
  commissionRate?: number;
  commissionFixedAmount?: number;
  commissionNotes?: string;
}

interface GroupedServicePackage {
  sessions: number;
  price: number;
  unitPrice: number;
  label: string;
  commissionType: string | null;
  commissionRate: number | null;
  commissionFixedAmount: number | null;
}

interface GroupedService {
  name: string;
  commissionType: string;
  commissionRate: number | null;
  commissionFixedAmount: number | null;
  commissionNotes: string | null;
  packages: GroupedServicePackage[];
}

// Los templates legacy codificaban cada paquete de sesiones como una fila
// separada, con el sufijo "(xN)" en el nombre. Esta función agrupa esas
// filas por tratamiento base para poblar Service + ServicePackage.
function stripPackageSuffix(name: string): string {
  return name.replace(/\s*\(x\d+\)\s*$/i, "").trim();
}

function packageLabel(name: string): string {
  const match = name.match(/\(x(\d+)\)\s*$/i);
  return match ? `x${match[1]}` : "Individual";
}

function sameCommission(a: RawServiceTemplate, b: RawServiceTemplate): boolean {
  return (
    (a.commissionType ?? null) === (b.commissionType ?? null) &&
    (a.commissionRate ?? null) === (b.commissionRate ?? null) &&
    (a.commissionFixedAmount ?? null) === (b.commissionFixedAmount ?? null)
  );
}

function groupServiceTemplates(raw: RawServiceTemplate[]): GroupedService[] {
  const groups = new Map<string, RawServiceTemplate[]>();
  for (const item of raw) {
    const baseName = stripPackageSuffix(item.name);
    if (!groups.has(baseName)) groups.set(baseName, []);
    groups.get(baseName)!.push(item);
  }

  return Array.from(groups.entries()).map(([baseName, items]) => {
    // La comisión default del Service es la de la variante de 1 sesión
    // (o la primera del grupo si no hay variante individual).
    const canonical = items.find((i) => i.defaultSessions === 1) ?? items[0];
    // Precio por sesión sin descuento: el de la variante de 1 sesión; si el
    // tratamiento no la tiene, precio/sesiones (sin descuento aparente).
    const single = items.find((i) => i.defaultSessions === 1);
    const unitPriceFor = (item: RawServiceTemplate) =>
      Math.max(
        single?.basePrice ?? 0,
        Math.ceil((item.basePrice * 100) / item.defaultSessions) / 100
      );

    return {
      name: baseName,
      commissionType: canonical.commissionType ?? "percentage",
      commissionRate: canonical.commissionRate ?? null,
      commissionFixedAmount: canonical.commissionFixedAmount ?? null,
      commissionNotes: canonical.commissionNotes ?? null,
      packages: items.map((item) => {
        const inheritsDefault = sameCommission(item, canonical);
        return {
          sessions: item.defaultSessions,
          price: item.basePrice,
          unitPrice: unitPriceFor(item),
          label: packageLabel(item.name),
          // Solo se guarda override si la comisión del paquete difiere
          // de la del servicio (ej. Hollywood Peel x1=S/8 vs x3=S/18).
          commissionType: inheritsDefault ? null : item.commissionType ?? null,
          commissionRate: inheritsDefault ? null : item.commissionRate ?? null,
          commissionFixedAmount: inheritsDefault ? null : item.commissionFixedAmount ?? null,
        };
      }),
    };
  });
}

async function main() {
  console.log("Starting seed...");

  // ===== STEP 1: Create Roles =====
  console.log("Creating roles...");

  const adminRole = await prisma.role.upsert({
    where: { name: "admin" },
    update: {
      displayName: "Administrador",
      description: "Acceso completo al sistema",
    },
    create: {
      name: "admin",
      displayName: "Administrador",
      description: "Acceso completo al sistema",
    },
  });

  const medicalRole = await prisma.role.upsert({
    where: { name: "medical_staff" },
    update: {
      displayName: "Personal Médico",
      description: "Atiende citas y registra fichas médicas",
    },
    create: {
      name: "medical_staff",
      displayName: "Personal Médico",
      description: "Atiende citas y registra fichas médicas",
    },
  });

  const assistantRole = await prisma.role.upsert({
    where: { name: "assistant" },
    update: {
      displayName: "Personal Asistente",
      description: "Apoya en la gestión de citas y pacientes",
    },
    create: {
      name: "assistant",
      displayName: "Personal Asistente",
      description: "Apoya en la gestión de citas y pacientes",
    },
  });

  const salesRole = await prisma.role.upsert({
    where: { name: "sales" },
    update: {
      displayName: "Vendedor",
      description: "Gestiona ventas y citas con pacientes",
    },
    create: {
      name: "sales",
      displayName: "Vendedor",
      description: "Gestiona ventas y citas con pacientes",
    },
  });

  await prisma.role.upsert({
    where: { name: "accountant" },
    update: {
      displayName: "Contador",
      description: "Consulta facturas y descarga sus adjuntos",
    },
    create: {
      name: "accountant",
      displayName: "Contador",
      description: "Consulta facturas y descarga sus adjuntos",
    },
  });

  const inventoryRole = await prisma.role.upsert({
    where: { name: "inventory" },
    update: {
      displayName: "Inventario",
      description: "Gestiona productos y movimientos de inventario",
    },
    create: {
      name: "inventory",
      displayName: "Inventario",
      description: "Gestiona productos y movimientos de inventario",
    },
  });

  console.log("Roles created");

  // ===== STEP 2: Create Default Users =====
  console.log("Creating default users...");

  const admin = await prisma.user.upsert({
    where: { email: "admin@dermicapro.com" },
    update: { themeMode: "dark" },
    create: {
      email: "admin@dermicapro.com",
      passwordHash: await bcrypt.hash("admin123", 12),
      firstName: "Admin",
      lastName: "DermicaPro",
      roleId: adminRole.id,
      sex: "Other",
      isActive: true,
      themeMode: "dark",
    },
  });
  console.log("Admin user:", admin.email);

  const defaultPassword = await bcrypt.hash("1234567890", 12);

  await prisma.user.upsert({
    where: { email: "ggeronimo@dermicapro.com" },
    update: { themeMode: "dark", email: "ggeronimo@dermicapro.com" },
    create: {
      email: "ggeronimo@dermicapro.com",
      passwordHash: defaultPassword,
      firstName: "Grecia",
      lastName: "Geronimo",
      roleId: salesRole.id,
      sex: "F",
      isActive: true,
      mustChangePassword: true,
      themeMode: "dark",
    },
  });
  console.log("Sales user: ggeronimo@dermicapro.com");

  await prisma.user.upsert({
    where: { email: "ageronimo@dermicapro.com" },
    update: { themeMode: "dark", email: "ageronimo@dermicapro.com" },
    create: {
      email: "ageronimo@dermicapro.com",
      passwordHash: defaultPassword,
      firstName: "Antonella",
      lastName: "Elizabeth",
      roleId: salesRole.id,
      sex: "F",
      isActive: true,
      mustChangePassword: true,
      themeMode: "dark",
    },
  });
  console.log("Sales user: ageronimo@dermicapro.com");

  await prisma.user.upsert({
    where: { email: "emurga@dermicapro.com" },
    update: { themeMode: "dark", email: "emurga@dermicapro.com" },
    create: {
      email: "emurga@dermicapro.com",
      passwordHash: defaultPassword,
      firstName: "Estefany",
      lastName: "Murga",
      roleId: assistantRole.id,
      sex: "F",
      isActive: true,
      mustChangePassword: true,
      themeMode: "dark",
    },
  });
  console.log("Assistant user: emurga@dermicapro.com");

  await prisma.user.upsert({
    where: { email: "aterres@dermicapro.com" },
    update: { themeMode: "dark", email: "aterres@dermicapro.com" },
    create: {
      email: "aterres@dermicapro.com",
      passwordHash: defaultPassword,
      firstName: "Astrid",
      lastName: "Terres",
      roleId: assistantRole.id,
      sex: "F",
      isActive: true,
      mustChangePassword: true,
      themeMode: "dark",
    },
  });
  console.log("Assistant user: aterres@dermicapro.com");

  await prisma.user.upsert({
    where: { email: "daguilar@dermicapro.com" },
    update: { themeMode: "dark", email: "daguilar@dermicapro.com" },
    create: {
      email: "daguilar@dermicapro.com",
      passwordHash: defaultPassword,
      firstName: "Diego",
      lastName: "Aguilar",
      roleId: medicalRole.id,
      sex: "M",
      isActive: true,
      mustChangePassword: true,
      themeMode: "dark",
    },
  });
  console.log("Medical staff user: daguilar@dermicapro.com");

  await prisma.user.upsert({
    where: { email: "inventario@dermicapro.com" },
    update: { themeMode: "dark" },
    create: {
      email: "inventario@dermicapro.com",
      passwordHash: defaultPassword,
      firstName: "Inventario",
      lastName: "DermicaPro",
      roleId: inventoryRole.id,
      isActive: true,
      mustChangePassword: true,
      themeMode: "dark",
    },
  });
  console.log("Inventory user: inventario@dermicapro.com");

  // ===== STEP 2b: System Settings =====
  console.log("Creating system settings...");
  await prisma.systemSetting.upsert({
    where: { key: "session_timeout_minutes" },
    update: {},
    create: {
      key: "session_timeout_minutes",
      value: "5",
      description:
        "Minutos de inactividad antes de cerrar sesión automáticamente",
    },
  });
  console.log("System settings created");

  // ===== STEP 3: Clear and Recreate Services =====
  console.log("Clearing existing service data...");
  await prisma.commission.deleteMany({});
  await prisma.session.deleteMany({});
  await prisma.serviceInstance.deleteMany({});
  await prisma.servicePackage.deleteMany({});
  await prisma.service.deleteMany({});
  console.log("Service data cleared");

  console.log("Creating services...");

  const rawServiceTemplates: RawServiceTemplate[] = [
    // ─── GENERAL ───
    {
      name: "Consulta",
      basePrice: 50.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 5.0,
      commissionNotes: "Comisión fija S/5",
    },
    { name: "Control", basePrice: 0.0, defaultSessions: 1 },

    // ─── DEPILACIÓN LÁSER TRIDIODO (comisión fija S/10) ───
    {
      name: "Depilación Láser Tridiodo - Espalda Completa",
      basePrice: 140.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Espalda Completa (x6)",
      basePrice: 560.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Entrepierna",
      basePrice: 60.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Entrepierna (x6)",
      basePrice: 240.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Medio Brazo",
      basePrice: 80.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Medio Brazo (x6)",
      basePrice: 320.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Brazo Completo",
      basePrice: 100.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Brazo Completo (x6)",
      basePrice: 400.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bikini Brasilero",
      basePrice: 100.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bikini Brasilero (x6)",
      basePrice: 400.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bikini Clásico",
      basePrice: 120.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bikini Clásico (x6)",
      basePrice: 480.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Rostro Completo",
      basePrice: 60.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Rostro Completo (x6)",
      basePrice: 240.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bozo",
      basePrice: 40.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bozo (x6)",
      basePrice: 160.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Patillas",
      basePrice: 30.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Patillas (x6)",
      basePrice: 120.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Axilas",
      basePrice: 50.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Axilas (x6)",
      basePrice: 200.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Piernas",
      basePrice: 200.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Piernas (x6)",
      basePrice: 800.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Glúteos",
      basePrice: 100.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Glúteos (x6)",
      basePrice: 400.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Rostro + Axila",
      basePrice: 80.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Rostro + Axila (x6)",
      basePrice: 320.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bozo + Bikini Completo",
      basePrice: 100.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Bozo + Bikini Completo (x6)",
      basePrice: 400.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Piernas Completas + Axila",
      basePrice: 200.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Depilación Láser Tridiodo - Piernas Completas + Axila (x6)",
      basePrice: 800.0,
      defaultSessions: 6,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },

    // ─── HIFU 12D (comisión fija S/20) ───
    {
      name: "HIFU 12D - Rostro + Papada",
      basePrice: 400.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "HIFU 12D - Rostro + Papada + Cuello + Escote",
      basePrice: 600.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "HIFU 12D - Brazos",
      basePrice: 700.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "HIFU 12D - Abdomen",
      basePrice: 1000.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },

    // ─── HOLLYWOOD PEEL (x1: S/8, paquete x3: S/18) ───
    {
      name: "Hollywood Peel - Rostro",
      basePrice: 180.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 8.0,
      commissionNotes: "Comisión fija S/8",
    },
    {
      name: "Hollywood Peel - Rostro (x3)",
      basePrice: 400.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 18.0,
      commissionNotes: "Comisión fija S/18",
    },
    {
      name: "Hollywood Peel - Rostro + Cuello",
      basePrice: 220.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 8.0,
      commissionNotes: "Comisión fija S/8",
    },
    {
      name: "Hollywood Peel - Rostro + Cuello (x3)",
      basePrice: 480.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 18.0,
      commissionNotes: "Comisión fija S/18",
    },
    {
      name: "Hollywood Peel - Cuello",
      basePrice: 100.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 8.0,
      commissionNotes: "Comisión fija S/8",
    },
    {
      name: "Hollywood Peel - Cuello (x3)",
      basePrice: 200.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 18.0,
      commissionNotes: "Comisión fija S/18",
    },
    {
      name: "Hollywood Peel - Axilas",
      basePrice: 120.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 8.0,
      commissionNotes: "Comisión fija S/8",
    },
    {
      name: "Hollywood Peel - Axilas (x3)",
      basePrice: 250.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 18.0,
      commissionNotes: "Comisión fija S/18",
    },

    // ─── LIMPIEZA FACIAL ESTÁNDAR (comisión fija S/6) ───
    {
      name: "Limpieza Facial Estándar - 1 Persona",
      basePrice: 100.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },
    {
      name: "Limpieza Facial Estándar - 1 Persona (x2)",
      basePrice: 180.0,
      defaultSessions: 2,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },
    {
      name: "Limpieza Facial Estándar - 1 Persona (x3)",
      basePrice: 225.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },
    {
      name: "Limpieza Facial Estándar - 2 Personas",
      basePrice: 160.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },

    // ─── LIMPIEZA FACIAL PREMIUM (comisión fija S/6) ───
    {
      name: "Limpieza Facial Premium - 1 Persona",
      basePrice: 150.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },
    {
      name: "Limpieza Facial Premium - 1 Persona (x2)",
      basePrice: 280.0,
      defaultSessions: 2,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },
    {
      name: "Limpieza Facial Premium - 1 Persona (x3)",
      basePrice: 380.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },
    {
      name: "Limpieza Facial Premium - 2 Personas",
      basePrice: 260.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 6.0,
      commissionNotes: "Comisión fija S/6",
    },

    // ─── EXOSOMAS TRX (comisión fija S/12) ───
    {
      name: "Exosomas TRX - Rostro",
      basePrice: 350.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 12.0,
      commissionNotes: "Comisión fija S/12",
    },
    {
      name: "Exosomas TRX - Rostro (x3)",
      basePrice: 950.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 12.0,
      commissionNotes: "Comisión fija S/12",
    },

    // ─── ÁCIDO TRANEXÁMICO (comisión fija S/15) ───
    {
      name: "Ácido Tranexámico - Rostro",
      basePrice: 300.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 15.0,
      commissionNotes: "Comisión fija S/15",
    },
    {
      name: "Ácido Tranexámico - Rostro (x3)",
      basePrice: 800.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 15.0,
      commissionNotes: "Comisión fija S/15",
    },

    // ─── ENZIMAS RECOMBINANTES (comisión fija S/20) ───
    {
      name: "Enzimas Recombinantes - Papada",
      basePrice: 450.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "Enzimas Recombinantes - Papada (x2)",
      basePrice: 800.0,
      defaultSessions: 2,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "Enzimas Recombinantes - Papada (x4)",
      basePrice: 1500.0,
      defaultSessions: 4,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },

    // ─── ADN DE SALMÓN (comisión fija S/15) ───
    {
      name: "ADN de Salmón - Rostro",
      basePrice: 250.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 15.0,
      commissionNotes: "Comisión fija S/15",
    },
    {
      name: "ADN de Salmón - Rostro (x3)",
      basePrice: 650.0,
      defaultSessions: 3,
      commissionType: "fixed",
      commissionFixedAmount: 15.0,
      commissionNotes: "Comisión fija S/15",
    },

    // ─── BORRADO DE CEJAS (comisión fija S/15) ───
    {
      name: "Borrado de Cejas",
      basePrice: 250.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 15.0,
      commissionNotes: "Comisión fija S/15",
    },
    {
      name: "Borrado de Cejas (x2)",
      basePrice: 480.0,
      defaultSessions: 2,
      commissionType: "fixed",
      commissionFixedAmount: 15.0,
      commissionNotes: "Comisión fija S/15",
    },
    {
      name: "Borrado de Cejas (x4)",
      basePrice: 800.0,
      defaultSessions: 4,
      commissionType: "fixed",
      commissionFixedAmount: 15.0,
      commissionNotes: "Comisión fija S/15",
    },

    // ─── BOTOX (comisión fija S/20) ───
    {
      name: "Botox - 1 Zona",
      basePrice: 350.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "Botox - 2 Zonas",
      basePrice: 600.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "Botox - 3 Zonas",
      basePrice: 850.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },

    // ─── REMOCIÓN DE LUNARES O ACROCORDONES (comisión fija S/10) ───
    {
      name: "Remoción de Lunares - 1 a 2 Lunares",
      basePrice: 100.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Remoción de Lunares - 2 a 5 Lunares",
      basePrice: 150.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },
    {
      name: "Remoción de Lunares - 5 a 10 Lunares",
      basePrice: 250.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 10.0,
      commissionNotes: "Comisión fija S/10",
    },

    // ─── RINOMODELACIÓN (comisión fija S/25) ───
    {
      name: "Rinomodelación - Nariz 1 Jeringa",
      basePrice: 700.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 25.0,
      commissionNotes: "Comisión fija S/25",
    },

    // ─── PUNTOS DE ANCLAJE (comisión 5%) — 1 sesión, precio según nº de jeringas ───
    {
      name: "Puntos de Anclaje - 1 Jeringa",
      basePrice: 700.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.05,
      commissionNotes: "Comisión 5%",
    },
    {
      name: "Puntos de Anclaje - 2 Jeringas",
      basePrice: 1200.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.05,
      commissionNotes: "Comisión 5%",
    },
    {
      name: "Puntos de Anclaje - 3 Jeringas",
      basePrice: 1740.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.05,
      commissionNotes: "Comisión 5%",
    },
    {
      name: "Puntos de Anclaje - 4 Jeringas",
      basePrice: 2200.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.05,
      commissionNotes: "Comisión 5%",
    },
    {
      name: "Puntos de Anclaje - 5 Jeringas",
      basePrice: 2600.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.05,
      commissionNotes: "Comisión 5%",
    },
    {
      name: "Puntos de Anclaje - 6 Jeringas",
      basePrice: 3000.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.05,
      commissionNotes: "Comisión 5%",
    },

    // ─── EXOSOMAS + ADN VTECH (comisión fija S/20) ───
    {
      name: "Exosomas + ADN Vtech - Vial Entero",
      basePrice: 1000.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },
    {
      name: "Exosomas + ADN Vtech - Medio Vial",
      basePrice: 500.0,
      defaultSessions: 1,
      commissionType: "fixed",
      commissionFixedAmount: 20.0,
      commissionNotes: "Comisión fija S/20",
    },

    // ─── BORRADO DE TATUAJES (comisión 10%) ───
    // x2 = precio×2 con 10% descuento | x4 = precio×3 (1 sesión gratis)
    {
      name: "Borrado de Tatuajes - XXXS",
      basePrice: 80.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXXS (x2)",
      basePrice: 144.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXXS (x4)",
      basePrice: 240.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXS",
      basePrice: 150.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXS (x2)",
      basePrice: 270.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXS (x4)",
      basePrice: 450.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XS",
      basePrice: 250.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XS (x2)",
      basePrice: 450.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XS (x4)",
      basePrice: 750.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - S",
      basePrice: 350.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - S (x2)",
      basePrice: 630.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - S (x4)",
      basePrice: 1050.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - M",
      basePrice: 500.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - M (x2)",
      basePrice: 900.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - M (x4)",
      basePrice: 1500.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - L",
      basePrice: 800.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - L (x2)",
      basePrice: 1440.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - L (x4)",
      basePrice: 2400.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XL",
      basePrice: 1200.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XL (x2)",
      basePrice: 2160.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XL (x4)",
      basePrice: 3600.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXL",
      basePrice: 1600.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXL (x2)",
      basePrice: 2880.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXL (x4)",
      basePrice: 4800.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXXL",
      basePrice: 2000.0,
      defaultSessions: 1,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXXL (x2)",
      basePrice: 3600.0,
      defaultSessions: 2,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
    {
      name: "Borrado de Tatuajes - XXXL (x4)",
      basePrice: 6000.0,
      defaultSessions: 4,
      commissionType: "percentage",
      commissionRate: 0.1,
      commissionNotes: "Comisión 10%",
    },
  ];

  const groupedServices = groupServiceTemplates(rawServiceTemplates);

  for (const service of groupedServices) {
    await prisma.service.create({
      data: {
        name: service.name,
        commissionType: service.commissionType,
        commissionRate: service.commissionRate,
        commissionFixedAmount: service.commissionFixedAmount,
        commissionNotes: service.commissionNotes,
        packages: { create: service.packages },
      },
    });
  }

  console.log(
    `${groupedServices.length} services created (${rawServiceTemplates.length} packages)`
  );

  await seedInventoryDemo();

  console.log("Seed completed!");
}

// ── Inventario de demostración ──────────────────────────────────────────────
// Productos de venta e insumos con su mínimo y su objetivo, para que quien
// levanta un entorno de prueba o capacita al personal no vea el inventario
// vacío. Se cargan como se cargará el real (docs/guias/GUIA_INVENTARIO.md): fichas en
// stock 0, una compra «Carga inicial» con lo que hay y el primer conteo el mismo
// día, con algunas diferencias para que la Lista de compras tenga qué mostrar.
//
// Compras y conteos no se editan ni se borran, así que esto sólo corre:
//   - fuera de producción (NODE_ENV distinto de production),
//   - si no hay ningún producto (una base con productos reales nunca se toca),
//   - y si no se pidió lo contrario con SEED_INVENTORY_DEMO=0.
// Los productos llevan código DEMO-xxx para reconocerlos.

interface DemoProduct {
  code: string;
  name: string;
  brand: string | null;
  kind: ProductKind;
  category: ProductCategory;
  presentation: string;
  salePrice: number | null;
  minStock: number;
  targetStock: number | null;
  /** Lo que «había en el estante» al cargar. */
  loaded: number;
  /** Lo que se encontró en el primer conteo (menor o igual a lo cargado). */
  counted: number;
}

const DEMO_PRODUCTS: DemoProduct[] = [
  // Productos de venta
  { code: "DEMO-001", name: "Protector solar FPS 50+ toque seco", brand: "ISDIN", kind: "retail", category: "sunscreen", presentation: "50 ml", salePrice: 89, minStock: 4, targetStock: 12, loaded: 10, counted: 9 },
  { code: "DEMO-002", name: "Protector solar con color", brand: "La Roche-Posay", kind: "retail", category: "sunscreen", presentation: "50 ml", salePrice: 95, minStock: 3, targetStock: 8, loaded: 4, counted: 3 },
  { code: "DEMO-003", name: "Fusion Water Magic FPS 50", brand: "ISDIN", kind: "retail", category: "sunscreen", presentation: "40 ml", salePrice: 99, minStock: 3, targetStock: 10, loaded: 7, counted: 7 },
  { code: "DEMO-004", name: "Sérum ácido hialurónico", brand: "The Ordinary", kind: "retail", category: "serum", presentation: "30 ml", salePrice: 65, minStock: 2, targetStock: 6, loaded: 5, counted: 5 },
  { code: "DEMO-005", name: "Sérum vitamina C 15%", brand: "SkinCeuticals", kind: "retail", category: "serum", presentation: "30 ml", salePrice: 420, minStock: 1, targetStock: 3, loaded: 2, counted: 1 },
  { code: "DEMO-006", name: "Niacinamida 10% + zinc", brand: "The Ordinary", kind: "retail", category: "serum", presentation: "30 ml", salePrice: 55, minStock: 2, targetStock: 6, loaded: 6, counted: 6 },
  { code: "DEMO-007", name: "Gel limpiador espumoso", brand: "CeraVe", kind: "retail", category: "cleanser", presentation: "236 ml", salePrice: 72, minStock: 3, targetStock: 8, loaded: 6, counted: 6 },
  { code: "DEMO-008", name: "Agua micelar", brand: "Bioderma", kind: "retail", category: "cleanser", presentation: "250 ml", salePrice: 68, minStock: 2, targetStock: 6, loaded: 2, counted: 2 },
  { code: "DEMO-009", name: "Crema hidratante", brand: "CeraVe", kind: "retail", category: "moisturizer", presentation: "340 g", salePrice: 85, minStock: 2, targetStock: 6, loaded: 5, counted: 4 },
  { code: "DEMO-010", name: "Cicaplast Baume B5", brand: "La Roche-Posay", kind: "retail", category: "moisturizer", presentation: "40 ml", salePrice: 59, minStock: 3, targetStock: 8, loaded: 8, counted: 8 },
  { code: "DEMO-011", name: "Mentonera post lipo papada", brand: null, kind: "retail", category: "accessory", presentation: "Talla única", salePrice: 45, minStock: 2, targetStock: 5, loaded: 3, counted: 3 },
  { code: "DEMO-012", name: "Faja post operatoria", brand: null, kind: "retail", category: "accessory", presentation: "Talla M", salePrice: 180, minStock: 1, targetStock: 3, loaded: 2, counted: 2 },
  // Insumos de clínica
  { code: "DEMO-101", name: "Guantes de nitrilo talla M", brand: null, kind: "supply", category: "disposable", presentation: "Caja x100", salePrice: null, minStock: 3, targetStock: 10, loaded: 8, counted: 6 },
  { code: "DEMO-102", name: "Guantes de nitrilo talla S", brand: null, kind: "supply", category: "disposable", presentation: "Caja x100", salePrice: null, minStock: 2, targetStock: 6, loaded: 4, counted: 4 },
  { code: "DEMO-103", name: "Jeringa 1 ml con aguja 30G", brand: null, kind: "supply", category: "disposable", presentation: "Unidad", salePrice: null, minStock: 50, targetStock: 200, loaded: 120, counted: 96 },
  { code: "DEMO-104", name: "Gasas estériles 10x10", brand: null, kind: "supply", category: "disposable", presentation: "Paquete x10", salePrice: null, minStock: 10, targetStock: 40, loaded: 18, counted: 11 },
  { code: "DEMO-105", name: "Algodón", brand: null, kind: "supply", category: "disposable", presentation: "Rollo 500 g", salePrice: null, minStock: 2, targetStock: 5, loaded: 3, counted: 3 },
  { code: "DEMO-106", name: "Mascarillas descartables", brand: null, kind: "supply", category: "disposable", presentation: "Caja x50", salePrice: null, minStock: 2, targetStock: 6, loaded: 5, counted: 4 },
  { code: "DEMO-201", name: "Ácido hialurónico 1 ml", brand: "Juvederm", kind: "supply", category: "injectable", presentation: "Jeringa 1 ml", salePrice: null, minStock: 2, targetStock: 6, loaded: 4, counted: 4 },
  { code: "DEMO-202", name: "Toxina botulínica 100 U", brand: "Botox", kind: "supply", category: "injectable", presentation: "Vial", salePrice: null, minStock: 1, targetStock: 4, loaded: 2, counted: 2 },
  { code: "DEMO-203", name: "Lidocaína 2%", brand: null, kind: "supply", category: "injectable", presentation: "Frasco 20 ml", salePrice: null, minStock: 2, targetStock: 6, loaded: 3, counted: 2 },
  { code: "DEMO-301", name: "Alcohol 70°", brand: null, kind: "supply", category: "disinfection", presentation: "1 litro", salePrice: null, minStock: 2, targetStock: 6, loaded: 4, counted: 4 },
  { code: "DEMO-302", name: "Clorhexidina 2%", brand: null, kind: "supply", category: "disinfection", presentation: "500 ml", salePrice: null, minStock: 1, targetStock: 4, loaded: 3, counted: 3 },
  { code: "DEMO-303", name: "Toallitas desinfectantes", brand: null, kind: "supply", category: "disinfection", presentation: "Paquete x80", salePrice: null, minStock: 2, targetStock: 6, loaded: 2, counted: 1 },
];

async function seedInventoryDemo() {
  if (process.env.NODE_ENV === "production") {
    console.log("Inventario de demostración: omitido (NODE_ENV=production)");
    return;
  }
  if (process.env.SEED_INVENTORY_DEMO === "0") {
    console.log("Inventario de demostración: omitido (SEED_INVENTORY_DEMO=0)");
    return;
  }
  const existing = await prisma.product.count();
  if (existing > 0) {
    console.log(`Inventario de demostración: omitido (ya hay ${existing} producto(s))`);
    return;
  }
  // El stock de demostración entra por los mismos servicios que usa la app: una
  // compra y un conteo. Así cada unidad tiene su movimiento, como exige el
  // inventario (Product.stock nunca se escribe a mano). Se importan aquí, después
  // de las guardas, para que un problema con ellos no tumbe el resto del seed.
  const { registerPurchase } = await import("../src/services/inventory/purchases.service");
  const { registerStockCount } = await import("../src/services/inventory/stockCounts.service");
  const { clinicDay } = await import("../src/services/inventory/stockFlow.service");

  const user = await prisma.user.findUnique({ where: { email: "inventario@dermicapro.com" }, select: { id: true } });
  if (!user) throw new Error("Falta el usuario de inventario para el inventario de demostración");

  for (const p of DEMO_PRODUCTS) {
    if (p.counted > p.loaded) throw new Error(`${p.code}: un conteo no puede encontrar más de lo cargado`);
  }

  const today = clinicDay(new Date());
  // Todo o nada: si algo falla no quedan fichas sin su carga inicial.
  await prisma.$transaction(async (tx) => {
    const created = [];
    for (const p of DEMO_PRODUCTS) {
      created.push(await tx.product.create({
        data: {
          name: p.name,
          brand: p.brand,
          kind: p.kind,
          category: p.category,
          presentation: p.presentation,
          salePrice: p.salePrice,
          minStock: p.minStock,
          targetStock: p.targetStock,
          barcode: p.code,
          createdById: user.id,
        },
        select: { id: true },
      }));
    }

    await registerPurchase(tx, {
      purchaseDate: new Date(`${today}T00:00:00.000Z`),
      invoiceId: null,
      note: "Carga inicial (datos de demostración)",
      items: created.map((product, i) => ({ productId: product.id, quantity: DEMO_PRODUCTS[i].loaded })),
    }, user.id);

    await registerStockCount(tx, {
      note: "Primer conteo (datos de demostración)",
      items: created.map((product, i) => ({
        productId: product.id,
        expectedStock: DEMO_PRODUCTS[i].loaded,
        countedStock: DEMO_PRODUCTS[i].counted,
      })),
    }, user.id);
  }, { timeout: 30_000 });

  const alerts = DEMO_PRODUCTS.filter(p => p.counted <= p.minStock).length;
  console.log(`Inventario de demostración: ${DEMO_PRODUCTS.length} productos, compra «Carga inicial» y primer conteo (${alerts} en alerta de stock)`);
}

main()
  .catch((e) => {
    console.error("Seed error:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
