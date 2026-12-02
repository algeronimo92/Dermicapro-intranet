import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  /** small 400px · medium 500px (por defecto) · large 800px */
  size?: 'small' | 'medium' | 'large';
  /** Id del texto que explica el modal (lo lee el lector de pantalla al abrirlo). */
  describedBy?: string;
  /**
   * `false`: Escape y el clic fuera no cierran (hay algo escrito que se perdería).
   * La «×» sigue cerrando. Por defecto `true`.
   */
  dismissible?: boolean;
}

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(',');

/** Modales abiertos, del más antiguo al de encima: Escape solo cierra el de encima. */
const openModals: string[] = [];

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  size = 'medium',
  describedBy,
  dismissible = true,
}) => {
  const mouseDownOnOverlay = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // El último onClose sin volver a montar los efectos en cada render.
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  useEffect(() => {
    onCloseRef.current = onClose;
    dismissibleRef.current = dismissible;
  }, [onClose, dismissible]);

  useEffect(() => {
    if (!isOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    openModals.push(titleId);

    // Si el contenido no enfocó nada (autoFocus), el foco va al diálogo para
    // que el teclado y los lectores de pantalla empiecen dentro.
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (openModals[openModals.length - 1] !== titleId || !dialogRef.current) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (dismissibleRef.current) onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      // El foco no sale del modal con Tab / Shift+Tab.
      const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter(el => el.offsetParent !== null);
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === dialogRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = openModals.lastIndexOf(titleId);
      if (index !== -1) openModals.splice(index, 1);
      // Al cerrar, el foco vuelve a lo que abrió el modal.
      if (previouslyFocused && document.contains(previouslyFocused)) previouslyFocused.focus();
    };
  }, [isOpen, titleId]);

  if (!isOpen) return null;

  const modalContent = (
    <div
      className="modal-overlay"
      onMouseDown={(e) => { mouseDownOnOverlay.current = e.target === e.currentTarget; }}
      onMouseUp={(e) => { if (dismissible && mouseDownOnOverlay.current && e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        className={`modal-content modal-content--${size}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Cerrar">
            <span aria-hidden>&times;</span>
          </button>
        </div>
        <div className="modal-body">
          {children}
        </div>
      </div>
    </div>
  );

  // Renderizar el modal usando un portal para que aparezca fuera del árbol DOM actual
  return createPortal(modalContent, document.body);
};
