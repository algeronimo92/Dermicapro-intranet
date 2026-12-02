import { Request, Response } from 'express';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import prisma from '../config/database';
import {
  assertPackagesFitUnitPrice,
  lockServiceCatalog,
  parseServiceUnitPrice,
} from '../services/servicePackagePricing';

const PACKAGES_ORDER = { sessions: 'asc' as const };

/**
 * La comisión es de cada paquete. Las columnas de comisión del servicio siguen
 * en la tabla sólo hasta que se borren (ver schema.prisma): el catálogo no las
 * devuelve ni las guarda.
 */
const OBSOLETE_SERVICE_FIELDS = {
  commissionType: true,
  commissionRate: true,
  commissionFixedAmount: true,
  commissionNotes: true,
} as const;

export const getServices = async (req: Request, res: Response) => {
  try {
    const includeDeleted = req.query.includeDeleted === 'true';

    const services = await prisma.service.findMany({
      where: includeDeleted ? {} : { deletedAt: null },
      omit: OBSOLETE_SERVICE_FIELDS,
      include: {
        packages: {
          where: includeDeleted ? {} : { deletedAt: null },
          orderBy: PACKAGES_ORDER
        }
      },
      orderBy: { name: 'asc' }
    });
    res.json(services);
  } catch (error: any) {
    logUnexpectedError(req, error);
    res.status(500).json({ message: 'Error al obtener servicios', error: error.message });
  }
};

export const getActiveServices = async (req: Request, res: Response) => {
  try {
    const services = await prisma.service.findMany({
      where: {
        isActive: true,
        deletedAt: null
      },
      omit: OBSOLETE_SERVICE_FIELDS,
      include: {
        packages: {
          where: { isActive: true, deletedAt: null },
          orderBy: PACKAGES_ORDER
        }
      },
      orderBy: { name: 'asc' }
    });
    res.json(services);
  } catch (error: any) {
    logUnexpectedError(req, error);
    res.status(500).json({ message: 'Error al obtener servicios activos', error: error.message });
  }
};

export const getService = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const service = await prisma.service.findUnique({
      where: { id },
      omit: OBSOLETE_SERVICE_FIELDS,
      include: { packages: { orderBy: PACKAGES_ORDER } }
    });

    if (!service) {
      return res.status(404).json({ message: 'Servicio no encontrado' });
    }

    return res.json(service);
  } catch (error: any) {
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al obtener servicio', error: error.message });
  }
};

export const createService = async (req: Request, res: Response) => {
  try {
    const { name, description, icon, isActive } = req.body;

    if (!name) {
      return res.status(400).json({ message: 'El nombre es requerido' });
    }

    // El precio de una sesión suelta es del servicio: sin él no se puede
    // guardar ningún paquete.
    const unitPrice = parseServiceUnitPrice(req.body.unitPrice);

    const service = await prisma.service.create({
      data: {
        name,
        description,
        icon,
        isActive: isActive !== undefined ? isActive : true,
        unitPrice,
      },
      omit: OBSOLETE_SERVICE_FIELDS,
      include: { packages: true }
    });

    return res.status(201).json(service);
  } catch (error: any) {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al crear servicio', error: error.message });
  }
};

export const updateService = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { name, description, icon, isActive } = req.body;

    const existingService = await prisma.service.findUnique({ where: { id }, select: { id: true } });

    if (!existingService) {
      return res.status(404).json({ message: 'Servicio no encontrado' });
    }

    // Activar o renombrar un servicio no toca el precio: sólo se revisa si viene.
    const unitPrice = req.body.unitPrice !== undefined
      ? parseServiceUnitPrice(req.body.unitPrice)
      : undefined;

    const service = await prisma.$transaction(async (tx) => {
      if (unitPrice !== undefined) {
        // El precio por sesión es uno solo para todo el servicio: sus paquetes
        // vigentes llevan la copia y ninguno puede quedar costando más que sus
        // sesiones sueltas. Los ya vendidos no cambian (guardan su foto).
        await lockServiceCatalog(tx, id);
        const packages = await tx.servicePackage.findMany({
          where: { serviceId: id, deletedAt: null },
          select: { label: true, sessions: true, price: true },
        });
        assertPackagesFitUnitPrice(
          unitPrice,
          packages.map((item) => ({ ...item, price: Number(item.price) })),
        );
        await tx.servicePackage.updateMany({
          where: { serviceId: id, deletedAt: null },
          data: { unitPrice },
        });
      }

      return tx.service.update({
        where: { id },
        data: { name, description, icon, isActive, unitPrice },
        omit: OBSOLETE_SERVICE_FIELDS,
        include: { packages: { orderBy: PACKAGES_ORDER } }
      });
    });

    return res.json(service);
  } catch (error: any) {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al actualizar servicio', error: error.message });
  }
};

export const deleteService = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const existingService = await prisma.service.findUnique({ where: { id } });

    if (!existingService) {
      return res.status(404).json({ message: 'Servicio no encontrado' });
    }

    if (existingService.deletedAt) {
      return res.status(400).json({ message: 'El servicio ya está eliminado' });
    }

    // Soft delete en cascada: el servicio y todos sus paquetes
    await prisma.$transaction([
      prisma.service.update({ where: { id }, data: { deletedAt: new Date() } }),
      prisma.servicePackage.updateMany({ where: { serviceId: id, deletedAt: null }, data: { deletedAt: new Date() } })
    ]);

    return res.status(204).send();
  } catch (error: any) {
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al eliminar servicio', error: error.message });
  }
};

export const restoreService = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const existingService = await prisma.service.findUnique({ where: { id } });

    if (!existingService) {
      return res.status(404).json({ message: 'Servicio no encontrado' });
    }

    if (!existingService.deletedAt) {
      return res.status(400).json({ message: 'El servicio no está eliminado' });
    }

    const service = await prisma.service.update({
      where: { id },
      data: { deletedAt: null },
      omit: OBSOLETE_SERVICE_FIELDS,
      include: { packages: { orderBy: PACKAGES_ORDER } }
    });

    return res.json(service);
  } catch (error: any) {
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al restaurar servicio', error: error.message });
  }
};
