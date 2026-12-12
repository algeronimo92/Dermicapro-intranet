import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { appointmentsService } from '../services/appointments.service';
import { patientsService } from '../services/patients.service';
import { usersService, StaffUser } from '../services/users.service';
import { Appointment, Patient, Role, type PackageWithoutAppointment } from '../types';
import { Button } from '../components/Button';
import { DetailSkeleton } from '../components/ui/Skeleton';
import { UploadReservationModal } from '../components/UploadReservationModal';
import { UploadPhotosModal } from '../components/UploadPhotosModal';
import { StateTransitionSelector } from '../components/StateTransitionSelector';
import { PackageGroupView } from '../components/PackageGroupView';
import { ChangePackageModal } from '../components/ChangePackageModal';
import { GoldenOfferModal } from '../components/GoldenOfferModal';
import { RevertConclusionModal } from '../components/RevertConclusionModal';
import { canSellGoldenOffer } from '../utils/goldenOffer';
import '../styles/golden-offer.css';
import { soles } from '../utils/conclusionSummary';
import { ImageViewer } from '../components/ImageViewer';
import { PatientDebtSummary } from '../components/PatientDebtSummary';
import { useAuth } from '../contexts/AuthContext';
import { packageSimulator } from '../utils/packageSimulation';
import { addToGoogleCalendar, downloadICSFile } from '../utils/googleCalendar';
import {
  getStateConfig,
  hasPermission,
  getPaymentUrgency,
} from '../config/appointmentStates.config';
import '../styles/appointment-detail.css';
import '../styles/state-transitions.css';
import { allocatePaidByPackage } from '../utils/packagePayments';
import { PackageEventNote } from '../components/PackageEventNote';
import { ConfirmModal } from '../components/ConfirmModal';
import { PackagesWithoutAppointmentPrompt } from '../components/PackagesWithoutAppointmentPrompt';
import { useToast } from '../contexts/ToastContext';
import { apiErrorMessage } from '../utils/apiError';
import { Gift, Info, Store } from 'lucide-react';
import commissionsService, { Commission } from '../services/commissions.service';
import { ManualCommissionModal } from '../components/commissions/ManualCommissionModal';
import { doneTreatments, summarizeVisit, visitSentence } from '../utils/appointmentInterest';
import {
  commissionStatusLabel,
  liveManualByTreatment,
  takenStatusByTreatment,
  waitingLabel,
} from '../utils/commissionRules';
import { formatSoles } from '../utils/money';
import '../styles/manual-commission.css';

const getReceiptUrl = (path: string | null | undefined): string | null => {
  if (!path) return null;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return path; // relative path — proxied by Vite (dev) or nginx (prod)
};

