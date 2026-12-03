import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { appointmentsService, GetAppointmentsParams } from '../services/appointments.service';
import { Appointment, AppointmentStatus, Role, type PackageWithoutAppointment } from '../types';
import { Button } from '../components/Button';
import { Select } from '../components/Select';
import { Pagination } from '../components/Pagination';
import { TableSkeleton, Skeleton, SkeletonRegion } from '../components/ui/Skeleton';
import { DatePicker } from '../components/DatePicker';
import { Calendar } from '../components/calendar/Calendar';
import { CalendarMoveModal, type AppliedChange } from '../components/calendar/CalendarMoveModal';
import type { ScheduleChange } from '../components/calendar/TimeGrid';
import { AppointmentRescheduleModal } from '../components/AppointmentRescheduleModal';
import { AppointmentNoShowModal } from '../components/AppointmentNoShowModal';
import type { AppointmentActionTarget } from '../components/AppointmentActionSummary';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useCalendarAppointments } from '../hooks/useCalendarAppointments';
import { type CalendarFilters, DEFAULT_FILTERS, toActionTarget } from '../utils/calendarAppointments';
import { type CalendarView, dayKey, startOfDay, visibleRange } from '../utils/calendarGrid';
import { clock, shortDate } from '../utils/calendarTexts';
import { apiErrorMessage } from '../utils/apiError';
import { KanbanBoard } from '../components/KanbanBoard';
import { PackagesWithoutAppointmentPrompt } from '../components/PackagesWithoutAppointmentPrompt';
import { getLocalDateString, addDays, isValidDate, parseLocalDate } from '../utils/dateUtils';
import '../styles/appointments-page.css';

type ViewMode = 'list' | 'calendar' | 'kanban';

const CALENDAR_VIEWS: CalendarView[] = ['day', 'week', 'month'];
const FILTERS_KEY = 'dermicapro.calendar.filters';
/** Cuánto se ofrece «Deshacer» después de mover una cita. */
const UNDO_MS = 10_000;

/** Los filtros de la agenda se conservan al entrar a una cita y volver (misma pestaña). */
function readStoredFilters(): CalendarFilters {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(FILTERS_KEY) ?? 'null') as Partial<CalendarFilters> | null;
    if (!stored) return DEFAULT_FILTERS;
    const statuses = Object.values(AppointmentStatus) as string[];
    return {
      search: typeof stored.search === 'string' ? stored.search : '',
      hiddenStatuses: Array.isArray(stored.hiddenStatuses)
        ? stored.hiddenStatuses.filter((status) => statuses.includes(status))
        : DEFAULT_FILTERS.hiddenStatuses,
      staffId: typeof stored.staffId === 'string' ? stored.staffId : '',
      sellerId: typeof stored.sellerId === 'string' ? stored.sellerId : '',
      serviceId: typeof stored.serviceId === 'string' ? stored.serviceId : '',
    };
  } catch {
    return DEFAULT_FILTERS;
  }
}

