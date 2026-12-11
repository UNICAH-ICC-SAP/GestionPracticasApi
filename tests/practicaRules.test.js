'use strict';

const rules = require('../app/services/practicaRules');
const now = new Date('2099-12-10T06:00:00Z');
const practice = { fecha_inicio: '2099-12-01', fecha_final: '2099-12-24', estado: 'PENDIENTE_DE_INICIO' };
const supervised = { ...practice, supervisorDocenteId: 'D1', supervisadaEn: '2099-12-05T15:00:00Z' };

test('fechas futuras permiten creación pendiente, pero no inicio manual inconsistente', () => {
    expect(rules.validateDates({ fecha_inicio: '2100-01-01', fecha_final: '2100-03-31', iniciada: false }, now).iniciada).toBe(false);
    expect(() => rules.validateDates({ fecha_inicio: '2100-01-01', fecha_final: '2100-03-31', iniciada: true }, now)).toThrow('futura');
    expect(() => rules.validateDates({ ...practice, fecha_final: '2099-11-30', iniciada: false }, now)).toThrow('finalización');
    expect(() => rules.validateDates({ ...practice, fecha_inicio: '2099-02-30', iniciada: false }, now)).toThrow();
});

test('inicio y finalización usan día civil de Tegucigalpa, sin inferir supervisión', () => {
    expect(rules.practiceState(practice, new Date('2099-12-01T05:59:59Z'))).toBe('PENDIENTE_DE_INICIO');
    expect(rules.practiceState(practice, new Date('2099-12-01T06:00:00Z'))).toBe('INICIADA');
    expect(rules.practiceState(practice, new Date('2100-01-01T06:00:00Z'))).toBe('INICIADA');
    expect(rules.practiceState(supervised, now)).toBe('SUPERVISADA');
    expect(rules.practiceState(supervised, new Date('2099-12-24T06:00:00Z'))).toBe('FINALIZADA');
    expect(rules.practiceState(null, now)).toBeNull();
});

test('habilitación exacta catorce días naturales antes, tardía y posterior a fin siguen habilitadas', () => {
    expect(rules.practiceIndicators(practice, new Date('2099-12-10T05:59:59Z'))).toMatchObject({ puedeEntregarMonografia: false, supervisionPendiente: false });
    expect(rules.practiceIndicators(practice, now)).toMatchObject({ puedeEntregarMonografia: true, supervisionPendiente: true });
    expect(rules.practiceIndicators(practice, new Date('2100-01-01T06:00:00Z'))).toMatchObject({ estado: 'INICIADA', vencidaSinSupervision: true, puedeEntregarMonografia: true });
    expect(rules.daysBefore('2100-01-10', 14)).toBe('2099-12-27');
});

test.each(['tecnico', 'estilo', 'coordina'])('monografía refleja revisión/corrección de la misma etapa %s', etapa => {
    const file = { status: 'UPLOADED', fileStatus: 'PENDING', revision: { etapa } };
    expect(rules.monographState(file)).toMatch(/^REVISION_/);
    expect(rules.monographState({ ...file, fileStatus: 'CHANGE_REQUESTED' })).toMatch(/^CORRECCION_/);
    expect(rules.monographState({ ...file, fileStatus: 'DELIVERED', revision: { etapa: 'defensa' } })).toBe('APROBADA');
});

test('solicitud requiere práctica, siete aprobaciones y monografía; respeta última versión', () => {
    const done = { ...supervised, fecha_final: '2099-12-09' };
    const files = Array.from({ length: 8 }, (_, index) => ({ archivoId: index + 1, fileTypeId: index + 1, status: 'UPLOADED', fileStatus: 'DELIVERED', revision: { etapa: 'defensa' } }));
    expect(rules.defenseRequirements(done, files, now)).toEqual({ habilitada: true, pendientes: [] });
    expect(rules.defenseRequirements(practice, files, now).habilitada).toBe(false);
    expect(rules.defenseRequirements(done, [...files, { archivoId: 100, fileTypeId: 7, status: 'UPLOADED', fileStatus: 'CHANGE_REQUESTED' }], now).pendientes).toEqual(['Documento administrativo 7 pendiente de aprobación.']);
    expect(rules.administrativeStatus({ status: 'PENDING', fileStatus: 'DELIVERED' })).toBe('PENDIENTE_DE_ENTREGA');
});

test.each([
    [[true, true, true], [true, true, true], 'DISTINCION'],
    [[true, true, true], [true, true, false], 'UNANIMIDAD'],
    [[true, true, false], [false, false, false], 'APROBADO'],
    [[true, false, false], [false, false, false], 'REPROBADO'],
    [[false, false, false], [false, false, false], 'REPROBADO']
])('clasifica exactamente las tres evaluaciones %j', (approved, honors, result) => {
    const evaluations = approved.map((aprobado, index) => ({ docenteId: `D${index + 1}`, aprobado, distincion: honors[index] }));
    expect(rules.academicResult(evaluations, ['D1', 'D2', 'D3'])).toBe(result);
});

test('incompletas no cierran; identidades duplicadas, ajenas y distinción inválida se rechazan', () => {
    expect(rules.academicResult([], ['D1', 'D2', 'D3'])).toBeNull();
    const vote = { docenteId: 'D1', aprobado: true, distincion: false };
    expect(() => rules.academicResult([vote, vote], ['D1', 'D2', 'D3'])).toThrow();
    expect(() => rules.academicResult([{ ...vote, docenteId: 'D4' }], ['D1', 'D2', 'D3'])).toThrow();
    expect(() => rules.academicResult([{ ...vote, aprobado: false, distincion: true }], ['D1', 'D2', 'D3'])).toThrow();
    expect(() => rules.academicResult([], ['D1', 'D1', 'D3'])).toThrow();
});

test('reserva vence a las 48 horas o al iniciar la defensa, lo que ocurra antes', () => {
    expect(rules.proposalTimes({ fecha: '2100-01-01', inicio: '10:00', fin: '10:50' }, now).venceEn.toISOString()).toBe('2099-12-12T06:00:00.000Z');
    expect(rules.proposalTimes({ fecha: '2099-12-10', inicio: '10:00', fin: '10:50' }, now).venceEn.toISOString()).toBe('2099-12-10T16:00:00.000Z');
    expect(() => rules.proposalTimes({ fecha: '2099-12-09', inicio: '10:00', fin: '10:50' }, now)).toThrow('futuras');
    expect(() => rules.proposalTimes({ fecha: '2100-01-01', inicio: '10:00', fin: '10:10' }, now)).toThrow();
});
