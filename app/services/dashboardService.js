'use strict';

const db = require('../config/db');
const { isAdmin } = require('./accessService');
const { revisionOf, reviewStatus } = require('./documentWorkflowService');
const { ADMIN_DOCUMENTS, administrativeStatus, monographState, practiceIndicators, defenseRequirements } = require('./practicaRules');
const ROLES = ['coordina', 'estilo', 'tecnico'];

function dateOnly(value) {
    if (!value) return '';
    const date = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
}

function currentDate(now) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Tegucigalpa', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now);
    return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

function selectPeriod(rows, today) {
    const periods = rows.map(row => ({
        id_periodo: row.id_periodo,
        fecha_inicio: dateOnly(row.fecha_inicio),
        fecha_final: dateOnly(row.fecha_final)
    })).filter(row => row.fecha_inicio && row.fecha_final && row.fecha_inicio <= row.fecha_final)
        .sort((a, b) => b.fecha_inicio.localeCompare(a.fecha_inicio) || a.id_periodo.localeCompare(b.id_periodo));
    const current = periods.find(row => row.fecha_inicio <= today && row.fecha_final >= today);
    if (current) return { ...current, estado: 'VIGENTE' };
    const upcoming = periods.filter(row => row.fecha_inicio > today).sort((a, b) => a.fecha_inicio.localeCompare(b.fecha_inicio))[0];
    if (upcoming) return { ...upcoming, estado: 'PROXIMO' };
    const latest = periods.sort((a, b) => b.fecha_final.localeCompare(a.fecha_final))[0];
    return latest ? { ...latest, estado: 'FINALIZADO' } : null;
}

function readyForDefense(terna, file) {
    return file?.status === 'UPLOADED' && file.fileStatus === 'DELIVERED' && file.revision?.etapa === 'defensa' && !terna.defensa;
}

async function buildResumen(where, now) {
    const [periods, ternas] = await Promise.all([
        db.periodos.findAll({ attributes: ['id_periodo', 'fecha_inicio', 'fecha_final'], raw: true }),
        db.terna.findAll({ where, attributes: ['ternaId', 'alumnoId', 'idEstadoTerna', 'defensa'], raw: true })
    ]);
    const students = [...new Set(ternas.filter(row => Number(row.idEstadoTerna) === 3).map(row => row.alumnoId))];
    const files = students.length ? await db.file.findAll({
        where: { userId: { [db.Sequelize.Op.in]: students }, fileTypeId: 6 },
        attributes: ['archivoId', 'userId', 'fileTypeId', 'status', 'fileStatus', 'revision'],
        order: [['archivoId', 'DESC']], raw: true
    }) : [];
    const monographs = new Map();
    files.forEach(file => {
        if (!monographs.has(String(file.userId))) monographs.set(String(file.userId), file);
    });
    const indicadores = {
        total: ternas.length, activas: 0, enCurso: 0, disponiblesDefensa: 0,
        enRevisionMonografia: 0, defensasAgendadas: 0, finalizadas: 0, inactivas: 0
    };
    const revision = { tecnico: 0, estilo: 0, coordina: 0, cambiosSolicitados: 0, sinEntrega: 0, porValidar: 0 };
    for (const terna of ternas) {
        const state = Number(terna.idEstadoTerna);
        if ([2, 3, 4].includes(state)) indicadores.activas++;
        if (state === 1) indicadores.inactivas++;
        if (state === 2) indicadores.enCurso++;
        if (state === 4) indicadores.defensasAgendadas++;
        if (state === 5) indicadores.finalizadas++;
        if (state !== 3) continue;
        const file = monographs.get(String(terna.alumnoId));
        if (readyForDefense(terna, file)) {
            indicadores.disponiblesDefensa++;
            continue;
        }
        indicadores.enRevisionMonografia++;
        if (!file || file.status !== 'UPLOADED') revision.sinEntrega++;
        else if (reviewStatus(file) === 'CHANGE_REQUESTED' || file.revision?.esperandoCambios) revision.cambiosSolicitados++;
        else {
            const stage = revisionOf(file).etapa;
            if (['tecnico', 'estilo', 'coordina'].includes(stage)) revision[stage]++;
            else revision.porValidar++;
        }
    }
    return {
        ternas, monographs,
        resumen: {
            periodo: selectPeriod(periods, currentDate(now)), indicadores, revision,
            actualizadoEn: now.toISOString()
        }
    };
}

