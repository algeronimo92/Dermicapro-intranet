import { Request, Response } from 'express';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import prisma from '../config/database';
import { parseCabinCommissions, parsePackageCommission, touchesCommission } from '../services/commission.service';
import { lockServiceCatalog, resolvePackagePricing, touchesPricing } from '../services/servicePackagePricing';

/**
 * Precio por sesión del servicio, con el turno tomado: el paquete se guarda con
 * esa copia y nadie puede cambiarla en el servicio hasta que termine.
 */
async function lockedServiceUnitPrice(
  tx: Parameters<typeof lockServiceCatalog>[0],
  serviceId: string,
): Promise<number | null> {
  await lockServiceCatalog(tx, serviceId);
  const service = await tx.service.findUnique({ where: { id: serviceId }, select: { unitPrice: true } });
  if (!service) throw new AppError('Servicio no encontrado', 404);
  return service.unitPrice === null ? null : Number(service.unitPrice);
}

export const getPackagesByService = async (req: Request, res: Response) => {
  try {
    const { serviceId } = req.params;
    const includeDeleted = req.query.includeDeleted === 'true';

    const packages = await prisma.servicePackage.findMany({
      where: {
        serviceId,
        ...(includeDeleted ? {} : { deletedAt: null })
      },
      orderBy: { sessions: 'asc' }
    });

    return res.json(packages);
  } catch (error: any) {
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al obtener paquetes', error: error.message });
  }
};

export const createPackage = async (req: Request, res: Response) => {
  try {
    const { serviceId } = req.params;
    const { label, isActive } = req.body;

    const servicePackage = await prisma.$transaction(async (tx) => {
      const pricing = resolvePackagePricing(req.body, await lockedServiceUnitPrice(tx, serviceId));
      // La comisión es de este paquete: va completa, no se hereda del servicio.
      const commission = { ...parsePackageCommission(req.body), ...parseCabinCommissions(req.body) };

      return tx.servicePackage.create({
        data: {
          serviceId,
          ...pricing,
          label: label || null,
          isActive: isActive !== undefined ? isActive : true,
          ...commission,
        }
      });
    });

    return res.status(201).json(servicePackage);
  } catch (error: any) {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al crear paquete', error: error.message });
  }
};

export const updatePackage = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { label, isActive } = req.body;

    const existingPackage = await prisma.servicePackage.findUnique({ where: { id } });
    if (!existingPackage) {
      return res.status(404).json({ message: 'Paquete no encontrado' });
    }

    // Sólo se revisa lo que la petición toca: activar o renombrar un paquete no
    // debe fallar por su precio ni por su comisión. Si toca la comisión, llega
    // completa (ya no hay un "vacío = hereda del servicio").
    const commission = {
      ...(touchesCommission(req.body) ? parsePackageCommission(req.body) : {}),
      // Los cuadros de cabina: cada uno sólo si la petición lo trae.
      ...parseCabinCommissions(req.body),
    };

    const servicePackage = await prisma.$transaction(async (tx) => {
      const pricing = touchesPricing(req.body)
        ? resolvePackagePricing(req.body, await lockedServiceUnitPrice(tx, existingPackage.serviceId), {
            sessions: existingPackage.sessions,
            price: Number(existingPackage.price),
          })
        : {};

      return tx.servicePackage.update({
        where: { id },
        data: {
          ...pricing,
          label: label !== undefined ? label : undefined,
          isActive,
          ...commission,
        }
      });
    });

    return res.json(servicePackage);
  } catch (error: any) {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al actualizar paquete', error: error.message });
  }
};

export const deletePackage = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const existingPackage = await prisma.servicePackage.findUnique({ where: { id } });
    if (!existingPackage) {
      return res.status(404).json({ message: 'Paquete no encontrado' });
    }

    if (existingPackage.deletedAt) {
      return res.status(400).json({ message: 'El paquete ya está eliminado' });
    }

    await prisma.servicePackage.update({
      where: { id },
      data: { deletedAt: new Date() }
    });

    return res.status(204).send();
  } catch (error: any) {
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al eliminar paquete', error: error.message });
  }
};

export const restorePackage = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const existingPackage = await prisma.servicePackage.findUnique({ where: { id } });
    if (!existingPackage) {
      return res.status(404).json({ message: 'Paquete no encontrado' });
    }

    if (!existingPackage.deletedAt) {
      return res.status(400).json({ message: 'El paquete no está eliminado' });
    }

    // Mientras estuvo eliminado no siguió los cambios de precio del servicio:
    // vuelve con el precio por sesión de hoy, y sólo si su precio aún cabe.
    const servicePackage = await prisma.$transaction(async (tx) => {
      const unitPrice = await lockedServiceUnitPrice(tx, existingPackage.serviceId);
      const pricing = unitPrice === null
        ? {}
        : resolvePackagePricing({}, unitPrice, {
            sessions: existingPackage.sessions,
            price: Number(existingPackage.price),
          });

      return tx.servicePackage.update({
        where: { id },
        data: { ...pricing, deletedAt: null }
      });
    });

    return res.json(servicePackage);
  } catch (error: any) {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logUnexpectedError(req, error);
    return res.status(500).json({ message: 'Error al restaurar paquete', error: error.message });
  }
};
