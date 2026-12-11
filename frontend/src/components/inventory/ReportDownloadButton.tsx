import { useState } from 'react';
import { Download } from 'lucide-react';
import { downloadErrorMessage } from './ReportRules';

interface Props {
  label: string;
  download: () => Promise<void>;
  disabled?: boolean;
}

/** Botón de descarga a Excel con su estado y su error al lado (no un aviso perdido arriba). */
export function ReportDownloadButton({ label, download, disabled }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await download();
    } catch (err) {
      setError(await downloadErrorMessage(err, 'No se pudo descargar el archivo. Vuelve a intentarlo.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="report-download">
      <button type="button" className="action-btn secondary report-download__btn" onClick={run} disabled={busy || disabled}>
        <Download size={16} aria-hidden /> {busy ? 'Preparando…' : label}
      </button>
      {error && <span className="report-download__error" role="alert">{error}</span>}
    </span>
  );
}