async function getResumen(user, now = new Date()) {
    if (!isAdmin(user)) throw { status: 403, message: 'Solo el administrador puede consultar el informe estadístico.' };
    const { resumen, ternas } = await buildResumen({}, now);
    const files = ternas.length ? await db.file.findAll({
        where: { userId: { [db.Sequelize.Op.in]: [...new Set(ternas.map(terna => terna.alumnoId))] },
            fileTypeId: { [db.Sequelize.Op.in]: [1, 2, 3, 4, 5, 6, 7, 8] } },
        attributes: ['archivoId', 'userId', 'fileTypeId', 'status', 'fileStatus', 'revision'],
        order: [['archivoId', 'DESC']], raw: true
    }) : [];
    return { ...resumen, alcance: 'general', documentacion: administrativeOverview(ternas, files),
        ciclos: await lifecycleOverview(ternas, user, now, files) };
}

function administrativeOverview(ternas, files) {
    const latest = new Map();
    [...files].sort((a, b) => b.archivoId - a.archivoId).forEach(file => {
        const key = `${file.userId}:${file.fileTypeId}`;
        if (!latest.has(key)) latest.set(key, file);
    });
    const result = { inicialesPendientes: 0, enRevision: 0, cambiosSolicitados: 0,
        monografiasAprobadas: 0, asociacionesAmbiguas: 0, recordatorios: [] };
    for (const terna of ternas) {
        if (ternas.filter(row => String(row.alumnoId) === String(terna.alumnoId)).length !== 1) {
            result.asociacionesAmbiguas++;
            continue;
        }
        const recordatorio = { ternaId: terna.ternaId, pendientes: [], enRevision: [], cambios: [] };
        for (const type of ADMIN_DOCUMENTS) {
            const status = administrativeStatus(latest.get(`${terna.alumnoId}:${type}`));
            if (type <= 5 && status !== 'APROBADO') result.inicialesPendientes++;
            if (status === 'PENDIENTE_DE_ENTREGA') recordatorio.pendientes.push(type);
            if (status === 'EN_REVISION') { result.enRevision++; recordatorio.enRevision.push(type); }
            if (status === 'CAMBIOS_SOLICITADOS') { result.cambiosSolicitados++; recordatorio.cambios.push(type); }
        }
        if (!terna.defensa && monographState(latest.get(`${terna.alumnoId}:6`)) === 'APROBADA') result.monografiasAprobadas++;
        if (recordatorio.pendientes.length || recordatorio.enRevision.length || recordatorio.cambios.length) result.recordatorios.push(recordatorio);
    }
    return result;
}

async function getResumenDocente(user, now = new Date()) {
    if (Number(user.roleId) !== 2) throw { status: 403, message: 'Este informe solo está disponible para docentes.' };
    const details = await db.detalleTerna.findAll({
        where: { docenteId: user.userId }, attributes: ['ternaId', 'rol'], raw: true
    });
    const assignments = new Map();
    for (const detail of details) {
        if (!ROLES.includes(detail.rol)) continue;
        const id = String(detail.ternaId);
        if (!assignments.has(id)) assignments.set(id, new Set());
        assignments.get(id).add(detail.rol);
    }
    const { resumen, ternas, monographs } = await buildResumen({
        ternaId: { [db.Sequelize.Op.in]: [...assignments.keys()] }
    }, now);
    const roles = ROLES.map(rol => ({ rol, total: 0, enCurso: 0, enRevisionMonografia: 0, disponiblesDefensa: 0, monografiasPendientes: 0 }));
    const pending = new Map(ROLES.map(rol => [rol, new Set()]));
    for (const terna of ternas) {
        const state = Number(terna.idEstadoTerna);
        const file = monographs.get(String(terna.alumnoId));
        const ready = state === 3 && readyForDefense(terna, file);
        for (const rol of assignments.get(String(terna.ternaId)) || []) {
            const group = roles.find(row => row.rol === rol);
            group.total++;
            if (state === 2) group.enCurso++;
            if (state === 3 && !ready) group.enRevisionMonografia++;
            if (ready) group.disponiblesDefensa++;
            if (state === 3 && !terna.defensa && file?.status === 'UPLOADED' && reviewStatus(file) === 'PENDING' &&
                !file.revision?.esperandoCambios && revisionOf(file).etapa === rol) {
                pending.get(rol).add(file.archivoId);
            }
        }
    }
    roles.forEach(group => { group.monografiasPendientes = pending.get(group.rol).size; });
    return { ...resumen, alcance: 'docente', ciclos: await lifecycleOverview(ternas, user, now), docente: {
        roles, monografiasPendientes: new Set([...pending.values()].flatMap(ids => [...ids])).size
    } };
}

