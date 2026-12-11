'use strict';
jest.mock('../app/config/db', () => ({ Sequelize: require('sequelize'), alumno: { findByPk: jest.fn() },
    docente: { findAll: jest.fn() }, detalleTerna: { findAll: jest.fn() }, users: { findAll: jest.fn() },
    correoEvento: { findOrCreate: jest.fn(), findByPk: jest.fn(), findAll: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() } }));
const db = require('../app/config/db');
const service = require('../app/services/practicaMailService');
let rows, now;
function row(values) { const item = { ...values }; item.get = () => ({ ...item }); item.update = jest.fn(async changes => Object.assign(item, changes)); return item; }
beforeEach(() => {
    jest.resetAllMocks(); rows = []; now = new Date('2099-01-01T15:00:00Z');
    db.alumno.findByPk.mockResolvedValue({ alumnoId: 'S1', nombre: 'Alumno sintético', email: 'student@example.invalid' });
    db.detalleTerna.findAll.mockResolvedValue(['D1', 'D2', 'D3'].map((docenteId, i) => ({ docenteId, rol: ['tecnico', 'estilo', 'coordina'][i] })));
    db.docente.findAll.mockImplementation(async ({ where }) => where.docenteId.map(docenteId => ({ docenteId, email: `${docenteId.toLowerCase()}@example.invalid` })));
    db.users.findAll.mockResolvedValue([{ userId: 'A1' }]);
    db.correoEvento.findOrCreate.mockImplementation(async ({ defaults }) => {
        const found = rows.find(item => item.clave === defaults.clave); if (found) return [found, false];
        const created = row(defaults); rows.push(created); return [created, true];
    });
    db.correoEvento.findAll.mockImplementation(async () => rows.filter(item => item.estado === 'PENDIENTE' && item.proximoIntento <= now || item.estado === 'PROCESANDO' && item.leaseHasta <= now));
    db.correoEvento.findByPk.mockImplementation(async id => rows.find(item => item.eventoId === id));
    let tail = Promise.resolve();
    db.sequelizeInstance.transaction.mockImplementation(async callback => {
        let release; const previous = tail; tail = new Promise(done => { release = done; }); await previous;
        try { return await callback({ LOCK: { UPDATE: 'UPDATE' } }); } finally { release(); }
    });
});
const queue = (event = 'SOLICITUD', audiences = ['student']) => service.queue({ ternaId: 1, alumnoId: 'S1' }, event, 'synthetic-event', audiences, { synthetic: true }, now);
test.each(Object.keys(service.EVENTS))('event %s persists safe template context and is idempotent per recipient', async event => {
    await queue(event, ['student', 'members', 'admin']); await queue(event, ['student', 'members', 'admin']);
    expect(rows).toHaveLength(5); expect(new Set(rows.map(item => item.clave)).size).toBe(5);
    rows.forEach(item => {
        expect(item.accion).toBe(`GP005_${event}`); expect(Object.keys(item.contexto).sort()).toEqual(['evento', 'mensaje', 'ruta', 'ternaId']);
        expect(JSON.stringify(item.contexto)).not.toMatch(/password|token|signature|archivo|storedName/i);
    });
});
test('a missing address is observable, never passed to SMTP or silently discarded', async () => {
    db.alumno.findByPk.mockResolvedValue({ alumnoId: 'S1', email: '' }); await queue();
    const send = jest.fn(); await service.processPending(now, 25, send);
    expect(rows[0]).toMatchObject({ estado: 'FALLIDO', error: 'DESTINATARIO_SIN_CORREO_VALIDO' }); expect(send).not.toHaveBeenCalled();
});
test('two simulated workers claim one recipient only once; SMTP happens outside the claim transaction', async () => {
    await queue(); const send = jest.fn().mockResolvedValue(undefined);
    await Promise.all([service.processPending(now, 25, send), service.processPending(now, 25, send)]);
    expect(send).toHaveBeenCalledTimes(1); expect(rows[0]).toMatchObject({ estado: 'ENVIADO', intentos: 1, leaseId: null });
    expect(db.correoEvento.findByPk).toHaveBeenCalledWith(rows[0].eventoId, expect.objectContaining({ lock: 'UPDATE' }));
});
test('transient failure is sanitized, delayed and retried without changing the business state', async () => {
    await queue(); const send = jest.fn().mockRejectedValueOnce(new Error('do not persist synthetic transport detail')).mockResolvedValue(undefined);
    await service.processPending(now, 25, send); expect(rows[0]).toMatchObject({ estado: 'PENDIENTE', intentos: 1, error: 'ENTREGA_SMTP_NO_CONFIRMADA' });
    await service.processPending(now, 25, send); expect(send).toHaveBeenCalledTimes(1);
    now = rows[0].proximoIntento; await service.processPending(now, 25, send); expect(rows[0].estado).toBe('ENVIADO');
});
test('an expired processing lease is recovered and an old owner cannot overwrite a new owner', async () => {
    await queue(); Object.assign(rows[0], { estado: 'PROCESANDO', leaseHasta: new Date(now.getTime() - 1000), leaseId: 'old' });
    const send = jest.fn(async () => { rows[0].leaseId = 'new-owner'; }); await service.processPending(now, 25, send);
    expect(send).toHaveBeenCalledTimes(1); expect(rows[0].estado).toBe('PROCESANDO'); expect(rows[0].leaseId).toBe('new-owner');
});
test('retry exhaustion is permanent and storage errors are isolated per event', async () => {
    await queue(); rows[0].intentos = 4; const send = jest.fn().mockRejectedValue({ status: 404 });
    await service.processPending(now, 25, send); expect(rows[0]).toMatchObject({ estado: 'FALLIDO', intentos: 5, error: 'PLANTILLA_NO_CONFIGURADA' });
    await queue('RESULTADO'); db.correoEvento.findByPk.mockRejectedValueOnce(new Error('synthetic storage'));
    const report = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(service.processPending(now, 25, send)).resolves.toBeUndefined(); expect(report).toHaveBeenCalled(); report.mockRestore();
});
