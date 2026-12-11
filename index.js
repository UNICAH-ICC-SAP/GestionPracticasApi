'use strict'

const db = require('./app/config/db');
const App = require('./app/app');
require('dotenv').config()

const PORT = process.env.PORT || process.env.APP_PORT;
const createPracticaExecutor = require('./app/services/practicaExecutor');

db.sequelize.sync()
    .then(() => {
        console.info("Synced");
        const executor = createPracticaExecutor();
        const server = App.listen(parseInt(PORT), function (error) {
            if (error) return console.error(error);
            console.info(`server running on port: ${PORT}`);
            executor.start();
        });
        let stopping = false;
        const shutdown = async () => {
            if (stopping) return;
            stopping = true;
            const drained = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            await Promise.all([drained, executor.stop()]);
            await db.sequelizeInstance.close();
        };
        process.once('SIGTERM', () => { void shutdown().catch(() => console.error('No se completó el apagado del ejecutor.')); });
        process.once('SIGINT', () => { void shutdown().catch(() => console.error('No se completó el apagado del ejecutor.')); });
    })
    .catch(error => {
        console.error("Failed to sync database:", error);
    })