function studentDocuments(files) {
    const latest = new Map();
    files.forEach(file => {
        const type = Number(file.fileTypeId);
        if (!latest.has(type)) latest.set(type, file);
    });
    const documentos = { total: 8, pendientes: 0, enviados: 0, aprobados: 0, enRevision: 0,
        cambiosSolicitados: 0, pendientesAlumno: 0, pendientesDocente: 0, detalle: [] };
    for (let type = 1; type <= 8; type++) {
        const file = latest.get(type);
        const responsable = 'alumno';
        let estado = 'PENDIENTE';
        if (file?.status === 'UPLOADED') {
            const status = reviewStatus(file);
            estado = status === 'DELIVERED' ? 'APROBADO' : status === 'CHANGE_REQUESTED' ? 'CAMBIOS_SOLICITADOS' : 'EN_REVISION';
        }
        if (estado === 'PENDIENTE' || estado === 'CAMBIOS_SOLICITADOS') {
            documentos.pendientes++;
            documentos.pendientesAlumno++;
            if ([7, 8].includes(type)) documentos.pendientesDocente++;
            if (estado === 'CAMBIOS_SOLICITADOS') documentos.cambiosSolicitados++;
        } else {
            documentos.enviados++;
            if (estado === 'APROBADO') documentos.aprobados++;
            else documentos.enRevision++;
        }
        documentos.detalle.push({ fileTypeId: type, responsable, estado,
            ...([7, 8].includes(type) ? { responsableAlternativo: 'coordinador' } : {}) });
    }
    return { documentos, monograph: latest.get(6) };
}

async function studentMonograph(ternas, file) {
    const active = ternas.filter(row => [2, 3, 4].includes(Number(row.idEstadoTerna)));
    const terna = active.length === 1 ? active[0] : active.length === 0 ? ternas[0] : null;
    const revision = file ? revisionOf(file) : { etapa: 'tecnico', historial: [] };
    const history = Array.isArray(revision.historial) ? revision.historial : [];
    const waiting = Boolean(file && (reviewStatus(file) === 'CHANGE_REQUESTED' || revision.esperandoCambios));
    const pendingChanges = active.length === 1 && waiting;
    let estado = 'SIN_TERNA';
    if (active.length > 1) estado = 'TERNA_AMBIGUA';
    else if (Number(terna?.idEstadoTerna) === 5) estado = 'FINALIZADA';
    else if (Number(terna?.idEstadoTerna) === 4) estado = 'DEFENSA_AGENDADA';
    else if (active.length === 1) {
        if (!file || file.status !== 'UPLOADED') estado = 'PENDIENTE_ENTREGA';
        else if (readyForDefense(terna, file)) estado = 'APROBADA_DEFENSA';
        else if (!ROLES.includes(revision.etapa)) estado = 'PENDIENTE_VALIDACION';
        else estado = waiting ? 'CAMBIOS_SOLICITADOS' : 'EN_REVISION';
    }
    const details = active.length === 1 && ROLES.includes(revision.etapa)
        ? await db.detalleTerna.findAll({ where: { ternaId: terna.ternaId, rol: revision.etapa }, attributes: ['docenteId', 'rol'], raw: true }) : [];
    const current = details.length === 1 ? details[0] : null;
    const comments = history.map((item, index) => ({ ...item, index }))
        .filter(item => typeof item.comentario === 'string' && item.comentario.trim());
    const lastChange = history.reduce((last, item, index) => item.accion === 'cambios' ? index : last, -1);
    const ids = [...new Set([current?.docenteId, ...comments.map(item => item.usuario)].filter(Boolean).map(String))];
    const teachers = ids.length ? await db.docente.findAll({
        where: { docenteId: { [db.Sequelize.Op.in]: ids } }, attributes: ['docenteId', 'nombre'], raw: true
    }) : [];
    const names = new Map(teachers.map(row => [String(row.docenteId), row.nombre]));
    const observaciones = comments.map(item => ({
        comentario: item.comentario.trim(), etapa: item.etapa, accion: item.accion,
        docenteId: String(item.usuario || ''), nombre: names.get(String(item.usuario)) || null,
        fecha: item.fecha && !Number.isNaN(Date.parse(item.fecha)) ? new Date(item.fecha).toISOString() : null,
        pendiente: pendingChanges && item.index === lastChange
    }));
    return {
        ternaId: terna?.ternaId || null, estado, etapa: revision.etapa,
        tieneObservaciones: observaciones.length > 0,
        tieneCambiosPendientes: pendingChanges,
        revisorActual: current ? { docenteId: String(current.docenteId), rol: current.rol, nombre: names.get(String(current.docenteId)) || null } : null,
        observaciones
    };
}

