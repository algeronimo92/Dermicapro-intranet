import rateLimit from 'express-rate-limit';
import { Request } from 'express';
import jwt from 'jsonwebtoken';

// Decodifica el JWT sin verificarlo solo para extraer el user ID como clave del rate limiter.
// La verificación real sigue ocurriendo en el middleware de autenticación.
function getUserKey(req: Request): string {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) {
    try {
      const decoded = jwt.decode(auth.split(' ')[1]) as { id?: string } | null;
      if (decoded?.id) return `user:${decoded.id}`;
    } catch {
      // fall through to IP
    }
  }
  return `ip:${req.ip ?? 'unknown'}`;
}

// 500 requests por usuario por 15 minutos en producción.
// Cada usuario tiene su propio contador, así toda la clínica en la misma WiFi no comparte el límite.
export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 500,
  skip: () => process.env.NODE_ENV !== 'production',
  keyGenerator: getUserKey,
  validate: { keyGeneratorIpFallback: false },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Demasiadas peticiones',
      message: 'Has excedido el límite de peticiones. Por favor intenta de nuevo más tarde.',
      retryAfter: '15 minutos'
    });
  }
});

// Rate limiter estricto para endpoints de autenticación (por IP, no por usuario).
// Previene fuerza bruta en login.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'production' ? 20 : 200,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Demasiados intentos de autenticación',
      message: 'Has excedido el límite de intentos de inicio de sesión. Por favor intenta de nuevo en 15 minutos.',
      retryAfter: '15 minutos'
    });
  }
});

// Rate limiter para creación de recursos — por usuario autenticado.
export const createLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 100,
  skip: () => process.env.NODE_ENV !== 'production',
  keyGenerator: getUserKey,
  validate: { keyGeneratorIpFallback: false },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Límite de creación excedido',
      message: 'Has excedido el límite de creación de registros. Por favor intenta de nuevo más tarde.',
      retryAfter: '1 hora'
    });
  }
});

// Rate limiter para el catálogo público — por IP, ya que no hay usuario autenticado.
export const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Demasiadas peticiones',
      message: 'Has excedido el límite de peticiones. Por favor intenta de nuevo más tarde.',
      retryAfter: '15 minutos'
    });
  }
});

// Rate limiter para uploads — por usuario autenticado.
// validate.keyGeneratorIpFallback=false: el keyGenerator usa user ID (no IP) en rutas autenticadas.
export const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  skip: () => process.env.NODE_ENV !== 'production',
  keyGenerator: getUserKey,
  validate: { keyGeneratorIpFallback: false },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Límite de subida de archivos excedido',
      message: 'Has excedido el límite de subida de archivos. Por favor intenta de nuevo más tarde.',
      retryAfter: '1 hora'
    });
  }
});

// Rate limiter para fotos del catálogo de productos — contador propio por usuario.
// Cargar el catálogo implica subir una foto por producto, así que no comparte
// el límite de 30/hora con comprobantes y fotos clínicas.
export const productPhotoLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 300,
  skip: () => process.env.NODE_ENV !== 'production',
  keyGenerator: getUserKey,
  validate: { keyGeneratorIpFallback: false },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Límite de subida de fotos de productos excedido',
      message: 'Has subido demasiadas fotos de productos en la última hora. Por favor intenta de nuevo más tarde.',
      retryAfter: '1 hora'
    });
  }
});

// Lecturas de facturas con IA (Gemini) — contador propio por usuario.
// Leer no gasta el cupo de 30 subidas/hora: si lo gastara, una tarde de
// facturas atrasadas dejaría a la persona sin poder guardar ni a mano.
export const invoiceAiReadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  skip: () => process.env.NODE_ENV !== 'production',
  keyGenerator: getUserKey,
  validate: { keyGeneratorIpFallback: false },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
    const minutes = resetTime ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 60_000)) : 60;
    res.status(429).json({
      error: `Llegaste al límite de lecturas con IA por ahora: llena los datos a mano o vuelve a leer en unos ${minutes} minutos.`,
      message: `Podrás volver a leer facturas con IA en unos ${minutes} minutos.`,
      retryAfter: `${minutes} minutos`
    });
  }
});

// "¿Olvidaste tu contraseña?" — por IP. Cuenta también las peticiones que
// responden 200 (que son todas), así nadie puede usarlo para mandar correos en masa.
export const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: process.env.NODE_ENV === 'production' ? 10 : 200,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Demasiadas solicitudes',
      message: 'Pediste demasiados enlaces de recuperación. Intenta de nuevo en una hora.',
      retryAfter: '1 hora'
    });
  }
});

// Rate limiter para la integración con el CRM — por IP: quien llama es otro
// servidor con un token compartido, no un usuario. Holgado para un día de
// agenda cargado más los reintentos, corto para quien pruebe tokens.
export const integrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Demasiadas peticiones',
      message: 'Has excedido el límite de peticiones. Por favor intenta de nuevo más tarde.',
      retryAfter: '15 minutos'
    });
  }
});
