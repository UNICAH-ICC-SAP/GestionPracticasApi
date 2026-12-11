'use strict';

const { createContracts, readSchema, inspectMigration } = require('./migrationSchema');

async function inspect(sequelize, contracts) {
    const snapshot = await readSchema(sequelize);
    const results = [];
    for (const contract of contracts) results.push(await inspectMigration(sequelize, contract, snapshot));
    return { schema: snapshot.destination.schemaName, results };
}

async function execute(sequelize, mode, { only, log = console.info } = {}) {
    if (!['check', 'migrate', 'verify'].includes(mode)) throw new Error('Modo inválido: utiliza check, migrate o verify.');
    const all = createContracts(sequelize);
    const contracts = only ? all.filter(contract => contract.id === only) : all;
    if (!contracts.length) throw new Error('Migración no reconocida.');
    const before = await inspect(sequelize, contracts);
    log(`Esquema destino: ${before.schema}`);
    for (const result of before.results) {
        log(`${result.id}: ${result.status}`);
        for (const detail of [...result.pending, ...result.issues]) log(`  ${detail}`);
    }
    // Se inspeccionan TODAS las migraciones seleccionadas antes del primer DDL.
    if (before.results.some(result => result.issues.length)) return { ...before, code: 1 };
    if (mode !== 'migrate') return { ...before, code: mode === 'verify' && before.results.some(result => result.status !== 'COMPLETE') ? 1 : 0 };
    for (const contract of contracts) {
        const current = await inspect(sequelize, [contract]);
        const result = current.results[0];
        if (result.issues.length) { log(`${contract.id}: FAILED (el esquema cambió; repetir check)`); return { ...current, code: 1 }; }
        if (result.status === 'COMPLETE') { log(`${contract.id}: SKIPPED`); continue; }
        try {
            await require(`./${contract.id}`)(sequelize);
            const after = await inspect(sequelize, [contract]);
            if (after.results[0].status !== 'COMPLETE') {
                log(`${contract.id}: FAILED (verificación posterior incompleta; repetir check)`);
                return { ...after, code: 1 };
            }
            log(`${contract.id}: APPLIED`);
        } catch (error) {
            const databaseCode = /^ER_[A-Z_]+$/.test(error.original?.code || '') ? error.original.code : 'ERROR_MIGRACION';
            log(`${contract.id}: FAILED (${databaseCode}). El DDL puede haber quedado parcialmente aplicado; repetir check.`);
            return { ...current, code: 1 };
        }
    }
    const final = await inspect(sequelize, contracts);
    return { ...final, code: final.results.every(result => result.status === 'COMPLETE') ? 0 : 1 };
}

async function runCommand(mode, { connect = () => require('../config/db').sequelizeInstance, log = console.info, only } = {}) {
    let sequelize, code = 1;
    try {
        if (!['check', 'migrate', 'verify'].includes(mode)) { log('Modo inválido: utiliza check, migrate o verify.'); return 1; }
        sequelize = await connect();
        // No publicar SQL, datos ni errores de conexión que puedan contener credenciales.
        sequelize.options.logging = false;
        code = (await execute(sequelize, mode, { only, log })).code;
    } catch {
        log('FAILED: no se completó la comprobación. Revisar conexión, permisos y metadatos del esquema autorizado.');
    } finally {
        if (sequelize) {
            try { await sequelize.close(); }
            catch { log('FAILED: no se pudo cerrar correctamente la conexión.'); code = 1; }
        }
    }
    return code;
}

module.exports = { execute, runCommand };
if (require.main === module) {
    void runCommand(process.argv[2]).then(code => { process.exitCode = code; });
}