async function getResumenAlumno(user, now = new Date()) {
    if (Number(user.roleId) !== 3) throw { status: 403, message: 'Este informe solo está disponible para alumnos.' };
    const [periods, ternas, files] = await Promise.all([
        db.periodos.findAll({ attributes: ['id_periodo', 'fecha_inicio', 'fecha_final'], raw: true }),
        db.terna.findAll({ where: { alumnoId: user.userId }, attributes: ['ternaId', 'alumnoId', 'idEstadoTerna', 'defensa'], order: [['ternaId', 'DESC']], raw: true }),
        db.file.findAll({ where: { userId: user.userId, fileTypeId: { [db.Sequelize.Op.in]: [1, 2, 3, 4, 5, 6, 7, 8] } },
            attributes: ['archivoId', 'userId', 'fileTypeId', 'status', 'fileStatus', 'revision'], order: [['archivoId', 'DESC']], raw: true })
    ]);
    const { documentos, monograph } = studentDocuments(files);
    const ciclos = await lifecycleOverview(ternas, user, now, files);
    return {
        periodo: selectPeriod(periods, currentDate(now)), actualizadoEn: now.toISOString(), alcance: 'alumno', ciclos,
        alumno: {
            documentos, monografia: await studentMonograph(ternas, monograph),
            supervision: { realizada: ciclos.length === 1 && ciclos[0].practica ? Boolean(ciclos[0].practica.supervisadaEn) : null,
                fecha: ciclos.length === 1 ? ciclos[0].practica?.supervisadaEn || null : null }
        }
    };
}

