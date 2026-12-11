-- En una misma devolución pueden salir productos por motivos distintos (unos
-- vencidos, otros dañados): cada línea guarda el suyo. Las devoluciones
-- anteriores quedan con el motivo general de la devolución.
-- AlterTable
ALTER TABLE "supplier_return_items" ADD COLUMN     "reason" "SupplierReturnReason";
