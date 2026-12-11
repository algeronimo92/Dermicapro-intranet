import { existsSync, readFileSync } from 'fs';
import path from 'path';

/**
 * Producción se despliega con docker-compose.prod-app.yml (scripts/deploy-prod.sh,
 * un color a la vez). El contenedor sólo ve las variables declaradas en su
 * bloque environment: una vez faltaron SETTINGS_ENCRYPTION_KEY, APP_URL y el
 * correo, y la clave de Gemini y la del correo se cifraron con una clave
 * derivada de JWT_SECRET aunque el .env del servidor tuviera la suya.
 */
const ROOT = path.resolve(__dirname, '../../../..');
const APP_COMPOSE = 'docker-compose.prod-app.yml';

/** Claves del bloque environment de un servicio (lectura de líneas, sin YAML). */
function environmentKeys(file: string, service: string): string[] {
  const lines = readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/);
  const start = lines.findIndex(l => l === `  ${service}:`);
  if (start < 0) throw new Error(`${file}: no está el servicio ${service}`);
  const keys: string[] = [];
  let inEnv = false;
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line) || /^\S/.test(line)) break; // siguiente servicio o sección
    if (/^ {4}environment:\s*$/.test(line)) { inEnv = true; continue; }
    if (inEnv && /^ {4}\S/.test(line)) break; // siguiente clave del servicio
    const match = inEnv && line.match(/^ {6}([A-Z][A-Z0-9_]*):/);
    if (match) keys.push(match[1]);
  }
  return keys;
}

// Dentro del contenedor del backend (make test) sólo está backend/: ahí no hay
// nada que comparar. En CI el repositorio entero está y la prueba no se salta.
const available = existsSync(path.join(ROOT, APP_COMPOSE));
if (!available && process.env.CI) throw new Error('No están los docker-compose de la raíz del repositorio');
if (!available) console.warn('[composeEnv] SALTADA: no están los docker-compose de la raíz del repositorio');

(available ? describe : describe.skip)('docker-compose.prod-app.yml', () => {
  const text = () => readFileSync(path.join(ROOT, APP_COMPOSE), 'utf8');

  it('pasa al backend las variables que el despliegue necesita', () => {
    expect(environmentKeys(APP_COMPOSE, 'backend')).toEqual(expect.arrayContaining([
      'DATABASE_URL', 'JWT_SECRET', 'METRICS_TOKEN', 'SETTINGS_ENCRYPTION_KEY', 'APP_URL',
      'SMTP_HOST', 'SMTP_PASS', 'MAIL_FROM', 'MINIO_ENDPOINT', 'MINIO_SECRET_KEY',
      'GOOGLE_OAUTH_CLIENT_ID', 'MAIL_OAUTH_REDIRECT_URI',
    ]));
  });

  it('no arranca sin JWT_SECRET (no firma con una cadena pública)', () => {
    expect(text()).toMatch(/JWT_SECRET: \$\{JWT_SECRET:\?/);
  });

  it('no arranca sin COLOR y nombra los contenedores por color', () => {
    // deploy-prod.sh, Prometheus y Alloy encuentran el backend por estos nombres.
    expect(text()).toMatch(/\$\{COLOR:\?/);
    expect(text()).toContain('container_name: dermicapro-backend-${COLOR}');
    expect(text()).toContain('container_name: dermicapro-frontend-${COLOR}');
    expect(text()).toContain('BACKEND_URL: http://dermicapro-backend-${COLOR}:5000');
  });

  it('no publica rutas en Traefik (el dominio sólo lo sirve deploy-prod.sh)', () => {
    expect(text()).not.toMatch(/traefik\.(enable=true|http\.routers)/);
  });
});