async function lifecycleOverview(ternas, user, now, knownFiles) {
    if (!ternas.length) return [];
    const ids = ternas.map(row => row.ternaId);
    const [practices, requests, details, files] = await Promise.all([
        db.practica.findAll({ where: { ternaId: { [db.Sequelize.Op.in]: ids } }, raw: true }),
        db.defensaSolicitud.findAll({ where: { ternaId: { [db.Sequelize.Op.in]: ids } }, order: [['creadaEn', 'DESC']], raw: true }),
        db.detalleTerna.findAll({ where: { ternaId: { [db.Sequelize.Op.in]: ids } }, attributes: ['ternaId', 'docenteId', 'rol'], raw: true }),
        knownFiles || db.file.findAll({ where: { userId: { [db.Sequelize.Op.in]: [...new Set(ternas.map(row => row.alumnoId))] } },
            attributes: ['archivoId', 'userId', 'fileTypeId', 'status', 'fileStatus', 'revision'], order: [['archivoId', 'DESC']], raw: true })
    ]);
    return ternas.map(terna => {
        const ambiguous = ternas.filter(item => String(item.alumnoId) === String(terna.alumnoId)).length !== 1;
        const row = practices.find(item => item.ternaId === terna.ternaId);
        const practice = row ? { ...practiceIndicators(row, now), supervisadaEn: row.supervisadaEn || null } : null;
        const ownedFiles = ambiguous ? [] : files.filter(item => String(item.userId || user.userId) === String(terna.alumnoId));
        const latest = new Map();
        [...ownedFiles].sort((a, b) => b.archivoId - a.archivoId).forEach(item => { if (!latest.has(Number(item.fileTypeId))) latest.set(Number(item.fileTypeId), item); });
        const mono = latest.get(6), monografia = monographState(mono);
        const role = details.find(item => item.ternaId === terna.ternaId && String(item.docenteId) === String(user.userId))?.rol;
        const pending = [];
        const student = Number(user.roleId) === 3, admin = Number(user.roleId) === 1;
        if (ambiguous) pending.push('Asociación documental ambigua; requiere revisión administrativa');
        if (!practice) { if (admin) pending.push('Configurar fechas de práctica'); }
        else {
            if (practice.supervisionPendiente && (student || role === 'coordina')) pending.push('Supervisión de práctica pendiente');
            if (student && practice.puedeEntregarMonografia && (!mono || mono.status !== 'UPLOADED')) pending.push('Entregar monografía');
        }
        for (const type of ADMIN_DOCUMENTS) {
            const state = administrativeStatus(latest.get(type));
            if (admin && state === 'EN_REVISION') pending.push(`Revisar documento ${type}`);
            if (admin && type <= 5 && state !== 'APROBADO' && state !== 'EN_REVISION') pending.push(`Documentación inicial ${type} pendiente`);
            if ((student || (role === 'coordina' && [7, 8].includes(type))) && ['PENDIENTE_DE_ENTREGA', 'CAMBIOS_SOLICITADOS'].includes(state)) {
                pending.push(`${state === 'CAMBIOS_SOLICITADOS' ? 'Corregir' : 'Entregar'} documento ${type}`);
            }
        }
        if (student && mono?.status === 'UPLOADED' && (mono.revision?.esperandoCambios || mono.fileStatus === 'CHANGE_REQUESTED')) pending.push('Corregir monografía y solicitar revisión al mismo docente');
        if (role && mono?.status === 'UPLOADED' && reviewStatus(mono) === 'PENDING' && !mono.revision?.esperandoCambios && revisionOf(mono).etapa === role) pending.push('Revisar monografía');
        const latestRequest = requests.find(item => item.ternaId === terna.ternaId);
        const state = latestRequest ? latestRequest.resultado?.clasificacion ||
            (latestRequest.estado === 'SOLICITADA' && new Date(latestRequest.venceEn) <= now ? 'VENCIDA' : latestRequest.estado) :
            terna.defensa ? 'PROGRAMADA_HEREDADA' : defenseRequirements(row, ownedFiles, now).habilitada ? 'PENDIENTE_DE_SOLICITUD' : 'NO_HABILITADA';
        if (student && ['PENDIENTE_DE_SOLICITUD', 'RECHAZADA', 'VENCIDA', 'CANCELADA'].includes(state) && defenseRequirements(row, ownedFiles, now).habilitada) pending.push('Solicitar defensa');
        if (admin && monografia === 'APROBADA' && !terna.defensa) pending.push('Dar seguimiento académico a la defensa');
        if (latestRequest && role) {
            if (state === 'SOLICITADA' && !latestRequest.confirmaciones.some(item => String(item.docenteId) === String(user.userId))) pending.push('Aceptar o rechazar propuesta de defensa');
            if (state === 'PROGRAMADA' && role === 'coordina') pending.push('Confirmar realización de defensa después de su horario');
            if (latestRequest.realizacion && !latestRequest.resultado && !latestRequest.evaluaciones.some(item => String(item.docenteId) === String(user.userId))) pending.push('Registrar evaluación individual');
            if (role === 'coordina' && !latestRequest.resultado && latestRequest.evaluaciones.length === 3) pending.push('Registrar resultado académico');
        }
        return { ternaId: terna.ternaId, rol: role || null, practica: practice, monografia, defensa: { estado: state,
            puedeSolicitar: !terna.defensa && !latestRequest?.resultado &&
                !['SOLICITADA', 'PROGRAMADA', 'PENDIENTE_DE_EVALUACION'].includes(state) && defenseRequirements(row, ownedFiles, now).habilitada,
            confirmaciones: latestRequest?.confirmaciones.length || 0, evaluaciones: latestRequest?.evaluaciones.length || 0,
            fecha: latestRequest?.fecha || terna.defensa?.fecha || null,
            venceEn: state === 'SOLICITADA' ? latestRequest.venceEn : null,
            autorizacionPendiente: Boolean(latestRequest?.resultado?.autorizacionPendiente),
            advertencias: ['PROGRAMADA', 'PENDIENTE_DE_EVALUACION'].includes(state) ? defenseRequirements(row, ownedFiles, now).pendientes : [] }, pendientes: pending };
    });
}

module.exports = { getResumen, getResumenDocente, getResumenAlumno };
