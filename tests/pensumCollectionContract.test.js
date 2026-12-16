'use strict';

jest.mock('../app/config/db', () => ({ clases: { findAll: jest.fn() }, carrera_clase_bloque: { findAll: jest.fn() } }));
jest.mock('../app/middlewares/auth', () => ({ isAuth: (_req, _res, next) => next(), requireAdmin: (_req, _res, next) => next() }));

const express = require('express');
const { Sequelize } = require('sequelize');
const db = require('../app/config/db');
const router = require('../app/routes/pensumRoutes');
// build/JSON utiliza el modelo instalado, sin cargar config/db real ni abrir conexiones.
const sequelize = new Sequelize({ dialect: 'mysql', database: 'synthetic', username: 'synthetic', password: 'synthetic', logging: false });
const Clase = require('../app/models/claseModel')(sequelize);
let server, url;

beforeAll(async () => {
    const app = express(); app.use('/pensum', router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/pensum`;
});
afterAll(async () => { await new Promise(resolve => server.close(resolve)); await sequelize.close(); });
beforeEach(() => jest.resetAllMocks());

test.each([[1, null], [4, null], [2, 0], [3, 3]])('colección HTTP TipoClase=%s conserva créditos %s según el modelo real', async (TipoClase, creditos) => {
    db.clases.findAll.mockResolvedValue([Clase.build({ id_clase: 'C1', nombre_clase: 'Clase sintética', TipoClase, creditos, estado: true })]);
    const response = await fetch(`${url}/getPensum?TipoClase=${TipoClase}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ id_clase: 'C1', nombre_clase: 'Clase sintética', TipoClase, creditos, estado: true }]);
    expect(db.clases.findAll).toHaveBeenCalledWith({ where: { TipoClase: String(TipoClase), estado: 1 } });
});

test('consulta por facultad conserva el contrato de asociaciones y los parámetros originales', async () => {
    const rows = [{ id_ccb: 10, id_clase: 'C1', id_bloque: 2, facultadId: 'F1' }];
    db.carrera_clase_bloque.findAll.mockResolvedValue(rows);
    const response = await fetch(`${url}/getPensumBy?facultadId=F1`);
    expect(response.status).toBe(200); expect(await response.json()).toEqual(rows);
    expect(db.carrera_clase_bloque.findAll).toHaveBeenCalledWith({ where: { facultadId: 'F1' } });
    db.clases.findAll.mockResolvedValue([]);
    await fetch(`${url}/getPensum?TipoClase=1&facultadId=F1`);
    expect(db.clases.findAll).toHaveBeenCalledWith({ where: { TipoClase: '1', estado: 1 }, include: [{ model: db.carrera_clase_bloque, where: { facultadId: 'F1' }, attributes: [] }] });
});

test('colección vacía válida y error HTTP permanecen resultados diferentes', async () => {
    db.clases.findAll.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Fallo sintético'));
    const empty = await fetch(`${url}/getPensum?TipoClase=1`);
    expect(empty.status).toBe(200); expect(await empty.json()).toEqual([]);
    const failure = await fetch(`${url}/getPensum?TipoClase=1`);
    expect(failure.status).toBe(500); expect(await failure.json()).toEqual({ message: 'Fallo sintético' });
});
