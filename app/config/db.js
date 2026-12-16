'use strict'


const Sequelize = require("sequelize");
require('dotenv').config();
const fs = require("fs");

const sequelizeInstance = new Sequelize(process.env.DB, process.env.USER, process.env.PASSWORD, {
    host: process.env.HOST,
    dialect: "mysql",
    port: process.env.MY_SQL_PORT,
    dialectOptions: {
        connectTimeout: 100000
    },
    ssl: {
        rejectUnauthorized: true,
        ca: fs.readFileSync("./ca.pem").toString(),
    },
    operatorsAliases: "false",
    pool: {
        max: parseInt(process.env.POOL_MAX),
        min: parseInt(process.env.POOL_MIN),
        acquire: parseInt(process.env.POOL_ACQUIRE),
        idle: parseInt(process.env.POOL_IDLE)
    }
});

const db = {};

db.Sequelize = Sequelize;
db.sequelizeInstance = sequelizeInstance;
db.sequelize = sequelizeInstance;

db.users = require("../models/userModel")(sequelizeInstance, Sequelize);
db.docente = require("../models/docenteModel")(sequelizeInstance, Sequelize);
db.alumno = require("../models/alumnoModel")(sequelizeInstance, Sequelize);
db.facultad = require("../models/facultadModel")(sequelizeInstance, Sequelize);
db.role = require("../models/roleModel")(sequelizeInstance, Sequelize);
db.terna = require("../models/ternaModel")(sequelizeInstance, Sequelize);
db.detalleTerna = require("../models/detalleTernaModel")(sequelizeInstance, Sequelize);
db.clases = require("../models/claseModel")(sequelizeInstance, Sequelize);
db.carrera_clase_bloque = require("../models/carreraClaseBloqueModel")(sequelizeInstance, Sequelize);
db.periodos = require("../models/periodoModel")(sequelizeInstance, Sequelize);
db.secciones = require("../models/seccionesModel")(sequelizeInstance, Sequelize);
db.detalle_periodo = db.secciones;
db.plantilla_correo = require("../models/enviarCorreoModel")(sequelizeInstance, Sequelize);
db.accionCorreo = require("../models/plantillaAccionModel")(sequelizeInstance, Sequelize);
db.permissions = require("../models/permissionModel")(sequelizeInstance, Sequelize);
db.userPermission = require("../models/userPermissionsModel")(sequelizeInstance, Sequelize);
db.rolePermission = require("../models/rolePermissionsModel")(sequelizeInstance, Sequelize);
db.file = require('../models/fileModel')(sequelizeInstance, Sequelize);
db.horario_disponibilidad = require('../models/horarioDisponibilidadModel')(sequelizeInstance, Sequelize);
db.comentario = require('../models/comentarioModel')(sequelizeInstance, Sequelize);
// Relaciones
db.accionCorreo.belongsTo(db.plantilla_correo, { foreignKey: { name: 'plantillaCorreoId' } });
db.plantilla_correo.hasMany(db.accionCorreo, { foreignKey: 'plantillaCorreoId', sourceKey: 'Id_correo' });

db.alumno.belongsTo(db.facultad, { foreignKey: { name: 'facultadId' } });
db.facultad.hasMany(db.alumno, { foreignKey: 'facultadId', sourceKey: 'facultadId' });

db.detalleTerna.belongsTo(db.terna, { foreignKey: { name: 'ternaId' } });
db.terna.hasMany(db.detalleTerna, { foreignKey: 'ternaId', sourceKey: 'ternaId' });

db.terna.belongsTo(db.alumno, { foreignKey: { name: 'alumnoId' } });
db.alumno.hasOne(db.terna, { foreignKey: 'alumnoId', sourceKey: 'alumnoId' });

db.docente.belongsTo(db.facultad, { foreignKey: { name: 'facultadId' } });
db.facultad.hasMany(db.docente, { foreignKey: 'facultadId', sourceKey: 'facultadId' });

db.docente.belongsTo(db.detalleTerna, { foreignKey: { name: 'docenteId' } });
db.detalleTerna.hasOne(db.docente, { foreignKey: 'docenteId', sourceKey: 'docenteId' });

