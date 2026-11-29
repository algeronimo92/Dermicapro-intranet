import express, { NextFunction, Request, Response } from 'express';
import type { AddressInfo } from 'net';
import { AppError } from '../../../middlewares/errorHandler';
import { invoiceReadUpload } from '../invoiceReadUpload';
import { MAX_READ_FILES } from '../invoiceExtraction.service';

jest.mock('uuid', () => ({ v4: () => 'test-upload-id' }));
jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../gemini.client', () => ({}));
jest.mock('../invoiceAi.service', () => ({}));

/** Sube por multipart real (busboy), que es donde vivía el error del límite de partes. */
async function post(fields: number, files: { name: string; type: string; body: Buffer }[], extra: Record<string, string> = {}) {
  const app = express();
  app.post('/read', invoiceReadUpload(fields), (req: Request, res: Response) => {
    res.json({ files: ((req.files ?? []) as Express.Multer.File[]).map(f => f.mimetype), body: req.body });
  });
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error instanceof AppError ? error.statusCode : 500).json({ error: (error as Error).message });
  });
  const server = app.listen(0);
  try {
    const form = new FormData();
    for (const [key, value] of Object.entries(extra)) form.append(key, value);
    for (const file of files) form.append('files', new Blob([new Uint8Array(file.body)], { type: file.type }), file.name);
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/read`, { method: 'POST', body: form });
    return { status: response.status, json: await response.json() as { files?: string[]; error?: string } };
  } finally {
    server.close();
  }
}

const jpeg = { name: 'f.jpg', type: 'image/jpeg', body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) };

describe('invoiceReadUpload', () => {
  it('acepta exactamente el máximo de archivos (antes respondía «Demasiados datos» con 5)', async () => {
    const result = await post(0, Array.from({ length: MAX_READ_FILES }, () => jpeg));
    expect(result.status).toBe(200);
    expect(result.json.files).toHaveLength(MAX_READ_FILES);
  });

  it('la prueba del admin (clave y modelo) también admite el máximo de archivos', async () => {
    const result = await post(2, Array.from({ length: MAX_READ_FILES }, () => jpeg), { apiKey: 'AIza-x', model: 'gemini-3.8-flash' });
    expect(result.status).toBe(200);
    expect(result.json.files).toHaveLength(MAX_READ_FILES);
  });

  it('uno más que el máximo se rechaza con un mensaje claro', async () => {
    const result = await post(0, Array.from({ length: MAX_READ_FILES + 1 }, () => jpeg));
    expect(result.status).toBe(400);
    expect(result.json.error).toMatch(/hasta 5 archivos/);
  });

  it('acepta fotos HEIC, HEIF y WebP (el contenido real se revisa después)', async () => {
    const result = await post(0, [
      { name: 'IMG.HEIC', type: 'image/heic', body: Buffer.from('x') },
      { name: 'a.heif', type: 'image/heif', body: Buffer.from('x') },
      { name: 'a.webp', type: 'image/webp', body: Buffer.from('x') },
    ]);
    expect(result.json.files).toEqual(['image/heic', 'image/heif', 'image/webp']);
  });

  it('rechaza lo que no es foto ni PDF', async () => {
    const result = await post(0, [{ name: 'a.xlsx', type: 'application/vnd.ms-excel', body: Buffer.from('x') }]);
    expect(result.status).toBe(400);
    expect(result.json.error).toMatch(/fotos \(JPG, PNG, WebP, HEIC\) y PDF/);
  });
});
