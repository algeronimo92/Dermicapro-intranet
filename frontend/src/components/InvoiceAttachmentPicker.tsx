import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, FileText, Loader2, Paperclip, X } from 'lucide-react';
import { CameraCaptureModal } from './CameraCaptureModal';
import { isTouchDevice } from '../utils/device';
import { canPreview, formatMegabytes, prepareInvoiceFile } from '../utils/imageResize';

// Cualquier foto (HEIC del iPhone, WebP, AVIF, GIF, BMP, TIFF…) o PDF. Las
// extensiones van también porque algunos sistemas no asocian HEIC a image/*.
const ACCEPT = 'image/*,.heic,.heif,.hif,.webp,.avif,.jfif,.tif,.tiff,.bmp,.gif,application/pdf,.pdf';

interface Props {
  files: File[];
  onChange: (files: File[]) => void;
  /** Cupo restante (5 menos los adjuntos que se conservan al editar) */
  maxFiles: number;
  disabled?: boolean;
  /** Avisa mientras se preparan (achican) fotos, para no leer ni guardar a medias. */
  onPreparingChange?: (preparing: boolean) => void;
}

/**
 * Adjuntos de un comprobante: subir archivos (cualquier foto o PDF) o tomar la foto
 * del documento. En celular abre la cámara nativa; en PC, la webcam.
 *
 * Cada foto se achica aquí mismo (ver utils/imageResize) y esa copia es la que
 * se lee con IA y se guarda. Lo que no se puede adjuntar se avisa al momento,
 * con su nombre y peso, sin subir nada.
 */
export const InvoiceAttachmentPicker: React.FC<Props> = ({ files, onChange, maxFiles, disabled, onPreparingChange }) => {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  // La lista vigente después de esperar a achicar (la del cierre puede ser vieja).
  const filesRef = useRef(files);
  const mounted = useRef(true);
  useEffect(() => { filesRef.current = files; }, [files]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const busy = disabled || preparing;
  const blocked = busy || files.length >= maxFiles;

  // Miniaturas de las imágenes; se liberan al cambiar la lista o al desmontar.
  const previews = useMemo(
    () => files.map(f => (canPreview(f) ? URL.createObjectURL(f) : '')),
    [files],
  );
  useEffect(() => () => previews.forEach(u => u && URL.revokeObjectURL(u)), [previews]);

  const add = async (incoming: File[]) => {
    if (!incoming.length || preparing) return;
    setProblems([]);
    setPreparing(true);
    onPreparingChange?.(true);
    const accepted: File[] = [];
    const issues: string[] = [];
    // De a una: decodificar varias fotos de 48 MP a la vez puede agotar la memoria del celular.
    for (const file of incoming) {
      const prepared = await prepareInvoiceFile(file);
      if (prepared.ok) accepted.push(prepared.file);
      else issues.push(prepared.error);
    }
    if (!mounted.current) return;
    const current = filesRef.current;
    const room = Math.max(0, maxFiles - current.length);
    if (accepted.length > room) {
      issues.push(room === 0
        ? `Ya hay ${maxFiles} archivos: quita alguno para agregar otro.`
        : `Solo caben ${room} archivo(s) más: no se agregaron ${accepted.length - room}.`);
    }
    const next = [...current, ...accepted.slice(0, room)];
    filesRef.current = next;
    if (next.length !== current.length) onChange(next);
    setProblems(issues);
    setPreparing(false);
    onPreparingChange?.(false);
  };

  const fromInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    void add(Array.from(e.target.files ?? []));
    e.target.value = ''; // permite volver a elegir el mismo archivo
  };

  return (
    <div className="invoice-attachments">
      <div className="invoice-attachments__actions">
        <label className={`btn btn-secondary${blocked ? ' is-disabled' : ''}`}>
          <Paperclip size={16} aria-hidden="true" /> Subir archivos
          <input type="file" accept={ACCEPT} multiple hidden disabled={blocked} onChange={fromInput} />
        </label>
        {isTouchDevice() ? (
          <label className={`btn btn-secondary${blocked ? ' is-disabled' : ''}`}>
            <Camera size={16} aria-hidden="true" /> Tomar foto
            <input type="file" accept="image/*" capture="environment" hidden disabled={blocked} onChange={fromInput} />
          </label>
        ) : (
          <button type="button" className="btn btn-secondary" disabled={blocked} onClick={() => setCameraOpen(true)}>
            <Camera size={16} aria-hidden="true" /> Tomar foto
          </button>
        )}
      </div>

      {preparing && (
        <p className="invoice-attachments__status" role="status">
          <Loader2 size={14} className="invoice-spin" aria-hidden="true" /> Preparando la foto…
        </p>
      )}
      {problems.length > 0 && (
        <div className="invoice-attachments__problems" role="alert">
          {problems.map(problem => <p key={problem}>{problem}</p>)}
        </div>
      )}

      {files.length > 0 && (
        <ol className="invoice-attachments__list" aria-label="Archivos adjuntos, en orden">
          {files.map((file, i) => (
            <li key={`${file.name}-${file.lastModified}-${i}`}>
              {previews[i]
                ? <img src={previews[i]} alt="" />
                : <span className="invoice-attachments__icon"><FileText size={20} aria-hidden="true" /></span>}
              <span className="invoice-attachments__name">{files.length > 1 && `${i + 1}. `}{file.name}</span>
              <small>{formatMegabytes(file.size)}</small>
              <button
                type="button"
                className="invoice-attachments__remove"
                aria-label={`Quitar ${file.name}`}
                disabled={busy}
                onClick={() => { setProblems([]); onChange(files.filter((_, j) => j !== i)); }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      )}

      <CameraCaptureModal
        isOpen={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(file) => { setCameraOpen(false); void add([file]); }}
      />
    </div>
  );
};
