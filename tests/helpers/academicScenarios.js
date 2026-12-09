'use strict';

// Every entry starts from its own fixture; no scenario inherits previous writes.
const base = { id_clase: 'ES101', docenteId: 'A', facultadId: 'COMP', id_bloque: 1, seccion: '0801A',
    dia_inicio: 1, dia_final: 4, hora_inicio: '08:00', hora_final: '08:50',
    fecha_inicio: '2026-09-07', fecha_final: '2026-12-31', campus: 'CENTRAL',
    creditos: 3, horario_especial: false, tipo_asignacion: 'ASIGNADO' };
const candidate = changes => ({ ...base, ...changes });
const special = { horario_especial: true, creditos: 0, tipo_asignacion: 'NO APLICA' };
const cases = [];
function add(id, changes, kind = null, existing = [base]) {
    cases.push({ id, candidate: candidate(changes), existing: existing.map(row => ({ ...row })), kind });
}
add('M01', {}, 'DUPLICIDAD');
add('M02', { facultadId: 'IND' });
add('M03', { facultadId: 'LAW', id_bloque: 3 });
add('M04', { docenteId: 'B' });
add('M05', { hora_inicio: '09:00', hora_final: '09:50' });
add('M06', { id_clase: 'MT101', facultadId: 'IND' }, 'CONFLICTO_DOCENTE');
add('M07', { id_clase: 'MT101', docenteId: 'B' });
add('M08', { id_clase: 'MT101', docenteId: 'B', hora_inicio: '09:00', hora_final: '09:50' });
add('M09', { id_clase: 'MT101', docenteId: 'B', facultadId: 'IND' });
add('M10', { id_clase: 'MT101', hora_inicio: '09:00', hora_final: '09:50' });
add('M11', { id_clase: 'MT101', id_bloque: 2 }, 'CONFLICTO_DOCENTE');
add('M12', { id_clase: 'MT101', docenteId: 'B', id_bloque: 2 });
add('M13', { docenteId: 'B', hora_inicio: '09:00', hora_final: '09:50' });
add('G01', { facultadId: 'IND', id_bloque: 2 });
add('G02', { facultadId: 'IND', seccion: '0802A' }, 'CONFLICTO_DOCENTE');
add('G03', { facultadId: 'IND', hora_inicio: '09:00', hora_final: '09:50' });
add('G04', { id_clase: 'ES102', facultadId: 'IND', nombre_clase: 'Nombre idéntico' }, 'CONFLICTO_DOCENTE',
    [{ ...base, nombre_clase: 'Nombre idéntico' }]);
add('G05', { facultadId: 'IND', nombre_clase: 'Nombre alternativo' });
add('G06', { facultadId: 'LAW', id_bloque: 3 }, null, [base, { ...base, facultadId: 'IND', id_bloque: 2 }]);
add('G07', { facultadId: 'IND' }, 'CONFLICTO_DOCENTE', [base, { ...base, id_clase: 'MT101', facultadId: 'LAW', seccion: '0802A' }]);
add('G08', { facultadId: 'IND' }, null, [base, { ...base, id_clase: 'MT101', facultadId: 'IND', docenteId: 'B' }]);
add('G09', { facultadId: 'IND', horario_especial: true, hora_inicio: '08:30', hora_final: '09:00' }, 'CONFLICTO_DOCENTE');
add('G10', {}, 'DUPLICIDAD');
add('T01', { dia_inicio: 5, dia_final: 5 });
add('T02', { horario_especial: true, fecha_inicio: '2027-01-01', fecha_final: '2027-01-31' });
add('T03', { facultadId: 'IND', horario_especial: true, hora_inicio: '08:30', hora_final: '09:20' }, 'CONFLICTO_DOCENTE');
add('T04', { facultadId: 'IND', horario_especial: true, hora_inicio: '08:40', hora_final: '08:45' }, 'CONFLICTO_DOCENTE');
add('T05', { hora_inicio: '08:50', hora_final: '09:40' });
add('T06', { horario_especial: true, dia_inicio: 5, dia_final: 5 });
add('T07', { id_clase: 'MT101', horario_especial: true, dia_inicio: 5, dia_final: 5 });
add('T08', { id_clase: 'MT101', facultadId: 'IND', horario_especial: true, dia_inicio: 6, dia_final: 6 },
    'CONFLICTO_DOCENTE', [{ ...base, dia_inicio: 6, dia_final: 6 }]);
