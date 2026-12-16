'use strict';

// ORM sintético con exclusión únicamente cuando el servicio solicita LOCK.UPDATE.
// Verifica el protocolo del servicio, no sustituye una prueba de locks de MySQL.
function createDatabase() {
    const rows = {}, models = {}, locks = new Map();
    const names = { secciones: 'id_detalle', periodos: 'id_periodo', docente: 'docenteId',
        carrera_clase_bloque: 'id_ccb', clases: 'id_clase', users: 'userId',
        cargaDocumento: 'documentoId', cargaVersion: 'versionId', cargaEvento: 'eventoId', cargaReserva: 'cargaId',
        cargaCatalogoRevision: 'revision', cargaCatalogoPeriodo: 'id_periodo', informeGestionDocente: 'informeId', facultad: 'facultadId',
        informeGestionClase: 'informeId', informeGestionClaseEvidencia: 'evidenciaId' };
    const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => row[key] === value || (!row[key] && value === null));
    const wrap = row => row && Object.assign({}, row, {
        get: () => ({ ...row }),
        update: jest.fn(async function update(values) { Object.assign(row, values); Object.assign(this, values); return this; })
    });
    for (const [name, pk] of Object.entries(names)) {
        rows[name] = [];
        models[name] = {
            findByPk: jest.fn(async (id, options = {}) => {
                if (name === 'secciones' && options.lock) await options.transaction.acquire(String(id));
                return wrap(rows[name].find(row => String(row[pk]) === String(id)));
            }),
            findOne: jest.fn(async ({ where } = {}) => wrap(rows[name].find(row => matches(row, where)))),
            findAll: jest.fn(async ({ where, order } = {}) => {
                const found = rows[name].filter(row => matches(row, where));
                if (order) found.sort((a, b) => {
                    for (const [field, direction] of order) {
                        const comparison = a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0;
                        if (comparison) return direction === 'DESC' ? -comparison : comparison;
                    }
                    return 0;
                });
                return found.map(wrap);
            }),
            create: jest.fn(async values => {
                if (name === 'informeGestionDocente' && rows[name].some(row => row.informeId === values.informeId ||
                    (values.cargaId && row.cargaId === values.cargaId))) throw new Error('unique report');
                if (name === 'cargaDocumento' && rows[name].some(row => row.asignacionId === values.asignacionId && row.tipo === values.tipo)) throw new Error('unique assignment/type');
                if (name === 'cargaVersion' && rows[name].some(row => row.cargaId === values.cargaId ||
                    (row.documentoId === values.documentoId && row.numero === values.numero))) throw new Error('unique version');
                const row = { ...values }; rows[name].push(row); return wrap(row);
            })
        };
    }
    const db = { ...models, rows, Sequelize: require('sequelize'), sequelize: {
        transaction: jest.fn(async work => {
            let release, saved = structuredClone(rows);
            const transaction = { LOCK: { UPDATE: 'UPDATE' }, acquire: async key => {
                const previous = locks.get(key) || Promise.resolve();
                const tail = new Promise(resolve => { release = resolve; });
                locks.set(key, tail); await previous;
                saved = structuredClone(rows);
            } };
            try { return await work(transaction); }
            catch (error) { if (saved) Object.assign(rows, saved); throw error; }
            finally { release?.(); }
        })
    } };
    db.reset = () => {
        for (const name of Object.keys(rows)) rows[name] = [];
        rows.secciones.push({ id_detalle: 101, docenteId: 'D100', id_periodo: 'I-2026', id_ccb: 11, seccion: 'A' });
        rows.periodos.push({ id_periodo: 'I-2026', fecha_inicio: '2026-01-11', fecha_final: '2026-12-31' });
        rows.cargaCatalogoRevision.push({ revision: 1, incorporacionEn: null }, { revision: 2, incorporacionEn: new Date('2027-01-01T06:00:00Z') });
        rows.cargaCatalogoPeriodo.push({ id_periodo: 'I-2026', revision: 1, establecidaEn: new Date('2026-01-01T00:00:00Z') });
        rows.facultad.push({ facultadId: 'F1', nombreFacultad: 'Facultad sintética' });
        rows.docente.push({ docenteId: 'D100', nombre: 'Docente de prueba', estadoDocente: true },
            { docenteId: 'D200', nombre: 'Otro docente de prueba', estadoDocente: true });
        rows.carrera_clase_bloque.push({ id_ccb: 11, id_clase: 'C100', facultadId: 'F1' });
        rows.clases.push({ id_clase: 'C100', nombre_clase: 'Clase sintética' });
        rows.users.push(...[{ userId: 'D100', roleId: 2 }, { userId: 'D200', roleId: 2 }, { userId: 'A100', roleId: 1 },
            { userId: 'S100', roleId: 3 }].map(user => ({ ...user, pass: 'synthetic-password-hash' })));
    };
    db.reset();
    return db;
}

module.exports = { createDatabase };
