/**
 * Prepara en el navegador las fotos y PDF de un comprobante antes de leerlos
 * con IA o guardarlos como adjuntos.
 *
 * Por qué: la foto de un celular de 48 MP pasa de los 5 MB que acepta el
 * servidor; antes se subía entera con datos móviles y recién al final llegaba
 * «El archivo supera el límite». Ahora se achica al adjuntarla (la misma copia
 * se lee y se guarda) y, si no se puede, se avisa en el momento, sin subir nada.
 */

/** Tope por archivo de facturas (el mismo de la ruta /invoices). */
export const INVOICE_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Tope de lo que se manda junto a leer (POST /invoices/extract). */
export const INVOICE_MAX_READ_TOTAL_BYTES = 15 * 1024 * 1024;
export const INVOICE_MAX_FILES = 5;

export interface ResizeOptions {
  /** Lado mayor de una foto normal. */
  maxSide: number;
  /** Lado mayor de una imagen alargada (boleta térmica): si se bajara a maxSide quedaría ilegible. */
  elongatedMaxSide: number;
  /** Tope de píxeles: acota las alargadas y las cuadradas. */
  maxPixels: number;
  /** Calidad JPEG. */
  quality: number;
}

/**
 * 2400 px de lado mayor y unos 4,3 MP dejan legible la letra chica de una
 * factura A4 en una foto (≈ 1 a 2 MB en JPEG 0.82). Una boleta larga y angosta
 * se acota por píxeles, no por lado, para que el ancho no quede en 400 px.
 */
export const INVOICE_IMAGE_OPTIONS: ResizeOptions = {
  maxSide: 2400,
  elongatedMaxSide: 4800,
  maxPixels: 2400 * 1800,
  quality: 0.82,
};

/** Tamaño final de una imagen de `width`×`height` (nunca la agranda). */
export function targetSize(width: number, height: number, options: ResizeOptions = INVOICE_IMAGE_OPTIONS) {
  const long = Math.max(width, height);
  const short = Math.max(1, Math.min(width, height));
  const sideCap = long / short >= 2 ? options.elongatedMaxSide : options.maxSide;
  const scale = Math.min(1, sideCap / long, Math.sqrt(options.maxPixels / (width * height)));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

export const formatMegabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

type Kind = 'jpeg' | 'png' | 'pdf';

/** Tipo del archivo por su MIME o, si el celular no lo informa, por la extensión. */
export function invoiceFileKind(file: Pick<File, 'name' | 'type'>): Kind | null {
  const type = file.type.toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg' || type === 'image/pjpeg') return 'jpeg';
  if (type === 'image/png') return 'png';
  if (type === 'application/pdf') return 'pdf';
  if (type) return null;
  const extension = file.name.toLowerCase().split('.').pop();
  if (extension === 'jpg' || extension === 'jpeg') return 'jpeg';
  if (extension === 'png') return 'png';
  if (extension === 'pdf') return 'pdf';
  return null;
}

const jpegName = (name: string) => (/\.[^./\\]+$/.test(name) ? name.replace(/\.[^./\\]+$/, '.jpg') : `${name}.jpg`);

export interface DecodedImage {
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  release: () => void;
}

/** Decodificar y codificar una imagen: el del navegador en la app, uno falso en las pruebas. */
export interface ImageCodec {
  decode: (file: File) => Promise<DecodedImage>;
  encodeJpeg: (image: DecodedImage, width: number, height: number, quality: number) => Promise<Blob>;
}

/**
 * Una sola estrategia de orientación: el navegador aplica la del EXIF al
 * decodificar (createImageBitmap con 'from-image', o <img>, que también la
 * respeta). Nunca se rota a mano encima, para no girarla dos veces.
 */
export const browserImageCodec: ImageCodec = {
  async decode(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
      } catch {
        // Safari en iOS puede no decodificar una foto muy grande así: se prueba con <img>.
      }
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  },

  async encodeJpeg(image, width, height, quality) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Sin canvas');
      // Un PNG con transparencia quedaría negro en JPEG: fondo blanco como el papel.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(image.source, 0, 0, width, height);
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('No se pudo codificar'))), 'image/jpeg', quality);
      });
    } finally {
      // iOS libera la memoria del canvas solo si se le quita el tamaño.
      canvas.width = 0;
      canvas.height = 0;
    }
  },
};

export type PreparedInvoiceFile =
  | { ok: true; file: File; reduced: boolean }
  | { ok: false; error: string };

/**
 * Deja el archivo listo para leer y guardar: PDF tal cual (si cabe), imagen
 * achicada a JPEG. Si achicar falla, se conserva el original cuando cabe en
 * 5 MB; si no cabe, se rechaza con su nombre y peso, sin subir nada.
 */
export async function prepareInvoiceFile(
  file: File,
  codec: ImageCodec = browserImageCodec,
  options: ResizeOptions = INVOICE_IMAGE_OPTIONS,
  maxBytes = INVOICE_MAX_FILE_BYTES,
): Promise<PreparedInvoiceFile> {
  const kind = invoiceFileKind(file);
  const limit = formatMegabytes(maxBytes);
  if (!kind) {
    return { ok: false, error: `«${file.name}» no es JPG, PNG ni PDF. Usa «Tomar foto» o elige una foto o un PDF.` };
  }
  if (kind === 'pdf') {
    return file.size <= maxBytes
      ? { ok: true, file, reduced: false }
      : { ok: false, error: `Este PDF («${file.name}») pesa ${formatMegabytes(file.size)}; el máximo es ${limit}. Tómale foto a cada página o pide el PDF más liviano.` };
  }

  const tooHeavy = {
    ok: false as const,
    error: `La foto «${file.name}» pesa ${formatMegabytes(file.size)} y no se pudo achicar en este equipo; el máximo es ${limit}. Tómala de nuevo con «Tomar foto» o usa una más liviana.`,
  };

  let image: DecodedImage | undefined;
  try {
    image = await codec.decode(file);
    const size = targetSize(image.width, image.height, options);
    // Ya es chica y cabe: no se vuelve a comprimir (perdería nitidez sin ahorrar nada).
    if (size.scale >= 1 && file.size <= maxBytes) return { ok: true, file, reduced: false };
    const blob = await codec.encodeJpeg(image, size.width, size.height, options.quality);
    if (blob.size >= file.size && file.size <= maxBytes) return { ok: true, file, reduced: false };
    if (blob.size > maxBytes) return tooHeavy;
    const reduced = new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
    return { ok: true, file: reduced, reduced: true };
  } catch {
    return file.size <= maxBytes ? { ok: true, file, reduced: false } : tooHeavy;
  } finally {
    image?.release();
  }
}