add('T09', { horario_especial: true, fecha_inicio: '2026-12-30', fecha_final: '2027-01-31' }, null, []);
add('T10', { horario_especial: true, fecha_inicio: '2026-09-12', fecha_final: '2026-09-13' }, null,
    [{ ...base, fecha_inicio: '2026-09-11', fecha_final: '2026-09-13' }]);
add('T11', { horario_especial: true, fecha_inicio: '2026-12-31', fecha_final: '2026-01-01' }, 'DATOS_INVALIDOS');
add('T12', { horario_especial: true, hora_final: '08:00' }, 'DATOS_INVALIDOS');
add('T13', { id_clase: 'MT101', docenteId: 'B', horario_especial: true });
add('C01', {}, null, []);
add('C02', { creditos: 4, dia_final: 5 }, null, []);
add('C03', { creditos: 4 }, null, []);
add('C04', { horario_especial: true, dia_inicio: 6, dia_final: 6, hora_final: '16:20' }, null, []);
add('C05', { creditos: 0 }, null, []);
add('C06', { creditos: 7 }, null, []);
add('C07', { horario_especial: true, dia_inicio: 5, dia_final: 5, hora_final: '10:00' }, null, []);
add('C08', { horario_especial: true, hora_final: '12:00', dia_final: 1 }, null, []);
const exempt = { ...base, ...special };
const other = { id_clase: 'MT101', facultadId: 'IND', ...special };
add('E01', other, null, [exempt]);
add('E02', { ...other, creditos: 1 }, 'CONFLICTO_DOCENTE', [exempt]);
add('E03', { ...other, tipo_asignacion: 'ASIGNADO' }, 'CONFLICTO_DOCENTE', [exempt]);
add('E04', { ...other, horario_especial: false }, 'CONFLICTO_DOCENTE', [exempt]);
add('E05', { ...other, horario_especial: false }, 'CONFLICTO_DOCENTE', [{ ...exempt, horario_especial: false }]);
add('E06', { ...other, facultadId: 'COMP' }, null, [exempt]);
add('E07', special, 'DUPLICIDAD', [exempt]);
add('E08', other, 'CONFLICTO_DOCENTE', [exempt, { ...exempt, id_clase: 'ES102', facultadId: 'LAW' },
    { ...base, id_clase: 'ES103', facultadId: 'FOURTH' }]);
add('E09', { ...other, tipo_asignacion: '' }, 'CONFLICTO_DOCENTE', [exempt]);
add('E10', other, null, [exempt, { ...exempt, id_clase: 'ES102', facultadId: 'LAW' }]);

// CF associations are synthetic fixtures for the institutional examples. They
// do not assert that these CCB identities exist in the deployed database.
[
    ['CR201', '1801AB', 'ES201', '1801A', 2, '18:00'],
    ['MT303', '1101', 'MT202', '1104', 3, '11:00'],
    ['HS101', '1801BA', 'ES201', '1801A', 2, '18:00'],
    ['HS101', '2001AAC', 'ES201', '2001C', 2, '20:00'],
    ['IF214', '1101', 'MT202', '1104', 3, '11:00'],
    ['IF329', '1701', 'IF328', '1701', 7, '17:00'],
    ['IF214', '1102', 'MT202', '1104', 3, '11:00']
].forEach(([id_clase, seccion, coincidentClass, coincidentSection, id_bloque, hora_inicio], index) => {
    const schedule = { ...base, facultadId: 'IF01002', id_bloque, hora_inicio, hora_final: `${hora_inicio.slice(0, 2)}:50` };
    add(`CF-0${index + 1}`, { ...schedule, id_clase, seccion }, null,
        [{ ...schedule, id_clase: coincidentClass, seccion: coincidentSection, docenteId: 'B' }]);
});

module.exports = { base, cases };
