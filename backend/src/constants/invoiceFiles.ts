/**
 * Adjuntos de facturas: los que Gemini puede leer y el navegador puede guardar.
 * El formulario convierte a JPEG cualquier otra foto (AVIF, GIF, BMP, TIFF…);
 * HEIC/HEIF/WebP llegan tal cual cuando el navegador no puede convertirlas
 * (una HEIC del iPhone en Chrome). El contenido real se comprueba con hasMagicBytes.
 */
export const INVOICE_FILE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf',
]);

export const INVOICE_FILE_TYPES_TEXT = 'fotos (JPG, PNG, WebP, HEIC) y PDF';