db.carrera_clase_bloque.belongsTo(db.clases, { foreignKey: 'id_clase', targetKey: 'id_clase' });
db.clases.hasMany(db.carrera_clase_bloque, { foreignKey: 'id_clase' });

db.carrera_clase_bloque.belongsTo(db.facultad, { foreignKey: 'facultadId', as: 'facultad' });
db.facultad.hasMany(db.carrera_clase_bloque, { foreignKey: 'facultadId', sourceKey: 'facultadId' });

db.detalle_periodo.belongsTo(db.carrera_clase_bloque, {
    foreignKey: 'id_ccb',
    targetKey: 'id_ccb',
    as: 'ccb'
});

db.carrera_clase_bloque.hasMany(db.detalle_periodo, {
    foreignKey: 'id_ccb',
    sourceKey: 'id_ccb',
    as: 'detallePeriodos'
});

db.detalle_periodo.belongsTo(db.periodos, { foreignKey: { name: 'id_periodo' } });
db.periodos.hasMany(db.detalle_periodo, { foreignKey: 'id_periodo', sourceKey: 'id_periodo' });


db.detalle_periodo.belongsTo(db.carrera_clase_bloque, {
    foreignKey: 'id_ccb',
    as: 'clase'
});

db.permissions.belongsToMany(db.role, {
    through: db.rolePermission,
    foreignKey: 'permissionId',
    otherKey: 'roleId'
});

db.role.belongsToMany(db.permissions, {
    through: db.rolePermission,
    foreignKey: 'roleId',
    otherKey: 'permissionId'
});

db.rolePermission.belongsTo(db.role, {
    foreignKey: 'roleId'
});

db.rolePermission.belongsTo(db.permissions, {
    foreignKey: 'permissionId'
});

db.users.belongsToMany(db.permissions, {
    through: db.userPermission,
    foreignKey: 'userId',
    otherKey: 'permissionId'
});

db.permissions.belongsToMany(db.users, {
    through: db.userPermission,
    foreignKey: 'permissionId',
    otherKey: 'userId'
});

db.userPermission.belongsTo(db.users, {
    foreignKey: 'userId'
});

db.userPermission.belongsTo(db.permissions, {
    foreignKey: 'permissionId'
});

// Un usuario tiene muchos archivos
db.users.hasMany(db.file, {
    foreignKey: 'userId',
    sourceKey: 'userId'
});

db.file.belongsTo(db.users, {
    foreignKey: 'userId',
    targetKey: 'userId'
});

require('../models/cargaDocumentalModels')(db);
require('../models/practicaModels')(db);

db.cargaCatalogoRevision = require('../models/cargaCatalogoRevisionModel')(db.sequelize);
db.cargaCatalogoPeriodo = require('../models/cargaCatalogoPeriodoModel')(db.sequelize);
db.informeGestionDocente = require('../models/informeGestionDocenteModel')(db.sequelize);
const reportRestrict = { onDelete: 'RESTRICT', onUpdate: 'RESTRICT' };
db.cargaCatalogoPeriodo.belongsTo(db.periodos, { foreignKey: 'id_periodo', ...reportRestrict });
db.cargaCatalogoPeriodo.belongsTo(db.cargaCatalogoRevision, { foreignKey: 'revision', ...reportRestrict });
for (const [field, target] of [['documentoId', db.cargaDocumento], ['cargaId', db.cargaReserva],
    ['autorId', db.docente], ['versionBaseId', db.cargaVersion], ['solicitudId', db.cargaEvento]]) {
    db.informeGestionDocente.belongsTo(target, { as: `${field}Relacion`, foreignKey: field, ...reportRestrict });
}

db.informeGestionClase = require('../models/informeGestionClaseModel')(db.sequelize);
db.informeGestionClaseEvidencia = require('../models/informeGestionClaseEvidenciaModel')(db.sequelize);
for (const [field, target] of [['documentoId', db.cargaDocumento], ['cargaId', db.cargaReserva],
    ['autorId', db.docente], ['versionBaseId', db.cargaVersion], ['solicitudId', db.cargaEvento]]) {
    db.informeGestionClase.belongsTo(target, { as: `${field}Relacion`, foreignKey: field, ...reportRestrict });
}
db.informeGestionClaseEvidencia.belongsTo(db.informeGestionClase, { foreignKey: 'informeId', ...reportRestrict });

module.exports = db;
