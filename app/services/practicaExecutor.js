'use strict';

function createExecutor(dependencies = {}) {
    const practice = dependencies.practice || require('./practicaService');
    const defense = dependencies.defense || require('./defensaService');
    const mail = dependencies.mail || require('./practicaMailService');
    const clock = dependencies.clock || (() => new Date());
    const report = dependencies.report || (() => console.error('Una operación del ejecutor de prácticas no se completó.'));
    let timer, running = null, mailing = null, stopped = true, cursor = 0;
    const safe = async operation => { try { return await operation(); } catch { report(); return undefined; } };
    const tick = () => {
        if (stopped || running) return running || Promise.resolve();
        running = (async () => {
            const next = await safe(() => practice.processBatch(clock(), 25, cursor));
            if (next !== undefined) cursor = next;
            await safe(() => defense.expireBatch(clock(), 25));
            // SMTP tiene responsable propio y no bloquea los ciclos posteriores del negocio.
            if (!mailing && !stopped) mailing = safe(() => mail.processPending(clock(), 25)).finally(() => { mailing = null; });
        })().finally(() => { running = null; });
        return running;
    };
    return {
        start() {
            if (!stopped) return;
            stopped = false;
            timer = setInterval(() => { void tick().catch(report); }, 60000);
            timer.unref?.(); void tick().catch(report);
        },
        tick,
        async stop() { stopped = true; clearInterval(timer); await running; await mailing; }
    };
}

module.exports = createExecutor;
