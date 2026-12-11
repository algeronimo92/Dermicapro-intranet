import { describe, expect, it } from '@jest/globals';
import {
  INVOICE_IMAGE_OPTIONS,
  INVOICE_MAX_FILE_BYTES,
  canPreview,
  invoiceFileKind,
  prepareInvoiceFile,
  rawImageType,
  targetSize,
  type DecodedImage,
  type ImageCodec,
} from '../imageResize';

const MB = 1024 * 1024;

/** Un File de `size` bytes sin reservar esa memoria de verdad. */
function fakeFile(name: string, type: string, size: number): File {
  const file = new File(['x'], name, { type, lastModified: 1700000000000 });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

function codec(width: number, height: number, encodedSize: number, failDecode = false) {
  const released: string[] = [];
  const calls: { width: number; height: number; quality: number }[] = [];
  const fake: ImageCodec = {
    decode: async file => {
      if (failDecode) throw new Error('decode');
      const image: DecodedImage = { source: {} as ImageBitmap, width, height, release: () => released.push(file.name) };
      return image;
    },
    encodeJpeg: async (_image, w, h, quality) => {
      calls.push({ width: w, height: h, quality });
      const blob = new Blob(['y'], { type: 'image/jpeg' });
      Object.defineProperty(blob, 'size', { value: encodedSize });
      return blob;
    },
  };
  return { fake, released, calls };
}

describe('targetSize', () => {
  it('lleva una foto 4:3 de 12 MP a 2400 px de lado mayor', () => {
    expect(targetSize(4000, 3000)).toMatchObject({ width: 2400, height: 1800 });
    expect(targetSize(3000, 4000)).toMatchObject({ width: 1800, height: 2400 });
  });

  it('una de 48 MP queda igual de acotada', () => {
    const size = targetSize(8000, 6000);
    expect(size.width).toBe(2400);
    expect(size.height).toBe(1800);
  });

  it('nunca agranda una imagen chica', () => {
    expect(targetSize(1200, 900)).toEqual({ width: 1200, height: 900, scale: 1 });
  });

  it('una boleta larga y angosta se acota por píxeles, no por lado: el ancho sigue legible', () => {
    const size = targetSize(3000, 12000);
    expect(size.height).toBeGreaterThan(2400);
    expect(size.height).toBeLessThanOrEqual(INVOICE_IMAGE_OPTIONS.elongatedMaxSide);
    expect(size.width).toBeGreaterThan(1000);
    expect(size.width * size.height).toBeLessThanOrEqual(INVOICE_IMAGE_OPTIONS.maxPixels + 5000);
  });

  it('una imagen cuadrada no pasa del tope de píxeles', () => {
    const size = targetSize(3000, 3000);
    expect(size.width * size.height).toBeLessThanOrEqual(INVOICE_IMAGE_OPTIONS.maxPixels + 5000);
  });
});

describe('invoiceFileKind', () => {
  it('reconoce por tipo y, si el celular no lo informa, por extensión', () => {
    expect(invoiceFileKind({ name: 'a.jpg', type: 'image/jpeg' })).toBe('jpeg');
    expect(invoiceFileKind({ name: 'a.PNG', type: '' })).toBe('png');
    expect(invoiceFileKind({ name: 'factura.pdf', type: 'application/pdf' })).toBe('pdf');
    expect(invoiceFileKind({ name: 'foto.jpeg', type: '' })).toBe('jpeg');
    expect(invoiceFileKind({ name: 'foto.JPEG', type: 'application/octet-stream' })).toBe('jpeg');
  });

  it('cualquier otra foto es una imagen a convertir, también sin tipo informado', () => {
    for (const [name, type] of [['foto.heic', 'image/heic'], ['IMG_1234.HEIC', ''], ['foto.webp', ''], ['scan.tiff', 'image/tiff'],
      ['captura.avif', 'image/avif'], ['logo.gif', 'image/gif'], ['scan.bmp', 'image/bmp'], ['raro.xyz', 'image/x-nueva']]) {
      expect(invoiceFileKind({ name, type })).toBe('image');
    }
    expect(invoiceFileKind({ name: 'planilla.xlsx', type: 'application/vnd.ms-excel' })).toBeNull();
    expect(invoiceFileKind({ name: 'sin-extension', type: '' })).toBeNull();
  });
});

describe('prepareInvoiceFile', () => {
  it('achica una foto grande a JPEG y conserva el nombre con .jpg', async () => {
    const { fake, released, calls } = codec(8000, 6000, 1.4 * MB);
    const result = await prepareInvoiceFile(fakeFile('IMG_001.png', 'image/png', 14 * MB), fake);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reduced).toBe(true);
    expect(result.file.name).toBe('IMG_001.jpg');
    expect(result.file.type).toBe('image/jpeg');
    expect(result.file.lastModified).toBe(1700000000000);
    expect(calls).toEqual([{ width: 2400, height: 1800, quality: INVOICE_IMAGE_OPTIONS.quality }]);
    expect(released).toEqual(['IMG_001.png']);
  });

  it('una foto chica que ya cabe no se vuelve a comprimir', async () => {
    const { fake, calls } = codec(1600, 1200, 0.1 * MB);
    const original = fakeFile('chica.jpg', 'image/jpeg', 0.6 * MB);
    const result = await prepareInvoiceFile(original, fake);
    expect(result).toEqual({ ok: true, file: original, reduced: false });
    expect(calls).toHaveLength(0);
  });

  it('si comprimir no ahorra nada y el original cabe, se queda el original', async () => {
    const { fake } = codec(4000, 3000, 3 * MB);
    const original = fakeFile('ya-comprimida.jpg', 'image/jpeg', 2 * MB);
    expect(await prepareInvoiceFile(original, fake)).toEqual({ ok: true, file: original, reduced: false });
  });

  it('si no se puede decodificar (Safari con 48 MP) y el original cabe, se conserva', async () => {
    const { fake } = codec(0, 0, 0, true);
    const original = fakeFile('rara.jpg', 'image/jpeg', 4 * MB);
    expect(await prepareInvoiceFile(original, fake)).toEqual({ ok: true, file: original, reduced: false });
  });

  it('si no se puede achicar y pasa de 5 MB, se rechaza con nombre y peso, sin subir nada', async () => {
    const { fake } = codec(0, 0, 0, true);
    const result = await prepareInvoiceFile(fakeFile('enorme.jpg', 'image/jpeg', 9 * MB), fake);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('«enorme.jpg»');
    expect(result.error).toContain('9.0 MB');
    expect(result.error).toContain('5.0 MB');
  });

  it('si aun achicada pasa del tope, se rechaza', async () => {
    const { fake } = codec(8000, 6000, INVOICE_MAX_FILE_BYTES + 1);
    const result = await prepareInvoiceFile(fakeFile('ruidosa.jpg', 'image/jpeg', 20 * MB), fake);
    expect(result.ok).toBe(false);
  });

  it('un PDF pasa tal cual si cabe y, si no, explica qué hacer', async () => {
    const { fake, calls } = codec(0, 0, 0);
    const pdf = fakeFile('factura.pdf', 'application/pdf', 2 * MB);
    expect(await prepareInvoiceFile(pdf, fake)).toEqual({ ok: true, file: pdf, reduced: false });
    const heavy = await prepareInvoiceFile(fakeFile('pesado.pdf', 'application/pdf', 7 * MB), fake);
    expect(heavy.ok).toBe(false);
    if (!heavy.ok) {
      expect(heavy.error).toContain('Este PDF («pesado.pdf») pesa 7.0 MB');
      expect(heavy.error).toContain('Tómale foto a cada página');
    }
    expect(calls).toHaveLength(0);
  });

  it('un PDF o una foto que el equipo informa sin tipo real se envía con su tipo canónico', async () => {
    for (const [name, type, expected] of [['factura.pdf', 'application/octet-stream', 'application/pdf'], ['foto.JPG', '', 'image/jpeg'],
      ['foto.jpg', 'image/pjpeg', 'image/jpeg'], ['captura.png', 'application/octet-stream', 'image/png']]) {
      const result = await prepareInvoiceFile(fakeFile(name, type, MB / 2), codec(800, 600, MB).fake);
      if (!result.ok) throw new Error(`${name} debía aceptarse`);
      expect([result.file.name, result.file.type]).toEqual([name, expected]);
    }
  });

  it('rechaza lo que no es foto ni PDF', async () => {
    const result = await prepareInvoiceFile(fakeFile('planilla.xlsx', 'application/vnd.ms-excel', MB), codec(1, 1, 1).fake);
    expect(result).toEqual({ ok: false, error: expect.stringContaining('no es una foto ni un PDF') });
  });

  it('una HEIC, WebP o TIFF que el navegador abre se convierte siempre a JPEG, aunque sea chica', async () => {
    for (const [name, type] of [['IMG_0001.HEIC', 'image/heic'], ['foto.webp', 'image/webp'], ['scan.tif', 'image/tiff']]) {
      const { fake, calls, released } = codec(800, 600, MB / 4);
      const result = await prepareInvoiceFile(fakeFile(name, type, MB / 2), fake);
      expect(result).toEqual({ ok: true, file: expect.any(File), reduced: true });
      if (!result.ok) throw new Error('debía aceptarse');
      expect(result.file.type).toBe('image/jpeg');
      expect(result.file.name).toMatch(/\.jpg$/);
      expect(calls).toEqual([{ width: 800, height: 600, quality: INVOICE_IMAGE_OPTIONS.quality }]);
      expect(released).toEqual([name]);
    }
  });

  it('una HEIC que este navegador no abre (Chrome) va tal cual, con su tipo aunque el equipo no lo informe', async () => {
    const result = await prepareInvoiceFile(fakeFile('IMG_0001.HEIC', '', 2 * MB), codec(1, 1, 1, true).fake);
    if (!result.ok) throw new Error('debía aceptarse');
    expect(result).toMatchObject({ ok: true, reduced: false });
    expect(result.file.type).toBe('image/heic');
    expect(result.file.name).toBe('IMG_0001.HEIC');
  });

  it('si no se puede abrir y pasa de 5 MB, o el servidor no la acepta tal cual, se explica qué hacer', async () => {
    const heavy = await prepareInvoiceFile(fakeFile('IMG_0002.heic', 'image/heic', 7 * MB), codec(1, 1, 1, true).fake);
    expect(heavy).toEqual({ ok: false, error: expect.stringContaining('Ábrela en Safari') });
    const tiff = await prepareInvoiceFile(fakeFile('scan.tiff', 'image/tiff', MB), codec(1, 1, 1, true).fake);
    expect(tiff).toEqual({ ok: false, error: expect.stringContaining('Guárdala como JPG o PNG') });
  });

  it('si convertida a JPEG aún pasa del tope, se rechaza', async () => {
    const result = await prepareInvoiceFile(fakeFile('enorme.heic', 'image/heic', 4 * MB), codec(4000, 3000, 6 * MB).fake);
    expect(result).toEqual({ ok: false, error: expect.stringContaining('aun convertida a JPG') });
  });
});

describe('rawImageType y canPreview', () => {
  it('reconoce las fotos que se pueden mandar sin convertir', () => {
    expect(rawImageType({ name: 'a.HEIC', type: '' })).toBe('image/heic');
    expect(rawImageType({ name: 'a.bin', type: 'image/heif' })).toBe('image/heif');
    expect(rawImageType({ name: 'a.webp', type: '' })).toBe('image/webp');
    expect(rawImageType({ name: 'a.tiff', type: 'image/tiff' })).toBeNull();
  });

  it('no intenta miniatura de una HEIC (Chrome la mostraría rota)', () => {
    expect(canPreview({ type: 'image/jpeg' })).toBe(true);
    expect(canPreview({ type: 'image/heic' })).toBe(false);
    expect(canPreview({ type: 'application/pdf' })).toBe(false);
  });
});
