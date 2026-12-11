import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config/env';
import { Request, Response, NextFunction } from 'express';
import sharp from 'sharp';

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, config.upload.directory);
  },
  filename: (_req, file, cb) => {
    const uniqueName = `${uuidv4()}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  },
});

const imageOnlyFilter = (
  _req: Express.Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) => {
  const allowedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Tipo de archivo no válido. Solo se permiten imágenes JPEG, PNG y WebP'));
  }
};

const receiptFilter = (
  _req: Express.Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) => {
  const allowedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Tipo de archivo no válido. Solo se permiten JPEG, PNG, WebP o PDF'));
  }
};

// For image-only uploads (treatment photos, user photos)
export const upload = multer({
  storage,
  fileFilter: imageOnlyFilter,
  limits: { fileSize: config.upload.maxFileSize },
});

// For receipt uploads (images + PDFs)
export const receiptUpload = multer({
  storage,
  fileFilter: receiptFilter,
  limits: { fileSize: config.upload.maxFileSize },
});

// Tope del comprobante que envía el CRM: su formulario admite hasta 10 MB, más
// que el límite general del ERP, y rechazarlo aquí dejaría la cita sin pago.
export const CRM_RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

// For the receipt the CRM attaches to an appointment (images + PDFs)
export const crmReceiptUpload = multer({
  storage,
  fileFilter: receiptFilter,
  limits: { fileSize: CRM_RECEIPT_MAX_BYTES, files: 1 },
});

// Magic bytes for each MIME type
const MAGIC: Record<string, { offset: number; bytes: number[] }[]> = {
  'image/jpeg': [{ offset: 0, bytes: [0xFF, 0xD8, 0xFF] }],
  'image/jpg':  [{ offset: 0, bytes: [0xFF, 0xD8, 0xFF] }],
  'image/png':  [{ offset: 0, bytes: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] }],
  'image/webp': [
    { offset: 0, bytes: [0x52, 0x49, 0x46, 0x46] },
    { offset: 8, bytes: [0x57, 0x45, 0x42, 0x50] },
  ],
  'application/pdf': [{ offset: 0, bytes: [0x25, 0x50, 0x44, 0x46] }],
};

// HEIC/HEIF (fotos del iPhone) son contenedores ISO-BMFF: «ftyp» en el byte 4
// y la marca en el 8. Las marcas varían por equipo, por eso no van en MAGIC.
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'mif2', 'msf1', 'heif']);
const HEIF_TYPES = new Set(['image/heic', 'image/heif']);
const HEIF_HEADER_BYTES = 12;

function isHeif(buffer: Buffer): boolean {
  return buffer.length >= HEIF_HEADER_BYTES
    && buffer.toString('latin1', 4, 8) === 'ftyp'
    && HEIF_BRANDS.has(buffer.toString('latin1', 8, 12));
}

export function hasMagicBytes(buffer: Buffer, mimetype: string): boolean {
  if (HEIF_TYPES.has(mimetype)) return isHeif(buffer);
  const checks = MAGIC[mimetype];
  return !checks || checks.every(({ offset, bytes }) =>
    bytes.every((byte, index) => buffer[offset + index] === byte)
  );
}

function checkMagicBytes(filePath: string, mimetype: string): boolean {
  const checks = MAGIC[mimetype];
  if (!checks && !HEIF_TYPES.has(mimetype)) return true;
  try {
    const needed = checks ? Math.max(...checks.map(c => c.offset + c.bytes.length)) : HEIF_HEADER_BYTES;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(needed);
    fs.readSync(fd, buf, 0, needed, 0);
    fs.closeSync(fd);
    return hasMagicBytes(buf, mimetype);
  } catch {
    return false;
  }
}

function safeDelete(filePath: string) {
  try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* ignore */ }
}

// Middleware applied after multer: validates magic bytes + converts images to WebP
export const processUpload = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const files = req.files
    ? (req.files as Express.Multer.File[])
    : req.file
    ? [req.file]
    : [];

  if (files.length === 0) return next();

  for (const file of files) {
    if (!checkMagicBytes(file.path, file.mimetype)) {
      files.forEach(f => safeDelete(f.path));
      res.status(400).json({ error: 'El contenido del archivo no coincide con su extensión. Archivo rechazado por seguridad.' });
      return;
    }
  }

  try {
    for (const file of files) {
      if (file.mimetype === 'application/pdf') continue;

      const newFilename = file.filename.replace(/\.[^.]+$/, '.webp');
      const newPath = path.join(path.dirname(file.path), newFilename);

      await sharp(file.path)
        .resize(1920, 1920, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toFile(newPath);

      safeDelete(file.path);

      file.filename = newFilename;
      file.path = newPath;
      file.mimetype = 'image/webp';
    }
    next();
  } catch (err) {
    files.forEach(f => safeDelete(f.path));
    next(err);
  }
};
