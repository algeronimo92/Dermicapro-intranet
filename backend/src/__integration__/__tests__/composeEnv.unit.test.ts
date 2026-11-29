import { existsSync, readFileSync } from 'fs';
import path from 'path';

/**
 * Producción se despliega con docker-compose.prod-blue.yml / prod-green.yml
 * (scripts/deploy-prod.sh), no con docker-compose.prod.yml. Los tres se
 * desalinearon una vez: blue/green no pasaban SETTINGS_ENCRYPTION_KEY, APP_URL
 * ni el correo, así que la clave de Gemini y la del correo se cifraban con una
 * clave derivada de JWT_SECRET aunque el .env del servidor tuviera la suya.
 */
const ROOT = path.resolve(__dirname, '../../../..');

/** Claves del bloque environment de un servicio (lectura de líneas, sin YAML). */
function environmentKeys(file: string, service: string): string[] {
  const lines = readFileSync(path.join(ROOT, file), 'utf8').split('\n');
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
const available = existsSync(path.join(ROOT, 'docker-compose.prod.yml'));
if (!available && process.env.CI) throw new Error('No están los docker-compose de la raíz del repositorio');
if (!available) console.warn('[composeEnv] SALTADA: no están los docker-compose de la raíz del repositorio');

const prodKeys = available ? environmentKeys('docker-compose.prod.yml', 'backend') : [];

(available ? describe : describe.skip)('variables del backend en producción', () => {
  it('docker-compose.prod.yml trae las que el despliegue necesita', () => {
    expect(prodKeys).toEqual(expect.arrayContaining([
      'DATABASE_URL', 'JWT_SECRET', 'SETTINGS_ENCRYPTION_KEY', 'APP_URL', 'SMTP_HOST', 'MINIO_ENDPOINT',
    ]));
  });

  it.each([
    ['docker-compose.prod-blue.yml', 'backend-blue'],
    ['docker-compose.prod-green.yml', 'backend-green'],
  ])('%s pasa las mismas que docker-compose.prod.yml', (file, service) => {
    expect([...environmentKeys(file, service)].sort()).toEqual([...prodKeys].sort());
  });

  it.each(['docker-compose.prod-blue.yml', 'docker-compose.prod-green.yml'])(
    '%s no arranca sin JWT_SECRET (no firma con una cadena pública)',
    (file) => {
      const text = readFileSync(path.join(ROOT, file), 'utf8');
      expect(text).toMatch(/JWT_SECRET: \$\{JWT_SECRET:\?/);
    },
  );
});
