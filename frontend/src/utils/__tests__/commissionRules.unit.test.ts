import {
  approveBlockedReason,
  canSelect,
  commissionKind,
  commissionStatusLabel,
  defaultTreatmentId,
  liveManualByTreatment,
  MANUAL_NOTE_MAX,
  noteError,
  parseCommissionAmount,
  takenStatusByTreatment,
  waitingFor,
  waitingLabel,
} from '../commissionRules';

/**
 * Cómo se muestra una comisión. Si ya se libera lo dice el servidor
 * (`release`); aquí se comprueba el texto y la validación del formulario.
 */

const release = (waiting: 'attendance' | 'payment' | null) => ({
  releasable: waiting === null,
  waitingFor: waiting,
  paid: waiting === null ? 100 : 0,
});

describe('commissionKind', () => {
  it('distingue automática, de cabina y de servicio de interés', () => {
    expect(commissionKind({ origin: 'automatic', appointmentInterestId: null })).toBe('automatic');
    expect(commissionKind({ origin: 'manual', appointmentInterestId: null })).toBe('manual');
    expect(commissionKind({ origin: 'automatic', appointmentInterestId: 'int-1' })).toBe('interest');
    // Respuesta antigua, sin `origin`: automática.
    expect(commissionKind({})).toBe('automatic');
  });

  it('las del personal de cabina se distinguen por el cuadro con que se calcularon', () => {
    expect(commissionKind({ origin: 'automatic', scheme: 'cabin_change' })).toBe('cabin_change');
    expect(commissionKind({ origin: 'automatic', scheme: 'cabin_sale' })).toBe('cabin_sale');
    expect(commissionKind({ origin: 'automatic', scheme: 'sales' })).toBe('automatic');
    // La del servicio de interés sigue siéndolo aunque quien separó sea de cabina.
    expect(commissionKind({ origin: 'automatic', scheme: 'cabin_sale', appointmentInterestId: 'int-1' })).toBe('interest');
  });
});

describe('liberación', () => {
  it('una pendiente que espera pago no se puede aprobar ni marcar', () => {
    const commission = { status: 'pending' as const, release: release('payment'), appointment: { status: 'attended' } };
    expect(waitingLabel(commission)).toBe('Esperando pago');
    expect(approveBlockedReason(commission)).toMatch(/pagado al menos una parte/);
    expect(canSelect(commission)).toBe(false);
  });

  it('una pendiente que espera asistencia tampoco', () => {
    const commission = { status: 'pending' as const, release: release('attendance'), appointment: { status: 'reserved' } };
    expect(waitingLabel(commission)).toBe('Esperando asistencia');
    expect(approveBlockedReason(commission)).toMatch(/cita esté atendida/);
    expect(canSelect(commission)).toBe(false);
  });

  it('una pendiente ya liberada se puede aprobar y marcar', () => {
    const commission = { status: 'pending' as const, release: release(null), appointment: { status: 'attended' } };
    expect(waitingLabel(commission)).toBeNull();
    expect(approveBlockedReason(commission)).toBeNull();
    expect(canSelect(commission)).toBe(true);
  });

  it('sin el dato del servidor sólo mira si la cita está atendida', () => {
    expect(waitingFor({ status: 'pending', release: null, appointment: { status: 'reserved' } })).toBe('attendance');
    expect(waitingFor({ status: 'pending', appointment: { status: 'attended' } })).toBeNull();
  });

  it('lo que ya no está pendiente no espera nada; sólo la aprobada se marca (para pagar)', () => {
    const approved = { status: 'approved' as const, release: release('payment') };
    expect(waitingLabel(approved)).toBeNull();
    expect(canSelect(approved)).toBe(true);
    expect(canSelect({ status: 'paid' as const, release: release(null) })).toBe(false);
    expect(canSelect({ status: 'rejected' as const, release: release(null) })).toBe(false);
  });

  it('traduce los estados', () => {
    expect(commissionStatusLabel('pending')).toBe('Pendiente');
    expect(commissionStatusLabel('otro')).toBe('otro');
  });
});

