import { Request, Response, NextFunction } from 'express';

// Se tacha por patrón y no por nombre exacto: con nombres exactos quedaban en
// claro `apiKey` (la clave de Gemini), `newPassword`, `currentPassword`,
// `refreshToken`... cada vez que esas peticiones respondían con error (basta
// una sesión vencida al pulsar «Guardar»), y los logs terminan en Loki.
const SENSITIVE_PATTERN = /password|pass|secret|token|key|authorization|cookie/i;
// `pin` exacto: como patrón taparía campos inocentes como `shipping`.
const SENSITIVE_EXACT = new Set(['pin']);
// Rutas cuyo cuerpo nunca se registra, ni de ida ni de vuelta: llevan claves,
// contraseñas o tokens en campos que pueden no seguir el patrón.
const BODILESS_PREFIXES = ['/api/settings/integrations', '/api/auth'];
const MAX_BODY_LENGTH = 2000;
const MAX_DEPTH = 8;
const REDACTED = '[REDACTED]';

const isSensitiveKey = (key: string) => SENSITIVE_PATTERN.test(key) || SENSITIVE_EXACT.has(key.toLowerCase());

export function sanitize(value: unknown, depth = 0): unknown {
  if (!value || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[…]';
  // Los arreglos siguen siendo arreglos (antes se volvían objetos {0: …, 1: …}).
  if (Array.isArray(value)) return value.map(item => sanitize(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      isSensitiveKey(k) ? REDACTED : sanitize(v, depth + 1),
    ])
  );
}

/** ¿La ruta es de las que nunca registran cuerpos? Mira la ruta completa, sin la consulta. */
export function isBodilessPath(originalUrl: string): boolean {
  const path = originalUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return BODILESS_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
}

function truncate(data: unknown): unknown {
  const str = JSON.stringify(data);
  if (str === undefined || str.length <= MAX_BODY_LENGTH) return data;
  return { _truncated: true, _length: str.length, _preview: str.slice(0, MAX_BODY_LENGTH) };
}

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  // El scrape de Prometheus llega cada 15s; loguearlo sólo llenaría Loki de ruido.
  if (req.path === '/metrics') return next();

  const startAt = process.hrtime();
  const originalJson = res.json.bind(res);
  let responseBody: unknown;
  // Se toma ahora: al terminar, req.url puede ser relativo al router que atendió.
  const originalUrl = req.originalUrl;

  res.json = function (body: unknown) {
    responseBody = body;
    return originalJson(body);
  };

  res.on('finish', () => {
    const [sec, ns] = process.hrtime(startAt);
    const durationMs = Math.round(sec * 1000 + ns / 1e6);
    const isError = res.statusCode >= 400;

    const entry: Record<string, unknown> = {
      event: 'http_request',
      request_id: req.id,
      method: req.method,
      uri: originalUrl,
      status: res.statusCode,
      duration_ms: durationMs,
      ip: req.ip,
    };

    // Los cuerpos sólo se registran cuando algo falló. En una petición correcta
    // no aportan nada para depurar y en cambio vuelcan datos clínicos (nombres,
    // DNI, teléfonos, historias) en los logs, que acaban indexados en Loki y
    // visibles para cualquiera con acceso a Grafana.
    if (isError && !isBodilessPath(originalUrl)) {
      if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
        entry.request_body = truncate(sanitize(req.body));
      }

      if (responseBody !== undefined) {
        entry.response_body = JSON.stringify(truncate(sanitize(responseBody)));
      }
    }

    if (isError) {
      console.error(JSON.stringify(entry));
    } else {
      console.log(JSON.stringify(entry));
    }
  });

  next();
}
