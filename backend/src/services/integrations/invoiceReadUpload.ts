import { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { INVOICE_FILE_TYPES, INVOICE_FILE_TYPES_TEXT } from '../../constants/invoiceFiles';
import { AppError } from '../../middlewares/errorHandler';
import { MAX_READ_FILE_BYTES, MAX_READ_FILES } from './invoiceExtraction.service';


// Mensajes propios: los genéricos de errorHandler hablan del límite de subida
// general (10 MB), no del de esta lectura, y «Campo de archivo inesperado» no
// le dice nada a quien está en el celular.
const MULTER_MESSAGES: Record<string, string> = {
  LIMIT_FILE_SIZE: 'Cada archivo puede pesar hasta 5 MB. Toma la foto más cerca o sube el PDF.',
  LIMIT_FILE_COUNT: `Se pueden leer hasta ${MAX_READ_FILES} archivos del mismo comprobante.`,
  // Un navegador con la versión anterior de la pantalla manda el campo `file`.
  LIMIT_UNEXPECTED_FILE: `Se pueden leer hasta ${MAX_READ_FILES} archivos del mismo comprobante. Si ves este aviso con menos archivos, recarga la página.`,
  LIMIT_FIELD_COUNT: 'Demasiados datos en el formulario.',
  LIMIT_FIELD_VALUE: 'Un dato del formulario es demasiado largo.',
  LIMIT_PART_COUNT: 'Demasiados datos en el formulario.',
};

/**
 * Archivos (campo `files`, en orden) para leer con IA. `fields` son los campos
 * de texto admitidos además de los archivos (la prueba del admin manda clave y
 * modelo; el formulario, ninguno). El total de 15 MB se revisa después, en
 * prepareFilesForReading, porque multer sólo limita cada archivo.
 */
export function invoiceReadUpload(fields: number): RequestHandler {
  const upload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    // busboy da por superado `parts` cuando el conteo LLEGA al límite (++parts === parts),
    // no cuando lo pasa: con exactamente 5 archivos respondía «Demasiados datos». De ahí el +1.
    limits: { fileSize: MAX_READ_FILE_BYTES, files: MAX_READ_FILES, fields, fieldSize: 1000, parts: MAX_READ_FILES + fields + 1 },
    fileFilter: (_req, file, callback) => {
      if (!INVOICE_FILE_TYPES.has(file.mimetype)) {
        return callback(new AppError(`Solo se pueden leer ${INVOICE_FILE_TYPES_TEXT}`, 400));
      }
      callback(null, true);
    },
  }).array('files', MAX_READ_FILES);

  return (req: Request, res: Response, next: NextFunction) => {
    upload(req, res, (error: unknown) => {
      if (error instanceof multer.MulterError) {
        return next(new AppError(MULTER_MESSAGES[error.code] ?? 'No se pudieron recibir los archivos', 400));
      }
      next(error as Error | undefined);
    });
  };
}