export const AppointmentsPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const { user } = useAuth();
  const role = (typeof user?.role === 'object' ? user.role.name : user?.role) as Role | undefined;
  const toast = useToast();

  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Tratamientos que una cancelación dejó sin ninguna cita: se pregunta por ellos.
  const [leftWithoutAppointment, setLeftWithoutAppointment] = useState<PackageWithoutAppointment[] | null>(null);

  const [kanbanAppointments, setKanbanAppointments] = useState<Appointment[]>([]);

  // Inicializar estados desde URL
  const [viewMode, setViewMode] = useState<ViewMode>((searchParams.get('view') as ViewMode) || 'calendar');
  const [statusFilter, setStatusFilter] = useState<AppointmentStatus | ''>(
    (searchParams.get('status') as AppointmentStatus) || ''
  );
  // ✅ Usar dateUtils para obtener fechas locales correctamente
  const today = getLocalDateString();
  const oneWeekLater = getLocalDateString(addDays(new Date(), 7));
  const [dateFrom, setDateFrom] = useState(searchParams.get('dateFrom') || today);
  const [dateTo, setDateTo] = useState(searchParams.get('dateTo') || oneWeekLater);
  const [currentPage, setCurrentPage] = useState(Number(searchParams.get('page')) || 1);
  const [showCancelled, setShowCancelled] = useState(searchParams.get('showCancelled') === 'true');
  const [calendarView, setCalendarView] = useState<CalendarView>(() => {
    const requested = searchParams.get('calendarView') as CalendarView | null;
    return requested && CALENDAR_VIEWS.includes(requested) ? requested : 'week';
  });

  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  // La agenda abre en la fecha del enlace (`date`, o el «desde» de un enlace anterior); sin ella, hoy.
  const [calendarDate, setCalendarDate] = useState(() => {
    const requested = searchParams.get('date') || searchParams.get('dateFrom');
    return requested && isValidDate(requested) ? parseLocalDate(requested) : startOfDay(new Date());
  });
  const [calendarFilters, setCalendarFilters] = useState<CalendarFilters>(readStoredFilters);
  // Cambio de hora o duración hecho en la agenda, esperando confirmación.
  const [pendingChange, setPendingChange] = useState<ScheduleChange | null>(null);
  const [lastChange, setLastChange] = useState<AppliedChange | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [calendarAction, setCalendarAction] = useState<{ kind: 'reschedule' | 'no_show'; target: AppointmentActionTarget } | null>(null);

  const calendarRange = useMemo(() => visibleRange(calendarView, calendarDate), [calendarView, calendarDate]);
  const calendar = useCalendarAppointments({
    from: calendarRange.from,
    to: calendarRange.to,
    enabled: viewMode === 'calendar',
    paused: pendingChange !== null || calendarAction !== null,
  });

  const [limit, setLimit] = useState(10);

  const loadAppointments = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const params: GetAppointmentsParams = {
        page: currentPage,
        limit,
        status: statusFilter || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        showCancelled: showCancelled,
      };

      const response = await appointmentsService.getAppointments(params);
      setAppointments(response.data);
      setTotalPages(response.pagination.totalPages);
      setTotal(response.pagination.total);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Error al cargar citas');
    } finally {
      setIsLoading(false);
    }
  };

  const loadKanbanAppointments = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const params: GetAppointmentsParams = {
        limit: 500,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        showCancelled: true,
      };

      const response = await appointmentsService.getAppointments(params);
      setKanbanAppointments(response.data);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Error al cargar citas');
    } finally {
      setIsLoading(false);
    }
  };

  // Sincronizar filtros con URL
  useEffect(() => {
    const params: Record<string, string> = {};

    if (viewMode !== 'calendar') params.view = viewMode;
    if (statusFilter) params.status = statusFilter;
    if (viewMode === 'calendar') {
      // La agenda tiene su propia fecha: el enlace abre el mismo día, semana o mes.
      if (dayKey(calendarDate) !== getLocalDateString()) params.date = dayKey(calendarDate);
      if (calendarView !== 'week') params.calendarView = calendarView;
    } else {
      if (dateFrom) params.dateFrom = dateFrom;
      if (dateTo) params.dateTo = dateTo;
      if (currentPage > 1) params.page = currentPage.toString();
      if (showCancelled) params.showCancelled = 'true';
    }

    setSearchParams(params, { replace: true });
  }, [viewMode, statusFilter, dateFrom, dateTo, currentPage, showCancelled, calendarView, calendarDate]);

  useEffect(() => {
    if (viewMode === 'list') {
      loadAppointments();
    } else if (viewMode === 'kanban') {
      loadKanbanAppointments();
    }
  }, [currentPage, limit, statusFilter, dateFrom, dateTo, viewMode, showCancelled]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(FILTERS_KEY, JSON.stringify(calendarFilters));
    } catch {
      // Sin almacenamiento: los filtros duran lo que la pantalla.
    }
  }, [calendarFilters]);

  // «Deshacer» se ofrece unos segundos después de mover una cita.
  useEffect(() => {
    if (!lastChange || undoing) return;
    const timer = window.setTimeout(() => setLastChange(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [lastChange, undoing]);

  const handleClearFilters = () => {
    setStatusFilter('');
    setDateFrom('');
    setDateTo('');
    setCurrentPage(1);
  };

  const handleCreateAppointment = useCallback(() => navigate('/appointments/new'), [navigate]);

  const handleCardClick = (appointment: Appointment) => {
    navigate(`/appointments/${appointment.id}`);
  };

  const handleAppointmentClick = useCallback(
    (appointment: Appointment) => navigate(`/appointments/${appointment.id}`),
    [navigate],
  );

  const reloadCalendar = calendar.reload;

  const handleChangeSaved = (applied: AppliedChange) => {
    setPendingChange(null);
    setLastChange(applied);
    reloadCalendar();
  };

  /** Devuelve la cita a la hora y duración que tenía antes del último cambio. */
  const handleUndoChange = async () => {
    if (!lastChange) return;
    try {
      setUndoing(true);
      await appointmentsService.updateAppointment(lastChange.appointmentId, {
        scheduledDate: lastChange.previousDate,
        durationMinutes: lastChange.previousDuration,
        changeReason: 'Se deshizo el cambio hecho en la agenda',
        expectedStatus: lastChange.status,
        expectedScheduledDate: lastChange.newDate,
      });
      toast.success(`La cita de ${lastChange.patientName} volvió a su horario anterior`);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'No se pudo deshacer el cambio. Revisa cómo quedó la cita.'));
    } finally {
      setUndoing(false);
      setLastChange(null);
      reloadCalendar();
    }
  };

  const openCalendarAction = (kind: 'reschedule' | 'no_show') => (appointment: Appointment) => {
    const target = toActionTarget(appointment);
    if (target) setCalendarAction({ kind, target });
  };
  const closeCalendarAction = (reload: boolean) => {
    setCalendarAction(null);
    if (reload) reloadCalendar();
  };

  const handleKanbanStatusChange = async (appointmentId: string, newStatus: AppointmentStatus) => {
    const updated = await appointmentsService.updateAppointment(appointmentId, { status: newStatus });
    // Al cancelar, el servidor dice qué tratamientos quedaron sin ninguna cita: se pregunta por ellos.
    const left = newStatus === AppointmentStatus.cancelled ? updated.packagesWithoutAppointment ?? [] : [];
    if (left.length > 0) setLeftWithoutAppointment(left);
    loadKanbanAppointments();
  };

  const handleKanbanAttended = async (appointmentId: string) => {
    await appointmentsService.markAsAttended(appointmentId);
    loadKanbanAppointments();
  };

  const handleCreateAt = useCallback(
    (start: Date, durationMinutes: number) =>
      navigate(`/appointments/new?scheduledDate=${encodeURIComponent(start.toISOString())}&durationMinutes=${durationMinutes}`),
    [navigate],
  );

  const statusConfig: Record<AppointmentStatus, { label: string }> = {
    reserved: { label: 'Reservada' },
    in_progress: { label: 'En Atención' },
    attended: { label: 'Atendida' },
    cancelled: { label: 'Cancelada' },
    no_show: { label: 'No asistió' },
  };


  const getInitials = (firstName: string, lastName: string) => {
    return `${firstName.charAt(0)}${lastName.charAt(0)}`.toUpperCase();
  };

  const activeFiltersCount = [statusFilter, dateFrom, dateTo].filter(Boolean).length;

  return (
    <div className="appointments-page">
      {/* Header Moderno */}
      <div className="appointments-header">
        <div className="header-content">
          <div className="header-left">
            <div className="icon-wrapper">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none">
                <rect x="3" y="4" width="18" height="18" rx="2" stroke="currentColor" strokeWidth="2"/>
                <line x1="16" y1="2" x2="16" y2="6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                <line x1="8" y1="2" x2="8" y2="6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                <line x1="3" y1="10" x2="21" y2="10" stroke="currentColor" strokeWidth="2"/>
              </svg>
            </div>
            <div>
              <h1>Gestión de Citas</h1>
              <p className="subtitle">Administra todas las citas de tus pacientes</p>
            </div>
          </div>
          <Button variant="primary" onClick={handleCreateAppointment} className="btn-create">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
            Nueva Cita
          </Button>
        </div>

        {/* View Toggle Moderno */}
        <div className="view-toggle-modern">
          <button
            className={`view-btn ${viewMode === 'calendar' ? 'active' : ''}`}
            onClick={() => setViewMode('calendar')}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <rect x="2" y="3" width="16" height="16" rx="2" stroke="currentColor" strokeWidth="2"/>
              <line x1="2" y1="8" x2="18" y2="8" stroke="currentColor" strokeWidth="2"/>
              <line x1="6" y1="1" x2="6" y2="5" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              <line x1="14" y1="1" x2="14" y2="5" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
            Calendario
          </button>
          <button
            className={`view-btn ${viewMode === 'list' ? 'active' : ''}`}
            onClick={() => setViewMode('list')}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <rect x="3" y="3" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="2"/>
              <rect x="3" y="11" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="2"/>
              <line x1="11" y1="5" x2="17" y2="5" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              <line x1="11" y1="7" x2="15" y2="7" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              <line x1="11" y1="13" x2="17" y2="13" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              <line x1="11" y1="15" x2="15" y2="15" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
            Lista
          </button>
          <button
            className={`view-btn ${viewMode === 'kanban' ? 'active' : ''}`}
            onClick={() => setViewMode('kanban')}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <rect x="2" y="3" width="4" height="14" rx="1" stroke="currentColor" strokeWidth="2"/>
              <rect x="8" y="3" width="4" height="10" rx="1" stroke="currentColor" strokeWidth="2"/>
              <rect x="14" y="3" width="4" height="7" rx="1" stroke="currentColor" strokeWidth="2"/>
            </svg>
            Tablero
          </button>
        </div>
      </div>

      {/* Barra de filtros de Lista y Tablero (la agenda trae los suyos, a la vista) */}
      {viewMode !== 'calendar' && (
      <div className="appt-toolbar">
        <div className="appt-toolbar__field">
          <span className="appt-toolbar__label">Desde</span>
          <DatePicker value={dateFrom} onChange={setDateFrom} />
        </div>
        <div className="appt-toolbar__field">
          <span className="appt-toolbar__label">Hasta</span>
          <DatePicker
            value={dateTo}
            onChange={setDateTo}
            minDate={dateFrom ? new Date(dateFrom + 'T12:00:00') : undefined}
          />
        </div>

        {viewMode === 'list' && (
          <div className="appt-toolbar__field appt-toolbar__field--status">
            <span className="appt-toolbar__label">Estado</span>
            <Select
              aria-label="Filtrar por estado"
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value as AppointmentStatus | ''); setCurrentPage(1); }}
              options={[
                { value: '', label: 'Todos los estados' },
                { value: 'reserved', label: 'Reservada' },
                { value: 'in_progress', label: 'En atención' },
                { value: 'attended', label: 'Atendida' },
                { value: 'cancelled', label: 'Cancelada' },
                { value: 'no_show', label: 'No asistió' },
              ]}
            />
          </div>
        )}

        <label className="appt-switch">
          <input
            type="checkbox"
            role="switch"
            checked={showCancelled}
            onChange={(e) => setShowCancelled(e.target.checked)}
          />
          <span className="appt-switch__track" aria-hidden="true"><span className="appt-switch__thumb" /></span>
          <span className="appt-switch__label">
            {viewMode === 'kanban' ? 'Mostrar canceladas y no asistidas' : 'Mostrar canceladas'}
          </span>
        </label>

        {viewMode === 'list' && activeFiltersCount > 0 && (
          <button type="button" className="appt-toolbar__clear" onClick={handleClearFilters}>
            Limpiar filtros ({activeFiltersCount})
          </button>
        )}
      </div>
      )}

      {(viewMode === 'calendar' ? calendar.error : error) && (
        <div className="error-alert">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="2"/>
            <line x1="10" y1="6" x2="10" y2="10" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            <circle cx="10" cy="13" r="0.5" fill="currentColor"/>
          </svg>
          {viewMode === 'calendar' ? calendar.error : error}
          {viewMode === 'calendar' && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => reloadCalendar()}>
              Reintentar
            </button>
          )}
        </div>
      )}

      {viewMode === 'list' && (
        <>
          <div className="results-info-modern">
            <div className="results-count">
              <span className="count-number">{total}</span>
              <span className="count-label">citas encontradas</span>
            </div>
          </div>

          {isLoading && appointments.length === 0 ? (
            <TableSkeleton rows={6} columns={4} />
          ) : (
            <>
              <div className="appointments-grid">
                {appointments.map((appointment) => {
                  const config = statusConfig[appointment.status];
                  const scheduledDate = new Date(appointment.scheduledDate);
                  const patient = appointment.patient;
                  const services = appointment.appointmentServices?.map(as => as.serviceInstance?.service?.name).filter(Boolean) || [];
                  const reservationPaid = appointment.reservationPayment?.amountPaid ? Number(appointment.reservationPayment.amountPaid) : 0;
                  const totalAmount = appointment.appointmentServices?.reduce((sum, svc) =>
                    sum + Number(svc.serviceInstance?.finalPrice || 0), 0) || 0;
                  const pendingAmount = totalAmount - reservationPaid;

                  return (
                    <div
                      key={appointment.id}
                      className="appointment-card"
                      onClick={() => handleCardClick(appointment)}
                    >
                      {/* Header del Card */}
                      <div className="card-header-row">
                        {patient && (
                          <div className="patient-avatar">
                            {patient.photoUrl
                              ? <img src={patient.photoUrl} alt={`${patient.firstName} ${patient.lastName}`} />
                              : getInitials(patient.firstName, patient.lastName)}
                          </div>
                        )}
                        <div className={`card-status-badge card-status-badge--${appointment.status}`}>
                          <span className="status-dot" />
                          <span className="status-text">{config.label}</span>
                        </div>
                      </div>

                      {/* Información Principal */}
                      <div className="card-main-info">
                        <h3 className="patient-name">
                          {patient ? `${patient.firstName} ${patient.lastName}` : 'Paciente no asignado'}
                        </h3>

                        <div className="card-meta">
                          <div className="meta-item">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                              <rect x="2" y="3" width="12" height="11" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                              <line x1="2" y1="6" x2="14" y2="6" stroke="currentColor" strokeWidth="1.5"/>
                            </svg>
                            <span>
                              {scheduledDate.toLocaleDateString('es-PE', {
                                weekday: 'short',
                                day: 'numeric',
                                month: 'short'
                              })}
                            </span>
                          </div>
                          <div className="meta-item">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5"/>
                              <path d="M8 4v4l2 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                            </svg>
                            <span>
                              {scheduledDate.toLocaleTimeString('es-PE', {
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </span>
                          </div>
                          <div className="meta-item">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                              <path d="M8 2v12M12 6v6M4 8v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                            </svg>
                            <span>{appointment.durationMinutes} min</span>
                          </div>
                        </div>
                      </div>

                      {/* Servicios */}
                      {services.length > 0 && (
                        <div className="card-services">
                          <div className="services-label">
                            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                              <rect x="1" y="3" width="12" height="9" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                              <path d="M4 6h6M4 9h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                            </svg>
                            Servicios:
                          </div>
                          <div className="services-tags">
                            {services.slice(0, 2).map((service, idx) => (
                              <span key={idx} className="service-tag">{service}</span>
                            ))}
                            {services.length > 2 && (
                              <span className="service-tag more">+{services.length - 2}</span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Footer con Pago y Creador */}
                      <div className="card-footer">
                        <div className="payment-status-mini">
                          {pendingAmount > 0 ? (
                            <div className="payment-pending-mini">
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.5"/>
                                <path d="M7 3v4l2 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                              </svg>
                              <span>Pendiente: S/. {pendingAmount.toFixed(2)}</span>
                            </div>
                          ) : totalAmount > 0 ? (
                            <div className="payment-complete-mini">
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <path d="M2 7l3 3 7-7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                              </svg>
                              <span>Pagado: S/. {reservationPaid.toFixed(2)}</span>
                            </div>
                          ) : (
                            <div className="payment-none-mini">
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2"/>
                              </svg>
                              <span>Sin reserva</span>
                            </div>
                          )}
                        </div>

                        {appointment.createdBy && (
                          <div className="created-by-mini">
                            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                              <circle cx="7" cy="4" r="2" stroke="currentColor" strokeWidth="1.5"/>
                              <path d="M2 12c0-2 2-3 5-3s5 1 5 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                            </svg>
                            <span>{appointment.createdBy.firstName} {appointment.createdBy.lastName}</span>
                          </div>
                        )}
                      </div>

                      {/* Indicador Visual de Hover */}
                      <div className="card-hover-indicator">
                        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                          <path d="M7 10l3 3 3-3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" transform="rotate(-90 10 10)"/>
                        </svg>
                      </div>
                    </div>
                  );
                })}
              </div>

              <Pagination
                currentPage={currentPage}
                totalPages={totalPages}
                onPageChange={setCurrentPage}
                totalItems={total}
                pageSize={limit}
                onPageSizeChange={(size) => { setLimit(size); setCurrentPage(1); }}
                itemLabel="citas"
              />
            </>
          )}
        </>
      )}

      {viewMode === 'calendar' && (
        <>
          {!calendar.loaded && !calendar.error ? (
            <SkeletonRegion label="Cargando la agenda…">
              <Skeleton height={44} radius={10} style={{ marginBottom: 12 }} />
              <Skeleton height={560} radius={14} />
            </SkeletonRegion>
          ) : (
            <Calendar
              appointments={calendar.appointments}
              date={calendarDate}
              view={calendarView}
              onDateChange={setCalendarDate}
              onViewChange={setCalendarView}
              filters={calendarFilters}
              onFiltersChange={setCalendarFilters}
              refreshing={calendar.loading}
              role={role}
              pendingChange={pendingChange}
              onOpen={handleAppointmentClick}
              onNew={handleCreateAppointment}
              onCreate={handleCreateAt}
              onChangeRequest={setPendingChange}
              onReschedule={openCalendarAction('reschedule')}
              onNoShow={openCalendarAction('no_show')}
              onRefresh={reloadCalendar}
              notice={
                <>
                  {calendar.truncated && (
                    <p className="cal-notice cal-notice--warning" role="status">
                      Hay más citas de las que la agenda puede mostrar en estas fechas. Usa la vista de semana o de día para verlas todas.
                    </p>
                  )}
                  {lastChange && (
                    <p className="cal-notice" role="status">
                      <span>
                        La cita de <strong>{lastChange.patientName}</strong> quedó para el{' '}
                        {shortDate(new Date(lastChange.newDate))} a las {clock(new Date(lastChange.newDate))}
                      </span>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={handleUndoChange} disabled={undoing}>
                        {undoing ? 'Deshaciendo…' : 'Deshacer'}
                      </button>
                    </p>
                  )}
                </>
              }
            />
          )}
        </>
      )}

      {viewMode === 'kanban' && (
        <KanbanBoard
          appointments={kanbanAppointments}
          onStatusChange={handleKanbanStatusChange}
          onAttended={handleKanbanAttended}
          showCancelled={showCancelled}
          isLoading={isLoading}
        />
      )}

      {pendingChange && (
        <CalendarMoveModal
          change={pendingChange}
          appointments={calendar.appointments}
          onClose={() => setPendingChange(null)}
          onSaved={handleChangeSaved}
          onStale={() => {
            setPendingChange(null);
            reloadCalendar();
          }}
        />
      )}

      {calendarAction?.kind === 'reschedule' && (
        <AppointmentRescheduleModal
          target={calendarAction.target}
          onClose={() => closeCalendarAction(false)}
          onRescheduled={(result) => {
            toast.success(
              result.created
                ? `Se creó una cita nueva para el ${shortDate(new Date(result.appointment.scheduledDate))}`
                : `La cita pasó al ${shortDate(new Date(result.appointment.scheduledDate))}, ${clock(new Date(result.appointment.scheduledDate))}`,
            );
            closeCalendarAction(true);
          }}
          onStale={() => closeCalendarAction(true)}
        />
      )}

      {calendarAction?.kind === 'no_show' && (
        <AppointmentNoShowModal
          target={calendarAction.target}
          onClose={() => closeCalendarAction(false)}
          onMarked={() => {
            toast.success(`Se registró que ${calendarAction.target.patientName} no asistió`);
            closeCalendarAction(true);
          }}
          onStale={() => closeCalendarAction(true)}
        />
      )}

      {leftWithoutAppointment && (
        <PackagesWithoutAppointmentPrompt
          packages={leftWithoutAppointment}
          onDone={(stopped) => {
            setLeftWithoutAppointment(null);
            if (stopped.length > 0) loadKanbanAppointments();
          }}
        />
      )}
    </div>
  );
};
