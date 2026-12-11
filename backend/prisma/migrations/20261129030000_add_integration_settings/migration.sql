-- Integraciones con servicios externos configuradas por el admin en
-- Configuración -> Integraciones. La primera: leer con IA (Google Gemini) los
-- datos de la factura de una compra de inventario a partir de su foto o PDF.
--
-- Guarda la clave del servicio (cifrada). Como mail_settings, a propósito no
-- se da ningún GRANT a los roles app_* ni se agrega a constants/dbPrivileges.ts:
-- sólo la leen las rutas de admin y el servidor al llamar al servicio.
-- CreateTable
CREATE TABLE "integration_settings" (
    "key" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "api_key_enc" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by_id" TEXT,

    CONSTRAINT "integration_settings_pkey" PRIMARY KEY ("key")
);
