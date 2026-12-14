'use strict';

const fs = require('node:fs');
const { recover, validatePeriod } = require('../services/academicRecoveryService');
const { createAdapter } = require('../services/academicRecoveryStorageService');

function parseArgs(args) {
    const values = {};
    const flags = new Set(['--apply', '--owner-approved', '--backup-confirmed', '--writers-stopped']);
    const options = new Set(['--period', '--plan', '--approved-plan-hash', '--output']);
    for (let i = 0; i < args.length; i++) {
        const name = args[i];
        if ((!flags.has(name) && !options.has(name)) || values[name] !== undefined) throw new Error('Opción desconocida o repetida.');
        if (flags.has(name)) values[name] = true;
        else {
            if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Falta el valor de una opción.');
            values[name] = args[++i];
        }
    }
    validatePeriod(values['--period']);
    const apply = values['--apply'] === true;
    if (apply && (!values['--plan'] || !values['--approved-plan-hash'] || !values['--owner-approved'] ||
        !values['--backup-confirmed'] || !values['--writers-stopped'])) throw new Error('Aplicación sin plan, huella o confirmaciones obligatorias.');
    if (apply && values['--output']) throw new Error('La aplicación informa por stdout; --output se reserva para planes de simulación.');
    if (!apply && ['--plan', '--approved-plan-hash', '--owner-approved', '--backup-confirmed', '--writers-stopped'].some(key => values[key])) throw new Error('Las opciones de aplicación requieren --apply.');
    return { ...values, apply };
}

async function run(args, getDb = () => require('../config/db'), output = console.log) {
    let db;
    try {
        const argsMap = parseArgs(args); // Invalid CLI must never load institutional configuration.
        const approvedPlan = argsMap['--plan'] ? JSON.parse(fs.readFileSync(argsMap['--plan'], 'utf8')) : undefined;
        db = getDb();
        const result = await recover(createAdapter(db.sequelize, db.Sequelize), { period: argsMap['--period'], apply: argsMap.apply,
            approvedPlan, approvedHash: argsMap['--approved-plan-hash'], ownerApproved: Boolean(argsMap['--owner-approved']),
            backupConfirmed: Boolean(argsMap['--backup-confirmed']), writersStopped: Boolean(argsMap['--writers-stopped']) });
        if (argsMap['--output']) fs.writeFileSync(argsMap['--output'], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
        output(JSON.stringify(result, null, 2));
        return result.status === 'BLOCKED' ? 1 : 0;
    } catch (error) {
        // Avoid credentials, SQL and personal rows in operational error logs.
        output(error.recoverySafe ? error.message : 'Recuperación fallida: entrada, estructura, operación o archivo incompatibles. Revisar el plan y el respaldo antes de reintentar.');
        return 1;
    } finally {
        if (db) await db.sequelize.close();
    }
}

if (require.main === module) {
    run(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => {
        console.error('No se pudo cerrar la conexión de recuperación.'); process.exitCode = 1;
    });
}

module.exports = { run, parseArgs };