export const AppointmentDetailPage: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const toast = useToast();
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  /** Foto que se pidió eliminar y espera confirmación. */
  const [photoToDelete, setPhotoToDelete] = useState<{ url: string; type: 'before' | 'after' } | null>(null);
  const [isDeletingPhoto, setIsDeletingPhoto] = useState(false);
  const [patientData, setPatientData] = useState<Patient | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Tratamiento (paquete vendido) cuyo paquete se está cambiando, y el aviso de lo que pasó.
  const [changingPackageId, setChangingPackageId] = useState<string | null>(null);
  // «Golden offer»: la vende el personal de cabina con el paciente en atención.
  const [sellingGoldenOffer, setSellingGoldenOffer] = useState(false);
  // Tratamiento concluido cuya conclusión se está deshaciendo (sólo administración).
  const [revertingConclusionId, setRevertingConclusionId] = useState<string | null>(null);
  const [packageNotice, setPackageNotice] = useState<string | null>(null);
  // Sube tras un cambio de paquete: el resumen financiero del paciente vuelve a pedirse.
  const [financialsVersion, setFinancialsVersion] = useState(0);
  // Comisiones de cabina (manuales) de esta cita y el tratamiento para el que se está registrando una.
  const [manualCommissions, setManualCommissions] = useState<Commission[]>([]);
  const [commissionTargetId, setCommissionTargetId] = useState<string | null>(null);
  // Tratamientos que la cancelación de esta cita dejó sin ninguna cita: se pregunta por ellos.
  const [leftWithoutAppointment, setLeftWithoutAppointment] = useState<PackageWithoutAppointment[] | null>(null);
  // Sube al registrar una: la lista se vuelve a pedir.
  const [manualCommissionsVersion, setManualCommissionsVersion] = useState(0);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadSuccess, setUploadSuccess] = useState(false);
  const [showPhotoUploadModal, setShowPhotoUploadModal] = useState(false);
  const [photoUploadType, setPhotoUploadType] = useState<'before' | 'after'>('before');
  const [photoViewMode, setPhotoViewMode] = useState<'list' | 'compare'>('list');
  const [newNote, setNewNote] = useState('');
  const [isSubmittingNote, setIsSubmittingNote] = useState(false);
  const [viewerImages, setViewerImages] = useState<string[]>([]);
  const [viewerIndex, setViewerIndex] = useState(0);

  // Photo multi-select state
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedPhotos, setSelectedPhotos] = useState<Map<string, 'before' | 'after'>>(new Map());
  const [isDesktop, setIsDesktop] = useState(false);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Attendees state
  const [staffUsers, setStaffUsers] = useState<StaffUser[]>([]);
  const [showAttendeeSelector, setShowAttendeeSelector] = useState(false);
  const [attendeeSearchQuery, setAttendeeSearchQuery] = useState('');
  const [isAddingAttendee, setIsAddingAttendee] = useState(false);
  const [removingAttendeeId, setRemovingAttendeeId] = useState<string | null>(null);
  const [attendeeRequiredError, setAttendeeRequiredError] = useState(false);

  const errorBannerRef = useRef<HTMLDivElement>(null);
  const attendeeErrorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error && errorBannerRef.current) {
      errorBannerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [error]);

  const openViewer = (images: string[], index = 0) => {
    setViewerImages(images);
    setViewerIndex(index);
  };
  const closeViewer = () => setViewerImages([]);

  // System Info collapsible state - expandido por defecto en estados finales
  const [systemInfoExpanded, setSystemInfoExpanded] = useState(() => {
    // Expandido por defecto en: attended, cancelled, no_show
    return false; // Se actualizará basado en el estado de la cita
  });

  useEffect(() => {
    if (id) {
      loadAppointment(id);
    }
  }, [id]);

  // Actualizar estado de expansión cuando cambia el estado de la cita
  useEffect(() => {
    if (appointment) {
      const isFinalState = ['attended', 'cancelled', 'no_show'].includes(appointment.status);
      setSystemInfoExpanded(isFinalState);
      if (appointment.status === 'attended') {
        setAttendeeRequiredError(false);
      }
    }
  }, [appointment?.status]);

  // Comisiones de cabina de la cita: sólo se registran con la cita atendida.
  // Quien no es administración recibe sólo las suyas; si otra persona ya
  // registró la del tratamiento, el servidor lo dice al guardar.
  const appointmentId = appointment?.id;
  const mayRegisterCommission = !!appointment
    && hasPermission(appointment.status, 'canRegisterCommission', user?.role);
  useEffect(() => {
    // Sin permiso no se piden; lo que hubiera cargado no se muestra (se pinta sólo con el permiso).
    if (!appointmentId || !mayRegisterCommission) return;
    let active = true;
    commissionsService.getAllCommissions({ appointmentId, origin: 'manual', limit: 50 })
      .then((response) => { if (active) setManualCommissions(response.data ?? []); })
      // Sin la lista se sigue ofreciendo «Registrar comisión»; el servidor rechaza una repetida.
      .catch(() => { if (active) setManualCommissions([]); });
    return () => { active = false; };
  }, [appointmentId, mayRegisterCommission, manualCommissionsVersion]);

  // Fetch patient data with all orders when appointment loads
  useEffect(() => {
    if (appointment?.patientId) {
      loadPatientData(appointment.patientId);
    }
  }, [appointment?.patientId]);

  // Load staff users once for attendee picker
  useEffect(() => {
    usersService.getStaff().then(setStaffUsers).catch(() => {});
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    setIsDesktop(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const loadAppointment = async (appointmentId: string, silent = false) => {
    try {
      if (!silent) setIsLoading(true);
      setError(null);
      const data = await appointmentsService.getAppointment(appointmentId);
      setAppointment(data);
    } catch (err: any) {
      if (!silent) setError(err.response?.data?.message || 'Error al cargar cita');
    } finally {
      if (!silent) setIsLoading(false);
    }
  };

  const loadPatientData = async (patientId: string) => {
    try {
      const data = await patientsService.getPatientWithOrders(patientId);
      setPatientData(data);
    } catch (err: any) {
      console.error('Error loading patient data:', err);
    }
  };

  const handleAddAttendee = async (userId: string) => {
    if (!appointment) return;
    setIsAddingAttendee(true);
    try {
      const updated = await appointmentsService.addAttendee(appointment.id, userId);
      setAppointment(updated);
      setShowAttendeeSelector(false);
      setAttendeeSearchQuery('');
      setAttendeeRequiredError(false);
    } catch (err: any) {
      console.error('Error adding attendee:', err);
    } finally {
      setIsAddingAttendee(false);
    }
  };

  const handleRemoveAttendee = async (userId: string) => {
    if (!appointment) return;
    setRemovingAttendeeId(userId);
    try {
      const updated = await appointmentsService.removeAttendee(appointment.id, userId);
      setAppointment(updated);
    } catch (err: any) {
      console.error('Error removing attendee:', err);
    } finally {
      setRemovingAttendeeId(null);
    }
  };

  const handleEdit = () => {
    navigate(`/appointments/${id}/edit`);
  };

  const handleUploadReceipt = () => {
    setShowUploadModal(true);
  };

  const handleUploadSubmit = async (amount: number, files: File[], paymentMethod: string) => {
    if (!id) return;

    try {
      setError(null);
      setUploadSuccess(false);
      await appointmentsService.uploadReceipt(id, files, amount, paymentMethod);
      const fresh = await appointmentsService.getAppointment(id);
      setAppointment(fresh);
      setUploadSuccess(true);
      setTimeout(() => setUploadSuccess(false), 3000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Error al subir recibo');
      throw err;
    }
  };

  const handleBack = () => {
    navigate('/appointments');
  };

  const handleViewPatient = () => {
    if (appointment?.patientId) {
      navigate(`/patients/${appointment.patientId}`);
    }
  };

  const handleViewPaymentOrders = () => {
    if (appointment?.patientId) {
      // TODO: Navigate to patient payment orders page
      navigate(`/patients/${appointment.patientId}/payment-orders`);
    }
  };

  const handlePhotoUpload = async (files: File[]) => {
    if (!id) return;

    try {
      setError(null);
      const { urls } = await appointmentsService.uploadTreatmentPhotos(files);
      await appointmentsService.addPhotosToAppointment(id, { photoUrls: urls, type: photoUploadType });
      await loadAppointment(id, true);

      setUploadSuccess(true);
      setTimeout(() => setUploadSuccess(false), 3000);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Error al subir fotos');
      throw err;
    }
  };

  const handleAddNote = async () => {
    if (!id || !newNote.trim()) return;

    try {
      setIsSubmittingNote(true);
      setError(null);

      const createdNote = await appointmentsService.createAppointmentNote(id, newNote.trim());

      // Actualizar notas en estado local sin recargar la página (evita scroll to top)
      setAppointment(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          appointmentNotes: [createdNote, ...(prev.appointmentNotes || [])],
        };
      });

      setNewNote('');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Error al agregar nota');
    } finally {
      setIsSubmittingNote(false);
    }
  };

  const handleRemovePhoto = async () => {
    if (!id || !photoToDelete) return;
    setIsDeletingPhoto(true);
    try {
      const updated = await appointmentsService.removePhotoFromAppointment(id, { type: photoToDelete.type, photoUrl: photoToDelete.url });
      setAppointment(updated);
      setPhotoToDelete(null);
      toast.success('Foto eliminada');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'No se pudo eliminar la foto. Intenta de nuevo.'));
    } finally {
      setIsDeletingPhoto(false);
    }
  };

  const toggleSelectMode = () => {
    setIsSelectMode(prev => !prev);
    setSelectedPhotos(new Map());
  };

  const togglePhotoSelect = (url: string, type: 'before' | 'after') => {
    setSelectedPhotos(prev => {
      const next = new Map(prev);
      if (next.has(url)) next.delete(url); else next.set(url, type);
      return next;
    });
  };

  const handlePhotoTouchStart = (url: string, type: 'before' | 'after') => {
    longPressTimer.current = setTimeout(() => {
      setIsSelectMode(true);
      setSelectedPhotos(prev => {
        const next = new Map(prev);
        next.set(url, type);
        return next;
      });
    }, 500);
  };

  const handlePhotoTouchEnd = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handleRemoveSelectedByType = async (type: 'before' | 'after') => {
    if (!id) return;
    const toDelete = [...selectedPhotos.entries()]
      .filter(([_, t]) => t === type)
      .map(([url]) => url);
    if (toDelete.length === 0) return;
    try {
      setError(null);
      for (const photoUrl of toDelete) {
        await appointmentsService.removePhotoFromAppointment(id, { type, photoUrl });
      }
      await loadAppointment(id, true);
      const next = new Map(selectedPhotos);
      toDelete.forEach(url => next.delete(url));
      setSelectedPhotos(next);
      if (next.size === 0) setIsSelectMode(false);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Error al eliminar fotos');
    }
  };

  if (isLoading && !appointment) return <DetailSkeleton cards={4} />;

  if (error && !appointment) {
    return (
      <div className="page-container">
        <div className="error-banner">
          {error}
        </div>
        <Button onClick={handleBack}>Volver</Button>
      </div>
    );
  }

  if (!appointment) {
    return <div className="page-container"><p>Cita no encontrada</p></div>;
  }

  // ============================================
  // CONFIGURACIÓN BASADA EN ESTADO
  // ============================================
  const stateConfig = getStateConfig(appointment.status);
  const userRole = user?.role;

  // Permisos derivados de la configuración
  const canEdit = hasPermission(appointment.status, 'canEdit', userRole);
  const canMarkAttended = hasPermission(appointment.status, 'canMarkAttended', userRole);
  const canEditAttendees = hasPermission(appointment.status, 'canManageAttendees', userRole);
  // «Cambiar paquete»: sólo con la cita reservada o en atención (el servidor
  // comprueba además que el tratamiento no haya empezado).
  const canChangePackage = hasPermission(appointment.status, 'canChangePackage', userRole);
  const roleName = typeof userRole === 'string' ? userRole : userRole?.name;
  const seesCommissions = roleName === Role.admin || roleName === Role.sales;
  // Si la cita ya tiene una golden offer, no se ofrece venderle otra encima.
  // Tratamientos de la cita ya concluidos: mientras lo estén, la cita no se reabre.
  const concludedTreatments = Array.from(new Map(
    (appointment.appointmentServices ?? [])
      .filter((svc) => svc.serviceInstance?.concludedAt)
      .map((svc) => [svc.serviceInstanceId, {
        serviceInstanceId: svc.serviceInstanceId,
        name: [svc.serviceInstance!.service?.name, svc.serviceInstance!.servicePackage?.label].filter(Boolean).join(' · '),
      }]),
  ).values());
  const sellsGoldenOffer = canSellGoldenOffer(roleName, appointment.status)
    && !(appointment.appointmentServices ?? []).some((svc) => svc.serviceInstance?.goldenOfferSaleId);
  // Lo que la golden offer puede reemplazar: los tratamientos de hoy que no son ya de una oferta.
  const replaceableTreatments = (appointment.appointmentServices ?? [])
    .filter((svc) => svc.serviceInstance && !svc.serviceInstance.goldenOfferSaleId)
    .map((svc) => ({
      sessionId: svc.id,
      name: [svc.serviceInstance!.service?.name, svc.serviceInstance!.servicePackage?.label].filter(Boolean).join(' · '),
    }));
  // «Registrar comisión» de una venta en cabina: sólo con la cita atendida.
  const canRegisterCommission = hasPermission(appointment.status, 'canRegisterCommission', userRole);
  const treatmentsDone = doneTreatments(appointment.appointmentServices);
  const visit = summarizeVisit(appointment.interests, treatmentsDone);
  const visitText = visitSentence(visit);
  const manualByTreatment = liveManualByTreatment(manualCommissions);

  // Calcular datos de pago - Sistema dual de pagos
  // INCLUYE TODAS LAS ÓRDENES DEL PACIENTE, NO SOLO LAS DE ESTA CITA
  const paymentData = (() => {
    // Si no hay datos del paciente aún, usar fallback con datos de la cita actual
    const ordersToProcess = patientData?.orders || [];

    // Identificar qué órdenes están en esta cita
    const currentAppointmentOrderIds = new Set(
      appointment.appointmentServices?.map(svc => svc.serviceInstanceId) || []
    );

    // Lo pagado es de la orden de pago (sin pagos anulados y sin lo ya devuelto a
    // saldo); aquí se reparte entre sus tratamientos para no contarlo dos veces.
    const paidByPackage = allocatePaidByPackage(ordersToProcess);

    // Procesar TODAS las órdenes del paciente
    const allOrders = ordersToProcess.map(order => {
      const finalPrice = Number(order.finalPrice || 0);
      const paymentOrder = order.paymentOrder;
      const amountPaid = paidByPackage.get(order.id) ?? 0;
      const status = paymentOrder?.status || 'pending';
      // Pendiente sólo si a este tratamiento todavía le falta algo (en una orden
      // a medio pagar, el que ya quedó cubierto no se lista como pendiente).
      const isPending = (status === 'pending' || status === 'partial') && finalPrice - amountPaid > 0;
      const isInCurrentAppointment = currentAppointmentOrderIds.has(order.id); // order.id is the ServiceInstance ID

      return {
        serviceInstanceId: order.id,
        serviceName: order.service?.name || 'Servicio',
        finalPrice,
        amountPaid,
        pendingAmount: Math.max(0, finalPrice - amountPaid),
        status,
        isPending,
        isInCurrentAppointment,
        paymentOrderId: paymentOrder?.id
      };
    });

    // Separar órdenes de esta cita vs otras citas
    const currentAppointmentOrders = allOrders.filter(o => o.isInCurrentAppointment);
    const otherOrders = allOrders.filter(o => !o.isInCurrentAppointment);

    // Calcular totales para esta cita
    const currentTotal = currentAppointmentOrders.reduce((sum, o) => sum + o.finalPrice, 0);
    const currentPaid = currentAppointmentOrders.reduce((sum, o) => sum + o.amountPaid, 0);
    const currentPending = currentTotal - currentPaid;

    // Calcular totales de todas las órdenes del paciente
    const allTotal = allOrders.reduce((sum, o) => sum + o.finalPrice, 0);
    const allPaid = allOrders.reduce((sum, o) => sum + o.amountPaid, 0);
    const allPending = allTotal - allPaid;

    // Calcular totales de otras órdenes (no de esta cita)
    const otherTotal = otherOrders.reduce((sum, o) => sum + o.finalPrice, 0);
    const otherPaid = otherOrders.reduce((sum, o) => sum + o.amountPaid, 0);
    const otherPending = otherTotal - otherPaid;

    // Órdenes de pago sin pagar (estado pending o partial)
    const unpaidPaymentOrders = allOrders.filter(o => o.isPending);
    const unpaidPaymentOrdersCount = unpaidPaymentOrders.length;
    const unpaidPaymentOrdersTotal = unpaidPaymentOrders.reduce((sum, o) => sum + o.pendingAmount, 0);

    const reservationPaid = appointment.reservationPayment?.amountPaid ? Number(appointment.reservationPayment.amountPaid) : 0;
    const hasReservation = reservationPaid > 0;

    return {
      // Totales de esta cita
      packagesTotal: currentTotal,
      packagesPaid: currentPaid,
      packagesPending: currentPending,
      packages: currentAppointmentOrders,

      // Totales globales del paciente
      allPackagesTotal: allTotal,
      allPackagesPaid: allPaid,
      allPackagesPending: allPending,

      // Otras órdenes (no de esta cita)
      otherOrdersTotal: otherTotal,
      otherOrdersPaid: otherPaid,
      otherOrdersPending: otherPending,
      otherOrders: otherOrders.filter(o => o.isPending), // Solo mostrar las pendientes

      // Órdenes de pago sin pagar
      unpaidPaymentOrders,
      unpaidPaymentOrdersCount,
      unpaidPaymentOrdersTotal,

      // Reserva
      reservationPaid,
      hasReservation,
    };
  })();

  const hasPendingPayment = paymentData.packagesPending > 0;

  const beforeCount = appointment.patientRecords?.reduce(
    (sum, r) => sum + (((r.beforePhotoUrls as string[] | null)?.length) || 0), 0
  ) ?? 0;
  const afterCount = appointment.patientRecords?.reduce(
    (sum, r) => sum + (((r.afterPhotoUrls as string[] | null)?.length) || 0), 0
  ) ?? 0;

  // Obtener urgencia de pago basada en estado
  const paymentUrgency = getPaymentUrgency(
    appointment.status,
    (appointment.reservationPayment?.receiptUrls?.length ?? 0) > 0 || !!appointment.reservationPayment?.receiptUrl,
    hasPendingPayment
  );

  // Labels desde configuración
  const statusLabel = stateConfig.label.singular;
  const statusColor = stateConfig.label.color;

  return (
    <>
    <div className="appointment-detail-modern">
      {/* Mobile-First Header */}
      <div className="detail-header">
        <button className="btn-back" onClick={handleBack}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Volver
        </button>

        <h1 className="detail-title">Detalle de Cita</h1>

        <div className="detail-actions-mobile">
          {canEdit ? (
            <button className="btn-icon btn-primary" onClick={handleEdit} title="Editar cita">
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                <path d="M14.167 2.5a1.768 1.768 0 012.5 2.5L5.833 15.833l-3.333.834.833-3.334L14.167 2.5z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
          ) : stateConfig.visibility.showActionButtons.edit ? (
            /* Estado final — usuario no es admin */
            <div title="Solo los administradores pueden editar citas en estado final" style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 36, height: 36, borderRadius: 'var(--radius-lg)',
              background: 'var(--color-bg-secondary)',
              border: '1.5px solid var(--color-border-secondary)',
              color: 'var(--color-text-disabled)',
              cursor: 'not-allowed', opacity: 0.6,
            }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                <rect x="3" y="11" width="18" height="11" rx="2" stroke="currentColor" strokeWidth="2"/>
                <path d="M7 11V7a5 5 0 0110 0v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              </svg>
            </div>
          ) : null}
        </div>
      </div>

      {error && (
        <div ref={errorBannerRef} className="alert alert-error">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M10 18a8 8 0 100-16 8 8 0 000 16zM10 6v4M10 14h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          {error}
        </div>
      )}

      {uploadSuccess && (
        <div className="alert alert-success">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M16.667 5L7.5 14.167L3.333 10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Guardado correctamente
        </div>
      )}

      {/* Patient Strip — foto o iniciales + nombre */}
      {appointment.patient && (
        <div className="adet-patient-strip" onClick={handleViewPatient} role="button" tabIndex={0}>
          <div className="adet-patient-avatar">
            {appointment.patient.photoUrl
              ? <img src={appointment.patient.photoUrl} alt={`${appointment.patient.firstName} ${appointment.patient.lastName}`} />
              : `${appointment.patient.firstName.charAt(0)}${appointment.patient.lastName.charAt(0)}`.toUpperCase()}
          </div>
          <div className="adet-patient-info">
            <p className="adet-patient-name">
              {appointment.patient.firstName} {appointment.patient.lastName}
            </p>
            <span className="adet-patient-meta">
              {appointment.patient.dni ? `DNI ${appointment.patient.dni}` : 'Ver ficha del paciente'}
            </span>
          </div>
          <svg className="adet-patient-chevron" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path d="M7 5l4 4-4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
      )}

      {/* Status Badge - Prominent */}
      <div className="status-section">
        <div className={`status-badge-large ${statusColor}`}>
          {statusLabel}
        </div>
      </div>

      {/* Attendees Card — visible en todos los estados excepto cancelled/no_show */}
      {!['cancelled', 'no_show'].includes(appointment.status) && (
        <div className="glass-card">
          <div className="card-header">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
              <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              <circle cx="9" cy="7" r="4" stroke="currentColor" strokeWidth="2"/>
              <path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <h2>Profesionales que Atendieron</h2>
          </div>

          <div className="attendees">
            {attendeeRequiredError && (
              <p ref={attendeeErrorRef} className="attendees__error" role="alert">
                Agrega al menos un profesional antes de marcar la cita como atendida.
              </p>
            )}
            {(!appointment.attendees || appointment.attendees.length === 0) && !attendeeRequiredError && (
              <p className="attendees__empty">Ningún profesional registrado aún.</p>
            )}

            {appointment.attendees?.map((att) => (
              <div key={att.userId} className="attendees__item">
                <div className="attendees__person">
                  {att.user?.photoUrl ? (
                    <img src={att.user.photoUrl} alt="" className="attendees__avatar" />
                  ) : (
                    <span className="attendees__avatar attendees__avatar--initials" aria-hidden>
                      {att.user?.firstName?.[0]}{att.user?.lastName?.[0]}
                    </span>
                  )}
                  <span className="attendees__name">{att.user?.firstName} {att.user?.lastName}</span>
                </div>
                {canEditAttendees && (
                  <button
                    type="button"
                    onClick={() => handleRemoveAttendee(att.userId)}
                    disabled={removingAttendeeId === att.userId}
                    className="attendees__remove"
                    aria-label={`Quitar a ${att.user?.firstName ?? ''} ${att.user?.lastName ?? ''}`.trim()}
                    title="Quitar"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                      <path d="M18 6L6 18M6 6l12 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                    </svg>
                  </button>
                )}
              </div>
            ))}

            {/* Picker de usuario — solo si se puede editar */}
            {canEditAttendees && showAttendeeSelector ? (
              <div className="attendees__picker">
                <input
                  type="text"
                  placeholder="Buscar profesional..."
                  aria-label="Buscar profesional"
                  value={attendeeSearchQuery}
                  onChange={(e) => setAttendeeSearchQuery(e.target.value)}
                  autoFocus
                  className="attendees__search"
                />
                <div className="attendees__options">
                  {staffUsers
                    .filter((u) => {
                      const alreadyAdded = appointment.attendees?.some((a) => a.userId === u.id);
                      const matchesSearch = `${u.firstName} ${u.lastName}`.toLowerCase().includes(attendeeSearchQuery.toLowerCase());
                      return !alreadyAdded && matchesSearch;
                    })
                    .map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => handleAddAttendee(u.id)}
                        disabled={isAddingAttendee}
                        className="attendees__option"
                      >
                        <span className="attendees__avatar attendees__avatar--initials attendees__avatar--sm" aria-hidden>
                          {u.firstName[0]}{u.lastName[0]}
                        </span>
                        <span>{u.firstName} {u.lastName}</span>
                      </button>
                    ))}
                </div>
                <button
                  type="button"
                  onClick={() => { setShowAttendeeSelector(false); setAttendeeSearchQuery(''); }}
                  className="attendees__cancel"
                >
                  Cancelar
                </button>
              </div>
            ) : canEditAttendees ? (
              <button
                type="button"
                onClick={() => setShowAttendeeSelector(true)}
                className={`attendees__add${attendeeRequiredError ? ' is-required' : ''}`}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                </svg>
                Agregar profesional
              </button>
            ) : (
              <p className="attendees__note">
                Solo administradores pueden modificar los asistentes de una cita atendida.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Main Info Card - Glass Morphism */}
      <div className="glass-card">
        <div className="card-header">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" stroke="currentColor" strokeWidth="2"/>
            <line x1="16" y1="2" x2="16" y2="6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            <line x1="8" y1="2" x2="8" y2="6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            <line x1="3" y1="10" x2="21" y2="10" stroke="currentColor" strokeWidth="2"/>
          </svg>
          <h2>Información de la Cita</h2>
        </div>

        <div className="info-grid">
          <div className="info-item">
            <span className="info-label">Fecha y Hora</span>
            <span className="info-value">
              {new Date(appointment.scheduledDate).toLocaleDateString('es-PE', {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric'
              })}
            </span>
            <span className="info-time">
              {new Date(appointment.scheduledDate).toLocaleTimeString('es-PE', {
                hour: '2-digit',
                minute: '2-digit'
              })}
            </span>
          </div>

          <div className="info-item">
            <span className="info-label">Duración</span>
            <span className="info-value">{appointment.durationMinutes} minutos</span>
          </div>

          <div className="info-item">
            <span className="info-label">Paciente</span>
            <span className="info-value clickable" onClick={handleViewPatient}>
              {appointment.patient
                ? `${appointment.patient.firstName} ${appointment.patient.lastName}`
                : '-'}
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ marginLeft: '4px' }}>
                <path d="M6 12l4-4-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </span>
          </div>

        </div>
      </div>

      {/* Services/Sessions Card */}
      {appointment.appointmentServices && appointment.appointmentServices.length > 0 && (() => {
        // Convertir appointmentServices al formato que espera packageSimulator
        const sessions = appointment.appointmentServices
          .filter(appSvc => appSvc.serviceInstance?.servicePackageId) // Filtrar inválidos
          .map(appSvc => ({
            servicePackageId: appSvc.serviceInstance.servicePackageId!,
            orderId: appSvc.serviceInstanceId,
            sessionNumber: appSvc.sessionNumber || 1,
            appointmentServiceId: appSvc.id,
            tempPackageId: undefined,
            markedForDeletion: false,
          }));

        // Extraer paquetes únicos
        const uniqueServices = Array.from(
          new Map(
            appointment.appointmentServices
              .filter(appSvc => appSvc.serviceInstance?.servicePackageId && appSvc.serviceInstance?.service)
              .map(appSvc => [
                appSvc.serviceInstance.servicePackageId,
                {
                  id: appSvc.serviceInstance.servicePackageId!,
                  name: appSvc.serviceInstance.service?.name || 'Servicio',
                  // Lo que salió de una golden offer lleva el precio de la oferta, no el
                  // del catálogo: compararlos mostraría un «+5%» que no es un recargo.
                  price: Number(appSvc.serviceInstance.goldenOfferSaleId && !appSvc.serviceInstance.isGift
                    ? appSvc.serviceInstance.finalPrice
                    : appSvc.serviceInstance.servicePackage?.price ?? appSvc.serviceInstance.finalPrice ?? 0),
                  sessions: appSvc.serviceInstance.servicePackage?.sessions || 1,
                }
              ])
          ).values()
        );

        // Extraer orders únicos
        const uniqueOrders = Array.from(
          new Map(
            appointment.appointmentServices
              .filter(appSvc => appSvc.serviceInstance?.servicePackageId)
              .map(appSvc => [
                appSvc.serviceInstanceId,
                {
                  id: appSvc.serviceInstanceId,
                  totalSessions: appSvc.serviceInstance.totalSessions || 1,
                  servicePackageId: appSvc.serviceInstance.servicePackageId!,
                  createdAt: appSvc.serviceInstance.createdAt || new Date().toISOString(),
                  appointmentServices: appSvc.serviceInstance.appointmentServices || [],
                  finalPrice: appSvc.serviceInstance.finalPrice, // Precio final del paquete
                }
              ])
          ).values()
        );

        // Simular grupos de paquetes usando la misma lógica que el formulario
        const packageGroups = packageSimulator.simulatePackages(
          sessions,
          uniqueServices,
          uniqueOrders,
          false // No es modo edición, es solo vista
        );

        // Enriquecer con datos reales de orden de pago desde paymentData (que sí los tiene)
        const enrichedGroups = packageGroups.map(pg => {
          if (!pg.orderId) return pg;
          const pdata = paymentData.packages.find(p => p.serviceInstanceId === pg.orderId);
          return {
            ...pg,
            hasPaymentOrder:    !!pdata?.paymentOrderId,
            isPaymentOrderPaid: pdata?.status === 'paid',
          };
        });

        return (
          <div className="glass-card">
            <div className="card-header">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
                <path d="M9 11l3 3L22 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              <h2>Servicios de esta Cita</h2>
            </div>

            {packageNotice && (
              <div className="alert alert-success" role="status" style={{ justifyContent: 'space-between' }}>
                <span>{packageNotice}</span>
                <button type="button" onClick={() => setPackageNotice(null)} aria-label="Cerrar aviso"
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}>×</button>
              </div>
            )}

            {visitText && (
              <p
                className={`apt-interest${visitText.change ? ' apt-interest--changed' : ''}`}
                data-testid="appointment-interest"
              >
                {visitText.change && <Info size={16} aria-hidden="true" />}
                <span>
                  {visitText.cameFor}
                  {visitText.change && <span className="apt-interest__change">{visitText.change[0].toUpperCase() + visitText.change.slice(1)}.</span>}
                  {visitText.change && (
                    <span className="apt-interest__seller">
                      Separó la cita: {[...new Set(visit.interests.map(i => `${i.seller.firstName} ${i.seller.lastName}`))].join(', ')}
                    </span>
                  )}
                </span>
              </p>
            )}

            {sellsGoldenOffer && (
              <div className="golden-offer-entry" data-testid="golden-offer-entry">
                <span>¿El paciente quiere la golden offer? Puede cambiar su servicio por ella o llevarla además.</span>
                <button
                  type="button"
                  className="pkg-action-btn"
                  data-testid="golden-offer-button"
                  onClick={() => setSellingGoldenOffer(true)}
                >
                  <Gift size={14} aria-hidden="true" /> Golden offer
                </button>
              </div>
            )}

            <p className="services-subtitle">
              {appointment.appointmentServices.length} sesión{appointment.appointmentServices.length > 1 ? 'es' : ''} incluida{appointment.appointmentServices.length > 1 ? 's' : ''}
            </p>

            {/* Usar PackageGroupView con estado de orden de pago correcto */}
            <PackageGroupView
              packageGroups={enrichedGroups}
              services={uniqueServices}
              onRemoveSession={() => {}}
              readOnly={true}
              renderGroupNote={(group) => {
                const treatment = treatmentsDone.find(t => t.serviceInstanceId === group.orderId);
                const sold = appointment.appointmentServices?.find(svc => svc.serviceInstanceId === group.orderId)?.serviceInstance;
                if (sold?.isGift) {
                  return (
                    <>
                      <span className="gift-badge" data-testid="gift-badge">
                        <Gift size={12} aria-hidden="true" />
                        Regalo
                      </span>
                      <span>Regalo de la golden offer: no se cobra.</span>
                    </>
                  );
                }
                if (treatment?.saleOrigin !== 'upsell') return null;
                return (
                  <>
                    <span className="sale-origin-badge" data-testid="upsell-badge">
                      <Store size={12} aria-hidden="true" />
                      {sold?.goldenOfferSaleId ? 'Golden offer' : 'Venta en cabina'}
                    </span>
                    <span>Vendido en cabina: la comisión es de quien lo vendió y nace al atender la cita.</span>
                  </>
                );
              }}
              renderGroupAction={(canChangePackage || canRegisterCommission) ? (group) => {
                if (!group.orderId) return null;
                const orderId = group.orderId;
                const manual = manualByTreatment.get(orderId);
                const waiting = manual ? waitingLabel(manual) : null;
                return (
                  <div className="pkg-commission">
                    {canChangePackage && (
                      <button
                        type="button"
                        data-testid="change-package-button"
                        style={{
                          padding: '4px 12px', borderRadius: 'var(--radius-md)', background: 'transparent', cursor: 'pointer',
                          border: '1.5px solid var(--color-border-primary)', color: 'var(--color-text-secondary)',
                          fontFamily: 'inherit', fontSize: 12, fontWeight: 600,
                        }}
                        onClick={() => setChangingPackageId(orderId)}
                      >
                        Cambiar paquete
                      </button>
                    )}
                    {canRegisterCommission && (manual ? (
                      <span className="pkg-commission__state" data-testid="manual-commission-state">
                        Comisión de cabina: <strong>{commissionStatusLabel(manual.status)}</strong>
                        {waiting ? ` (${waiting.toLowerCase()})` : ''} · {formatSoles(manual.commissionAmount)}
                        {manual.salesPerson ? ` · para ${manual.salesPerson.firstName} ${manual.salesPerson.lastName}` : ''}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="pkg-action-btn"
                        data-testid="register-commission-button"
                        onClick={() => setCommissionTargetId(orderId)}
                      >
                        Registrar comisión
                      </button>
                    ))}
                  </div>
                );
              } : undefined}
            />

            {/* Lo que le pasó a estos tratamientos después de venderlos (cambio de paquete, conclusión). */}
            {(() => {
              const inThisAppointment = new Set(appointment.appointmentServices?.map(svc => svc.serviceInstanceId) || []);
              const events = (patientData?.orders || [])
                .filter(order => inThisAppointment.has(order.id))
                .flatMap(order => order.packageEvents || []);
              if (events.length === 0) return null;
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: 'var(--spacing-sm) 0' }}>
                  {events.map(event => <PackageEventNote key={event.id} event={event} showService />)}
                </div>
              );
            })()}

            {/* Total: mostrar estado real según si está pagado o pendiente */}
            <div className="services-total">
              <span className="total-label">Total de Servicios</span>
              {paymentData.packagesPending <= 0 && paymentData.packagesTotal > 0 ? (
                <span style={{ fontWeight: 700, color: 'var(--color-success-dark)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.8"/>
                    <path d="M5 8l2 2 4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                  Pagado
                </span>
              ) : (
                <span className="total-amount">S/. {paymentData.packagesPending.toFixed(2)} pendiente</span>
              )}
            </div>
          </div>
        );
      })()}

      {/* Resumen financiero del paciente */}
      {appointment.patientId && (
        <PatientDebtSummary
          key={financialsVersion}
          patientId={appointment.patientId}
          patientName={appointment.patient?.firstName}
          variant="compact"
        />
      )}

      {/* Payment Status Card - DISEÑO MEJORADO CON SEPARACIÓN CLARA */}
      <div className={`glass-card payment-card ${
        paymentUrgency === 'urgent' ? 'payment-card--urgent' :
        paymentUrgency === 'warning' ? 'payment-card--warning' :
        ''
      }`}>
        <div className="card-header">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
            <rect x="1" y="4" width="22" height="16" rx="2" ry="2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            <line x1="1" y1="10" x2="23" y2="10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          <h2>Estado de Pago</h2>
        </div>

        {/* SECCIÓN 1: PAGO DEL PAQUETE */}
        {paymentData.packagesTotal > 0 && (
          <div className="adet-pay-pkg">
            <div className="adet-pay-pkg__title">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M2 5h12M2 8h12M2 11h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              </svg>
              Pago del Paquete
            </div>

            <div className="adet-pay-pkg__stats">
              <div className="adet-pay-stat adet-pay-stat--total">
                <div className="adet-pay-stat__label">Total</div>
                <div className="adet-pay-stat__amount">S/. {paymentData.packagesTotal.toFixed(2)}</div>
              </div>
              <div className="adet-pay-stat adet-pay-stat--paid">
                <div className="adet-pay-stat__label">Pagado</div>
                <div className="adet-pay-stat__amount">S/. {paymentData.packagesPaid.toFixed(2)}</div>
              </div>
              <div className="adet-pay-stat adet-pay-stat--pending">
                <div className="adet-pay-stat__label">Pendiente</div>
                <div className="adet-pay-stat__amount">S/. {paymentData.packagesPending.toFixed(2)}</div>
              </div>
            </div>

            <div className="adet-pay-progress">
              <div className="adet-pay-progress__fill" style={{
                width: `${paymentData.packagesTotal > 0 ? (paymentData.packagesPaid / paymentData.packagesTotal * 100) : 0}%`
              }} />
            </div>

            {hasPendingPayment ? (
              <button className="adet-pay-cta" onClick={handleViewPaymentOrders}>
                <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                  <rect x="2" y="3" width="14" height="12" rx="1.5" stroke="currentColor" strokeWidth="2"/>
                  <path d="M2 7h14" stroke="currentColor" strokeWidth="2"/>
                </svg>
                Ver Órdenes de Pago del Paciente
              </button>
            ) : (
              <div className="adet-pay-done">
                <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                  <path d="M15 4.5L7 12.5L3 8.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
                Paquete Pagado Completamente
              </div>
            )}
          </div>
        )}

        {/* SECCIÓN 2: OTRAS ÓRDENES DE PAGO PENDIENTES */}
        {paymentData.unpaidPaymentOrdersCount > 0 && paymentData.otherOrders.length > 0 && (
          <div className="adet-other-payment-orders">
            <div className="adet-other-payment-orders__header">
              <div className="adet-other-payment-orders__title">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="2"/>
                  <path d="M8 4v4M8 11h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                </svg>
                Otras Órdenes de Pago Pendientes
              </div>
              <span className="adet-other-payment-orders__count">
                {paymentData.otherOrders.length} {paymentData.otherOrders.length === 1 ? 'orden de pago' : 'órdenes de pago'}
              </span>
            </div>

            <div className="adet-payment-order-list">
              {paymentData.otherOrders.map((order) => (
                <div key={order.serviceInstanceId} className="adet-payment-order-item">
                  <div>
                    <div className="adet-payment-order-item__name">{order.serviceName}</div>
                    <div className="adet-payment-order-item__status">
                      {order.amountPaid > 0 ? 'Pago parcial' : 'Sin pagar'}
                    </div>
                  </div>
                  <div>
                    <div className="adet-payment-order-item__amount">S/. {order.pendingAmount.toFixed(2)}</div>
                    <div className="adet-payment-order-item__amount-sub">pendiente</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="adet-other-payment-orders__total">
              <span className="adet-other-payment-orders__total-label">Total pendiente</span>
              <span className="adet-other-payment-orders__total-amount">S/. {paymentData.otherOrdersPending.toFixed(2)}</span>
            </div>

            <button className="adet-other-payment-orders__cta" onClick={handleViewPaymentOrders}>
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                <rect x="2" y="3" width="14" height="12" rx="1.5" stroke="currentColor" strokeWidth="2"/>
                <path d="M2 7h14M6 11h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              </svg>
              Ver Todas las Órdenes de Pago del Paciente
            </button>

            <div className="adet-other-payment-orders__note">
              Estas órdenes de pago son de otros servicios del paciente, no de esta cita.
            </div>
          </div>
        )}

        {/* SECCIÓN 3: RESERVA */}
        <div className={`adet-reservation ${paymentData.hasReservation ? 'adet-reservation--paid' : 'adet-reservation--empty'}`}>
          <div className="adet-reservation__title">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <rect x="2" y="3" width="12" height="10" rx="1" stroke="currentColor" strokeWidth="2"/>
              <path d="M2 6h12" stroke="currentColor" strokeWidth="2"/>
            </svg>
            Reserva de Cita
          </div>

          {paymentData.hasReservation ? (
            <>
              <div className="adet-reservation__amount-row">
                <div>
                  <div className="adet-reservation__amount-label">Adelanto Pagado</div>
                  <div className="adet-reservation__amount">S/. {paymentData.reservationPaid.toFixed(2)}</div>
                </div>
                <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
                  <circle cx="14" cy="14" r="12" stroke="var(--color-success)" strokeWidth="2"/>
                  <path d="M8 14l4 4 8-8" stroke="var(--color-success)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </div>

              {(() => {
                const urls = appointment.reservationPayment?.receiptUrls?.length
                  ? appointment.reservationPayment.receiptUrls
                  : appointment.reservationPayment?.receiptUrl
                    ? [appointment.reservationPayment.receiptUrl]
                    : [];
                if (urls.length === 0) return null;
                const resolvedUrls = urls.map(u => getReceiptUrl(u)).filter((u): u is string => !!u);
                if (resolvedUrls.length === 0) return null;
                return (
                <div style={{ background: 'var(--color-bg-primary)', padding: '10px 12px', borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-sm)', border: '1px solid var(--color-border-secondary)' }}>
                  <div style={{ fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)', color: 'var(--color-text-primary)', marginBottom: '8px' }}>
                    Comprobantes de Reserva ({resolvedUrls.length})
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {resolvedUrls.map((url, idx) => {
                      const isPdf = url.toLowerCase().includes('.pdf');
                      const handleView = () => isPdf
                        ? window.open(url, '_blank')
                        : openViewer(resolvedUrls.filter(u => !/\.pdf$/i.test(u)), resolvedUrls.filter(u => !/\.pdf$/i.test(u)).indexOf(url));
                      return isPdf ? (
                        <button key={idx} onClick={handleView} style={{ width: 52, height: 52, borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border-secondary)', background: 'var(--color-bg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}>
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ color: 'var(--color-text-secondary)' }}>
                            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                            <path d="M14 2v6h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                          </svg>
                        </button>
                      ) : (
                        <img key={idx} src={url} alt={`Recibo ${idx + 1}`}
                          style={{ width: 52, height: 52, objectFit: 'cover', borderRadius: 'var(--radius-md)', cursor: 'zoom-in', flexShrink: 0, border: '1px solid var(--color-border-secondary)' }}
                          onClick={handleView} />
                      );
                    })}
                  </div>
                </div>
                );
              })()}

              {appointment.status === 'reserved' && !(appointment.reservationPayment?.receiptUrls?.length || appointment.reservationPayment?.receiptUrl) && (
                <button onClick={handleUploadReceipt} className="adet-reservation__upload-btn">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M14 10v2.667A1.333 1.333 0 0112.667 14H3.333A1.333 1.333 0 012 12.667V10M11.333 5.333L8 2m0 0L4.667 5.333M8 2v8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                  Subir Recibo
                </button>
              )}
            </>
          ) : (
            <>
              <div className="adet-reservation__empty-msg">
                <svg width="40" height="40" viewBox="0 0 40 40" fill="none" style={{ margin: '0 auto 8px' }}>
                  <circle cx="20" cy="20" r="17" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3"/>
                  <path d="M20 13v14M13 20h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                </svg>
                <p>Sin reserva registrada</p>
                <p className="adet-reservation__empty-sub">Adelanto opcional para asegurar la cita</p>
              </div>
              {appointment.status === 'reserved' && (
                <button onClick={handleUploadReceipt} className="adet-reservation__upload-btn">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M14 10v2.667A1.333 1.333 0 0112.667 14H3.333A1.333 1.333 0 012 12.667V10M11.333 5.333L8 2m0 0L4.667 5.333M8 2v8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                  Registrar Reserva (Opcional)
                </button>
              )}
            </>
          )}

          <div className="adet-reservation__note">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0, marginTop: '1px' }}>
              <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.5"/>
              <path d="M7 6.5V10M7 4.5h.005" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
            La reserva es un adelanto independiente del pago del paquete.
          </div>
        </div>
      </div>

      {/* Photos Gallery Card */}
      {(() => {
        // Lógica para mostrar/ocultar galería de fotos
        const hasPhotos = appointment.patientRecords?.some((record: any) => {
          const beforePhotos = record.beforePhotoUrls as string[] | null;
          const afterPhotos = record.afterPhotoUrls as string[] | null;
          return (beforePhotos && beforePhotos.length > 0) || (afterPhotos && afterPhotos.length > 0);
        });

        // Ocultar si: NO hay fotos Y estado es 'reserved'
        if (!hasPhotos && appointment.status === 'reserved') {
          return null;
        }

        // Mostrar para estados activos
        if (['attended', 'reserved', 'in_progress'].includes(appointment.status)) {
          return (
        <div className="glass-card">
          <div className="card-header">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" stroke="currentColor" strokeWidth="2"/>
              <circle cx="8.5" cy="8.5" r="1.5" stroke="currentColor" strokeWidth="2"/>
              <path d="M21 15l-5-5L5 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <h2>Fotos del Tratamiento</h2>
          </div>

          {/* Resumen de slots */}
          <div className="apt-detail__photo-summary">
            <div className="apt-detail__photo-summary-item apt-detail__photo-summary-item--before">
              <span className="apt-detail__photo-badge apt-detail__photo-badge--before">ANTES</span>
              <div className="apt-detail__slot-chips">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className={`apt-detail__slot-chip apt-detail__slot-chip--before${i < beforeCount ? ' apt-detail__slot-chip--filled' : ''}`} />
                ))}
              </div>
              <span className="apt-detail__photo-summary-count">{beforeCount}/6</span>
            </div>
            <div className="apt-detail__photo-summary-sep" />
            <div className="apt-detail__photo-summary-item apt-detail__photo-summary-item--after">
              <span className="apt-detail__photo-badge apt-detail__photo-badge--after">DESPUÉS</span>
              <div className="apt-detail__slot-chips">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className={`apt-detail__slot-chip apt-detail__slot-chip--after${i < afterCount ? ' apt-detail__slot-chip--filled' : ''}`} />
                ))}
              </div>
              <span className="apt-detail__photo-summary-count">{afterCount}/6</span>
            </div>

            {/* View Mode Switcher */}
            {appointment.patientRecords?.some((record: any) => {
              const beforePhotos = record.beforePhotoUrls as string[] | null;
              const afterPhotos = record.afterPhotoUrls as string[] | null;
              return (beforePhotos && beforePhotos.length > 0) && (afterPhotos && afterPhotos.length > 0);
            }) && (
              <div className="apt-detail__view-switcher" style={{ marginLeft: 'auto' }}>
                <button
                  className={`apt-detail__view-btn ${photoViewMode === 'list' ? 'apt-detail__view-btn--active' : ''}`}
                  onClick={() => setPhotoViewMode('list')}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ marginRight: '6px', display: 'inline' }}>
                    <rect x="2" y="2" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                    <rect x="9" y="2" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                    <rect x="2" y="9" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                    <rect x="9" y="9" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                  </svg>
                  Lista
                </button>
                <button
                  className={`apt-detail__view-btn ${photoViewMode === 'compare' ? 'apt-detail__view-btn--active' : ''}`}
                  onClick={() => setPhotoViewMode('compare')}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ marginRight: '6px', display: 'inline' }}>
                    <rect x="2" y="2" width="5" height="12" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                    <rect x="9" y="2" width="5" height="12" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                  </svg>
                  Comparar
                </button>
              </div>
            )}
          </div>

          {appointment.patientRecords && appointment.patientRecords.length > 0 ? (
            appointment.patientRecords.map((record: any) => {
            const beforePhotos = record.beforePhotoUrls as string[] | null;
            const afterPhotos = record.afterPhotoUrls as string[] | null;
            const hasPhotos = (beforePhotos && beforePhotos.length > 0) || (afterPhotos && afterPhotos.length > 0);

            if (!hasPhotos) return null;

            return (
              <div key={record.id} className="apt-detail__photo-gallery">
                {/* Comparison View */}
                {photoViewMode === 'compare' && beforePhotos && afterPhotos && beforePhotos.length > 0 && afterPhotos.length > 0 ? (
                  <div className="apt-detail__comparison-view">
                    {/* Before Side */}
                    <div className="apt-detail__comparison-side">
                      <h3>
                        <span className="apt-detail__photo-badge apt-detail__photo-badge--before" style={{ marginRight: '8px' }}>
                          ANTES
                        </span>
                        {beforePhotos.length} foto{beforePhotos.length > 1 ? 's' : ''}
                      </h3>
                      <div className="apt-detail__photo-grid">
                        {beforePhotos.map((url, index) => (
                          <div key={index} className="apt-detail__photo-card" onClick={() => openViewer(beforePhotos.map(u => getReceiptUrl(u) || u), index)}>
                            <img src={getReceiptUrl(url) || ''} alt={`Antes ${index + 1}`} className="apt-detail__photo-img" />
                            <div className="apt-detail__photo-overlay">Foto {index + 1}</div>
                            {canMarkAttended && (
                              <button className="apt-detail__photo-delete" title="Eliminar foto"
                                onClick={(e) => { e.stopPropagation(); setPhotoToDelete({ url, type: 'before' }); }}>
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* After Side */}
                    <div className="apt-detail__comparison-side">
                      <h3>
                        <span className="apt-detail__photo-badge apt-detail__photo-badge--after" style={{ marginRight: '8px' }}>
                          DESPUÉS
                        </span>
                        {afterPhotos.length} foto{afterPhotos.length > 1 ? 's' : ''}
                      </h3>
                      <div className="apt-detail__photo-grid">
                        {afterPhotos.map((url, index) => (
                          <div key={index} className="apt-detail__photo-card" onClick={() => openViewer(afterPhotos.map(u => getReceiptUrl(u) || u), index)}>
                            <img src={getReceiptUrl(url) || ''} alt={`Después ${index + 1}`} className="apt-detail__photo-img" />
                            <div className="apt-detail__photo-overlay">Foto {index + 1}</div>
                            {canMarkAttended && (
                              <button className="apt-detail__photo-delete" title="Eliminar foto"
                                onClick={(e) => { e.stopPropagation(); setPhotoToDelete({ url, type: 'after' }); }}>
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* List View - Before Photos */}
                    {beforePhotos && beforePhotos.length > 0 && (() => {
                      const selectedBeforeCount = [...selectedPhotos.values()].filter(t => t === 'before').length;
                      return (
                      <div className="apt-detail__photo-section">
                        <div className="apt-detail__photo-header">
                          <span className="apt-detail__photo-badge apt-detail__photo-badge--before">ANTES</span>
                          <span className="apt-detail__photo-count">{beforePhotos.length} foto{beforePhotos.length > 1 ? 's' : ''}</span>
                          {canMarkAttended && (
                            <button
                              type="button"
                              onClick={toggleSelectMode}
                              style={{
                                marginLeft: 'auto', background: 'none', border: `1px solid ${isSelectMode ? 'var(--color-error)' : 'var(--color-border-primary)'}`,
                                borderRadius: 'var(--radius-md)', padding: '3px 10px', fontSize: '12px',
                                color: isSelectMode ? 'var(--color-error)' : 'var(--color-text-tertiary)', cursor: 'pointer',
                              }}
                            >
                              {isSelectMode ? 'Cancelar' : 'Seleccionar'}
                            </button>
                          )}
                        </div>
                        {isSelectMode && selectedBeforeCount > 0 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveSelectedByType('before')}
                            style={{
                              width: '100%', marginBottom: '8px', padding: '8px',
                              background: 'var(--color-error)', color: 'white', border: 'none',
                              borderRadius: 'var(--radius-lg)', cursor: 'pointer', fontWeight: 600, fontSize: '13px',
                            }}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline', verticalAlign: 'middle', marginRight: '6px' }}><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6M10 11v6M14 11v6M9 6V4h6v2"/></svg>
                        Eliminar seleccionadas ({selectedBeforeCount})
                          </button>
                        )}
                        <div className="apt-detail__photo-grid">
                          {beforePhotos.map((url, index) => {
                            const isSelected = selectedPhotos.has(url);
                            return (
                              <div
                                key={index}
                                className="apt-detail__photo-card"
                                style={{ cursor: isSelectMode ? 'pointer' : undefined }}
                                onClick={isSelectMode
                                  ? (e) => { e.stopPropagation(); togglePhotoSelect(url, 'before'); }
                                  : () => openViewer(beforePhotos.map(u => getReceiptUrl(u) || u), index)}
                                onTouchStart={!isDesktop ? () => handlePhotoTouchStart(url, 'before') : undefined}
                                onTouchEnd={!isDesktop ? handlePhotoTouchEnd : undefined}
                                onTouchMove={!isDesktop ? handlePhotoTouchEnd : undefined}
                              >
                                <img
                                  src={getReceiptUrl(url) || ''}
                                  alt={`Antes ${index + 1}`}
                                  className="apt-detail__photo-img"
                                  style={{ opacity: isSelectMode && !isSelected ? 0.45 : 1, transition: 'opacity 0.15s' }}
                                />
                                <div className="apt-detail__photo-overlay">Foto {index + 1}</div>
                                {canMarkAttended && !isSelectMode && (
                                  <button className="apt-detail__photo-delete" title="Eliminar foto"
                                    onClick={(e) => { e.stopPropagation(); setPhotoToDelete({ url, type: 'before' }); }}>
                                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
                                  </button>
                                )}
                                {canMarkAttended && isSelectMode && (
                                  <div style={{
                                    position: 'absolute', top: 6, left: 6,
                                    width: 22, height: 22, borderRadius: '50%',
                                    border: `2px solid ${isSelected ? 'var(--color-error)' : 'white'}`,
                                    background: isSelected ? 'var(--color-error)' : 'rgba(0,0,0,0.35)',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    pointerEvents: 'none',
                                  }}>
                                    {isSelected && <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M10 3L5 8.5L2 5.5" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                      );
                    })()}

                {/* After Photos */}
                {afterPhotos && afterPhotos.length > 0 && (() => {
                  const selectedAfterCount = [...selectedPhotos.values()].filter(t => t === 'after').length;
                  return (
                  <div className="apt-detail__photo-section">
                    <div className="apt-detail__photo-header">
                      <span className="apt-detail__photo-badge apt-detail__photo-badge--after">DESPUÉS</span>
                      <span className="apt-detail__photo-count">{afterPhotos.length} foto{afterPhotos.length > 1 ? 's' : ''}</span>
                      {canMarkAttended && (
                        <button
                          type="button"
                          onClick={toggleSelectMode}
                          style={{
                            marginLeft: 'auto', background: 'none', border: `1px solid ${isSelectMode ? 'var(--color-error)' : 'var(--color-border-primary)'}`,
                            borderRadius: 'var(--radius-md)', padding: '3px 10px', fontSize: '12px',
                            color: isSelectMode ? 'var(--color-error)' : 'var(--color-text-tertiary)', cursor: 'pointer',
                          }}
                        >
                          {isSelectMode ? 'Cancelar' : 'Seleccionar'}
                        </button>
                      )}
                    </div>
                    {isSelectMode && selectedAfterCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveSelectedByType('after')}
                        style={{
                          width: '100%', marginBottom: '8px', padding: '8px',
                          background: 'var(--color-error)', color: 'white', border: 'none',
                          borderRadius: 'var(--radius-lg)', cursor: 'pointer', fontWeight: 600, fontSize: '13px',
                        }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline', verticalAlign: 'middle', marginRight: '6px' }}><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6M10 11v6M14 11v6M9 6V4h6v2"/></svg>
                        Eliminar seleccionadas ({selectedAfterCount})
                      </button>
                    )}
                    <div className="apt-detail__photo-grid">
                      {afterPhotos.map((url, index) => {
                        const isSelected = selectedPhotos.has(url);
                        return (
                          <div
                            key={index}
                            className="apt-detail__photo-card"
                            style={{ cursor: isSelectMode ? 'pointer' : undefined }}
                            onClick={isSelectMode
                              ? (e) => { e.stopPropagation(); togglePhotoSelect(url, 'after'); }
                              : () => openViewer(afterPhotos.map(u => getReceiptUrl(u) || u), index)}
                            onTouchStart={!isDesktop ? () => handlePhotoTouchStart(url, 'after') : undefined}
                            onTouchEnd={!isDesktop ? handlePhotoTouchEnd : undefined}
                            onTouchMove={!isDesktop ? handlePhotoTouchEnd : undefined}
                          >
                            <img
                              src={getReceiptUrl(url) || ''}
                              alt={`Después ${index + 1}`}
                              className="apt-detail__photo-img"
                              style={{ opacity: isSelectMode && !isSelected ? 0.45 : 1, transition: 'opacity 0.15s' }}
                            />
                            <div className="apt-detail__photo-overlay">Foto {index + 1}</div>
                            {canMarkAttended && !isSelectMode && (
                              <button className="apt-detail__photo-delete" title="Eliminar foto"
                                onClick={(e) => { e.stopPropagation(); setPhotoToDelete({ url, type: 'after' }); }}>
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
                              </button>
                            )}
                            {canMarkAttended && isSelectMode && (
                              <div style={{
                                position: 'absolute', top: 6, left: 6,
                                width: 22, height: 22, borderRadius: '50%',
                                border: `2px solid ${isSelected ? 'var(--color-error)' : 'white'}`,
                                background: isSelected ? 'var(--color-error)' : 'rgba(0,0,0,0.35)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                pointerEvents: 'none',
                              }}>
                                {isSelected && <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M10 3L5 8.5L2 5.5" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  );
                })()}
                  </>
                )}
              </div>
            );
          })
          ) : (
            <div className="apt-detail__photo-empty">
              <svg width="64" height="64" viewBox="0 0 64 64" fill="none" className="apt-detail__photo-empty-icon">
                <rect x="8" y="8" width="48" height="48" rx="4" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4"/>
                <circle cx="20" cy="20" r="3" stroke="currentColor" strokeWidth="2"/>
                <path d="M56 40L40 24L8 56" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              <p className="apt-detail__photo-empty-title">
                No hay fotos del tratamiento
              </p>
              <p className="apt-detail__photo-empty-text">
                Usa los botones de abajo para agregar fotos de antes y después
              </p>
            </div>
          )}

          {/* Upload Buttons */}
          {canMarkAttended && (
            <div className="apt-detail__upload-buttons">
              <button
                className="apt-detail__upload-btn"
                onClick={() => {
                  setPhotoUploadType('before');
                  setShowPhotoUploadModal(true);
                }}
                disabled={beforeCount >= 6}
              >
                <div className="apt-detail__upload-btn-content">
                  <div className="apt-detail__upload-btn-label">
                    <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                      <path d="M17.5 12.5v3.333a1.667 1.667 0 01-1.667 1.667H4.167A1.667 1.667 0 012.5 15.833V12.5M14.167 6.667L10 2.5m0 0L5.833 6.667M10 2.5v10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                    {beforeCount >= 6 ? 'Antes · Completo' : 'Agregar · Antes'}
                  </div>
                  <div className="apt-detail__upload-btn-slots">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className={`apt-detail__slot-chip apt-detail__slot-chip--before${i < beforeCount ? ' apt-detail__slot-chip--filled' : ''}`} />
                    ))}
                    <span className="apt-detail__slot-label">{beforeCount}/6</span>
                  </div>
                </div>
              </button>
              <button
                className="apt-detail__upload-btn apt-detail__upload-btn--after"
                onClick={() => {
                  setPhotoUploadType('after');
                  setShowPhotoUploadModal(true);
                }}
                disabled={afterCount >= 6}
              >
                <div className="apt-detail__upload-btn-content">
                  <div className="apt-detail__upload-btn-label">
                    <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                      <path d="M17.5 12.5v3.333a1.667 1.667 0 01-1.667 1.667H4.167A1.667 1.667 0 012.5 15.833V12.5M14.167 6.667L10 2.5m0 0L5.833 6.667M10 2.5v10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                    {afterCount >= 6 ? 'Después · Completo' : 'Agregar · Después'}
                  </div>
                  <div className="apt-detail__upload-btn-slots">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className={`apt-detail__slot-chip apt-detail__slot-chip--after${i < afterCount ? ' apt-detail__slot-chip--filled' : ''}`} />
                    ))}
                    <span className="apt-detail__slot-label">{afterCount}/6</span>
                  </div>
                </div>
              </button>
            </div>
          )}
        </div>
          );
        }

        return null;
      })()}

      {/* Body Measurements Card — oculto temporalmente, lógica en replanteamiento */}
      {null as React.ReactNode}

      {/* Appointment Notes Card */}
      <div className="glass-card">
        <div className="card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
              <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <h2>Notas de Atención</h2>
          </div>
        </div>

        {/* Add Note Form */}
        <div style={{ marginBottom: 'var(--spacing-lg)' }}>
          <textarea
            className="adet-note-textarea"
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            placeholder="Agregar una nota sobre esta cita (reacciones, alergias, observaciones, etc.)"
            disabled={isSubmittingNote}
          />
          <Button
            onClick={handleAddNote}
            disabled={!newNote.trim() || isSubmittingNote}
            variant="primary"
            size="medium"
          >
            {isSubmittingNote ? 'Agregando...' : 'Agregar Nota'}
          </Button>
        </div>

        {/* Notes List */}
        {appointment.appointmentNotes && appointment.appointmentNotes.length > 0 ? (
          <div className="adet-notes-list">
            {appointment.appointmentNotes.map((note) => (
              <div key={note.id} className="adet-note-item">
                <div className="adet-note-item__header">
                  <div>
                    <span className="adet-note-item__author">
                      {note.createdBy?.firstName} {note.createdBy?.lastName}
                    </span>
                    <span className="adet-note-item__role">
                      {(() => {
                        const roleName = typeof note.createdBy?.role === 'string' ? note.createdBy.role : note.createdBy?.role?.name;
                        if (roleName === Role.admin) return 'Admin';
                        if (roleName === Role.medical_staff) return 'Personal Médico';
                        if (roleName === Role.sales) return 'Vendedor';
                        return note.createdBy?.role && typeof note.createdBy.role !== 'string' ? note.createdBy.role.displayName : roleName;
                      })()}
                    </span>
                  </div>
                  <span className="adet-note-item__date">
                    {new Date(note.createdAt).toLocaleString('es-PE', {
                      day: '2-digit', month: '2-digit', year: 'numeric',
                      hour: '2-digit', minute: '2-digit'
                    })}
                  </span>
                </div>
                <p className="adet-note-item__text">{note.note}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="adet-notes-empty">No hay notas para esta cita. Agrega la primera nota arriba.</p>
        )}
      </div>

      {/* System Info Card */}
      <div className="glass-card system-card">
        <div
          className="card-header card-header--collapsible"
          onClick={() => setSystemInfoExpanded(!systemInfoExpanded)}
          style={{ cursor: 'pointer' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2"/>
              <path d="M12 16v-4M12 8h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
            <h2>Información del Sistema</h2>
          </div>
          <svg
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
            style={{
              transition: 'transform 0.2s ease',
              transform: systemInfoExpanded ? 'rotate(180deg)' : 'rotate(0deg)'
            }}
          >
            <path d="M5 7.5l5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>

        {systemInfoExpanded && (
        <div className="system-info">
          <div className="system-item">
            <span className="system-label">Creado por</span>
            <span className="system-value">
              {appointment.createdBy
                ? `${appointment.createdBy.firstName} ${appointment.createdBy.lastName}`
                : '-'}
            </span>
          </div>
          {appointment.externalSource === 'crm' && (
            <div className="system-item">
              <span className="system-label">Origen</span>
              <span className="system-value">Agendada desde el CRM</span>
            </div>
          )}
          <div className="system-item">
            <span className="system-label">Fecha de Creación</span>
            <span className="system-value">
              {new Date(appointment.createdAt).toLocaleString('es-PE')}
            </span>
          </div>
          {appointment.attendedBy && (
            <div className="system-item">
              <span className="system-label">Estado cambiado por</span>
              <span className="system-value">
                {`${appointment.attendedBy.firstName} ${appointment.attendedBy.lastName}`}
              </span>
            </div>
          )}
          {appointment.attendedAt && (
            <div className="system-item">
              <span className="system-label">Fecha de Atención</span>
              <span className="system-value">
                {new Date(appointment.attendedAt).toLocaleString('es-PE')}
              </span>
            </div>
          )}
          <div className="system-item full">
            <span className="system-label">ID del Sistema</span>
            <code className="system-id">{appointment.id}</code>
          </div>
        </div>
        )}
      </div>

      {/* Action Buttons */}
      <div className="action-buttons">
        <button className="action-btn primary" onClick={handleViewPatient}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M16.667 17.5v-1.667a3.333 3.333 0 00-3.334-3.333H6.667a3.333 3.333 0 00-3.334 3.333V17.5M10 9.167A3.333 3.333 0 1010 2.5a3.333 3.333 0 000 6.667z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Ver Paciente
        </button>
        <button className="action-btn success" onClick={() => addToGoogleCalendar(appointment)}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <rect x="3.333" y="3.333" width="13.333" height="13.333" rx="1.667" stroke="currentColor" strokeWidth="2"/>
            <path d="M3.333 8.333h13.334M13.333 1.667v3.333M6.667 1.667v3.333" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
          </svg>
          Google Calendar
        </button>
        <button className="action-btn secondary" onClick={() => downloadICSFile(appointment)}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M17.5 12.5v3.333a1.667 1.667 0 01-1.667 1.667H4.167A1.667 1.667 0 012.5 15.833V12.5M5.833 8.333L10 12.5m0 0l4.167-4.167M10 12.5v-10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Descargar .ics
        </button>
      </div>

      {/* Upload Reservation Modal */}
      <UploadReservationModal
        isOpen={showUploadModal}
        onClose={() => setShowUploadModal(false)}
        onSubmit={handleUploadSubmit}
        fixedAmount={appointment?.reservationPayment?.amountPaid ? Number(appointment.reservationPayment.amountPaid) : undefined}
      />

      {/* Upload Photos Modal */}
      {appointment && (
        <UploadPhotosModal
          isOpen={showPhotoUploadModal}
          onClose={() => setShowPhotoUploadModal(false)}
          onSubmit={handlePhotoUpload}
          type={photoUploadType}
          appointmentId={appointment.id}
          existingCount={photoUploadType === 'before' ? beforeCount : afterCount}
        />
      )}

      {viewerImages.length > 0 && (
        <ImageViewer images={viewerImages} initialIndex={viewerIndex} onClose={closeViewer} />
      )}
    </div>

    {sellingGoldenOffer && (
      <GoldenOfferModal
        appointmentId={appointment.id}
        treatments={replaceableTreatments}
        onClose={() => setSellingGoldenOffer(false)}
        onSold={async (notice) => {
          setSellingGoldenOffer(false);
          setPackageNotice(notice);
          // Tratamientos, deuda y saldo a favor cambiaron: se vuelve a pedir todo.
          setFinancialsVersion(version => version + 1);
          await Promise.all([loadAppointment(appointment.id, true), loadPatientData(appointment.patientId)]);
        }}
      />
    )}

    {changingPackageId && (
      <ChangePackageModal
        serviceInstanceId={changingPackageId}
        appointmentId={appointment.id}
        patientId={appointment.patientId}
        showCommissionNote={seesCommissions}
        onClose={() => setChangingPackageId(null)}
        onGoToPatient={(patientId) => navigate(`/patients/${patientId}`)}
        onChanged={async (result) => {
          setChangingPackageId(null);
          setPackageNotice(result.balanceDelta > 0
            ? `Paquete cambiado. Se sumaron ${soles(result.balanceDelta)} a su saldo a favor.`
            : 'Paquete cambiado.');
          // El precio, lo pagado y el saldo a favor cambiaron: se vuelve a pedir todo.
          setFinancialsVersion(version => version + 1);
          await Promise.all([loadAppointment(appointment.id, true), loadPatientData(appointment.patientId)]);
        }}
      />
    )}

    {commissionTargetId && (
      <ManualCommissionModal
        appointment={appointment}
        initialServiceInstanceId={commissionTargetId}
        taken={takenStatusByTreatment(manualCommissions)}
        onClose={() => setCommissionTargetId(null)}
        onCreated={() => {
          setCommissionTargetId(null);
          toast.success('Comisión registrada. Queda pendiente hasta que administración la apruebe.');
          setManualCommissionsVersion(version => version + 1);
        }}
      />
    )}

    {/* Barra de estado sticky — siempre visible al fondo del área de contenido, fuera del detalle */}
    <StateTransitionSelector
      key={appointment.attendees?.length ?? 0}
      currentStatus={appointment.status}
      appointmentId={appointment.id}
      appointment={appointment}
      concludedTreatments={concludedTreatments}
      canRevertConclusion={roleName === Role.admin}
      onRevertConclusion={setRevertingConclusionId}
      onTransition={async (newStatus) => {
        if (newStatus === 'attended') {
          if (!appointment.attendees || appointment.attendees.length === 0) {
            setAttendeeRequiredError(true);
            setTimeout(() => {
              attendeeErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 0);
            const handledErr = new Error('Debe agregar al menos un profesional');
            (handledErr as any).handled = true;
            throw handledErr;
          }
          setAttendeeRequiredError(false);
          await appointmentsService.markAsAttended(appointment.id);
        } else {
          const updated = await appointmentsService.updateAppointment(appointment.id, { status: newStatus });
          // Al cancelar, el servidor dice qué tratamientos quedaron sin ninguna cita: se pregunta por ellos.
          const left = newStatus === 'cancelled' ? updated.packagesWithoutAppointment ?? [] : [];
          if (left.length > 0) setLeftWithoutAppointment(left);
        }
        await loadAppointment(appointment.id, true);
      }}
      disabled={false}
      fixedBottom={true}
    />

    {revertingConclusionId && (
      <RevertConclusionModal
        serviceInstanceId={revertingConclusionId}
        onClose={() => setRevertingConclusionId(null)}
        onReverted={async (result) => {
          setRevertingConclusionId(null);
          setPackageNotice(result.balanceDelta < 0
            ? `Conclusión deshecha. Se descontaron ${soles(-result.balanceDelta)} de su saldo a favor. Ya puede reabrir la cita.`
            : 'Conclusión deshecha. Ya puede reabrir la cita.');
          // El tratamiento, su precio y el saldo a favor cambiaron: se vuelve a pedir todo.
          setFinancialsVersion(version => version + 1);
          await Promise.all([loadAppointment(appointment.id, true), loadPatientData(appointment.patientId)]);
        }}
      />
    )}

    {leftWithoutAppointment && (
      <PackagesWithoutAppointmentPrompt
        packages={leftWithoutAppointment}
        onDone={async (stopped) => {
          setLeftWithoutAppointment(null);
          if (stopped.length === 0) return;
          // El precio, la deuda y el saldo a favor cambiaron: se vuelve a pedir todo.
          setFinancialsVersion(version => version + 1);
          await Promise.all([loadAppointment(appointment.id, true), loadPatientData(appointment.patientId)]);
        }}
      />
    )}

    <ConfirmModal
      isOpen={photoToDelete !== null}
      title="Eliminar foto"
      message={`¿Eliminar esta foto de ${photoToDelete?.type === 'after' ? '«después»' : '«antes»'}? No se puede deshacer.`}
      details={photoToDelete && <img src={photoToDelete.url} alt="" className="photo-delete-preview" />}
      confirmLabel="Eliminar foto"
      loading={isDeletingPhoto}
      loadingLabel="Eliminando..."
      onConfirm={handleRemovePhoto}
      onCancel={() => setPhotoToDelete(null)}
    />
    </>
  );
};
