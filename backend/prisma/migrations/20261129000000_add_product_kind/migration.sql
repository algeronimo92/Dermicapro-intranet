-- El inventario controla también los insumos de clínica (guantes, jeringas,
-- desinfectantes...), no sólo los productos de venta. Cada producto dice de qué
-- tipo es, los insumos tienen sus categorías y el precio de venta pasa a ser
-- opcional: por ahora el inventario sólo lleva stock.
-- CreateEnum
CREATE TYPE "ProductKind" AS ENUM ('retail', 'supply');

-- AlterEnum
ALTER TYPE "ProductCategory" ADD VALUE 'disposable';
ALTER TYPE "ProductCategory" ADD VALUE 'injectable';
ALTER TYPE "ProductCategory" ADD VALUE 'disinfection';

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "kind" "ProductKind" NOT NULL DEFAULT 'retail',
ALTER COLUMN "sale_price" DROP NOT NULL;