describe('comisión de cabina por tratamiento', () => {
  const commissions = [
    { origin: 'automatic' as const, status: 'pending' as const, serviceInstanceId: 'si-1' },
    { origin: 'manual' as const, status: 'rejected' as const, serviceInstanceId: 'si-1' },
    { origin: 'manual' as const, status: 'approved' as const, serviceInstanceId: 'si-2' },
    { origin: 'manual' as const, status: 'pending' as const, serviceInstanceId: null },
  ];

  it('sólo cuenta las manuales vivas con tratamiento', () => {
    const live = liveManualByTreatment(commissions);
    expect([...live.keys()]).toEqual(['si-2']);
  });

  it('da el estado en palabras para el formulario', () => {
    expect(takenStatusByTreatment(commissions)).toEqual(new Map([['si-2', 'aprobada']]));
  });
});

describe('parseCommissionAmount', () => {
  it('acepta soles con punto o coma y redondea al céntimo', () => {
    expect(parseCommissionAmount('50', 800)).toEqual({ ok: true, value: 50 });
    expect(parseCommissionAmount(' 50,5 ', 800)).toEqual({ ok: true, value: 50.5 });
    expect(parseCommissionAmount('10.129', 800)).toEqual({ ok: true, value: 10.13 });
    expect(parseCommissionAmount('800', 800)).toEqual({ ok: true, value: 800 });
  });

  it('rechaza vacío, texto, cero y negativos', () => {
    expect(parseCommissionAmount('', 800)).toEqual({ ok: false, error: 'Indique el monto de la comisión' });
    expect(parseCommissionAmount('abc', 800).ok).toBe(false);
    expect(parseCommissionAmount('-5', 800).ok).toBe(false);
    expect(parseCommissionAmount('0', 800)).toEqual({ ok: false, error: 'El monto debe ser mayor que 0' });
  });

  it('no deja pasar del precio del tratamiento, salvo que no se conozca', () => {
    const result = parseCommissionAmount('800.01', 800);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/No puede ser mayor que el precio del tratamiento/);
    expect(parseCommissionAmount('800.01', null)).toEqual({ ok: true, value: 800.01 });
  });
});

describe('noteError', () => {
  it('pide la explicación y limita su largo', () => {
    expect(noteError('   ')).toMatch(/Explique/);
    expect(noteError('Se cambió HIFU por bioestimulador')).toBeNull();
    expect(noteError('a'.repeat(MANUAL_NOTE_MAX))).toBeNull();
    expect(noteError('a'.repeat(MANUAL_NOTE_MAX + 1))).toMatch(/500 caracteres/);
  });
});

describe('defaultTreatmentId', () => {
  const none = new Set<string>();

  it('elige el único tratamiento de la cita, si no tiene ya comisión', () => {
    const only = [{ serviceInstanceId: 'si-1', saleOrigin: 'booking' }];
    expect(defaultTreatmentId(only, none)).toBe('si-1');
    expect(defaultTreatmentId(only, new Set(['si-1']))).toBeNull();
  });

  it('con varios, elige la única venta en cabina libre', () => {
    const many = [
      { serviceInstanceId: 'si-1', saleOrigin: 'booking' },
      { serviceInstanceId: 'si-2', saleOrigin: 'upsell' },
    ];
    expect(defaultTreatmentId(many, none)).toBe('si-2');
    expect(defaultTreatmentId(many, new Set(['si-2']))).toBeNull();
  });

  it('con varias ventas en cabina o ninguna, no elige por la persona', () => {
    expect(defaultTreatmentId([
      { serviceInstanceId: 'si-1', saleOrigin: 'upsell' },
      { serviceInstanceId: 'si-2', saleOrigin: 'upsell' },
    ], none)).toBeNull();
    expect(defaultTreatmentId([
      { serviceInstanceId: 'si-1', saleOrigin: 'booking' },
      { serviceInstanceId: 'si-2', saleOrigin: null },
    ], none)).toBeNull();
    expect(defaultTreatmentId([], none)).toBeNull();
  });
});
