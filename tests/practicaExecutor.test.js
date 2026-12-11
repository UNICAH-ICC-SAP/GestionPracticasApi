'use strict';
const createExecutor = require('../app/services/practicaExecutor');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
let practice, defense, mail, report, worker;
beforeEach(() => {
    jest.useFakeTimers();
    practice = { processBatch: jest.fn().mockResolvedValue(0) };
    defense = { expireBatch: jest.fn().mockResolvedValue(undefined) };
    mail = { processPending: jest.fn().mockResolvedValue(undefined) }; report = jest.fn();
    worker = createExecutor({ practice, defense, mail, report, clock: () => new Date('2099-01-01T12:00:00Z') });
});
afterEach(async () => { await worker.stop(); jest.useRealTimers(); });
const settle = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
test('starts recovery immediately and uses one 60-second timer with bounded batches', async () => {
    worker.start(); worker.start(); await settle();
    expect(practice.processBatch).toHaveBeenCalledTimes(1); expect(jest.getTimerCount()).toBe(1);
    expect(practice.processBatch).toHaveBeenCalledWith(expect.any(Date), 25, 0);
    jest.advanceTimersByTime(59999); await settle(); expect(practice.processBatch).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1); await settle(); expect(practice.processBatch).toHaveBeenCalledTimes(2);
});
test('slow business operations do not overlap; completion resumes subsequent batches', async () => {
    const pending = deferred(); practice.processBatch.mockReturnValueOnce(pending.promise);
    worker.start(); jest.advanceTimersByTime(180000); expect(practice.processBatch).toHaveBeenCalledTimes(1);
    pending.resolve(25); await settle(); await worker.tick();
    expect(practice.processBatch).toHaveBeenLastCalledWith(expect.any(Date), 25, 25);
});
test('SMTP has an independent owner and cannot stall expiry or start parallel sends', async () => {
    const pending = deferred(); mail.processPending.mockReturnValueOnce(pending.promise);
    worker.start(); await settle(); await worker.tick();
    expect(defense.expireBatch).toHaveBeenCalledTimes(2); expect(mail.processPending).toHaveBeenCalledTimes(1);
    pending.resolve(); await settle();
});
test('business and mail failures are owned and a later tick recovers without an unhandled rejection', async () => {
    practice.processBatch.mockRejectedValueOnce(new Error('synthetic'));
    mail.processPending.mockRejectedValueOnce(new Error('synthetic'));
    worker.start(); await settle(); expect(report).toHaveBeenCalledTimes(2);
    await worker.tick(); await settle(); expect(defense.expireBatch).toHaveBeenCalledTimes(2);
});
test('orderly stop waits known business and SMTP work and prevents future ticks', async () => {
    const pending = deferred(); mail.processPending.mockReturnValueOnce(pending.promise);
    worker.start(); await settle(); let stopped = false;
    const stopping = worker.stop().then(() => { stopped = true; });
    await settle(); expect(stopped).toBe(false); expect(jest.getTimerCount()).toBe(0);
    pending.resolve(); await stopping; await worker.tick(); expect(practice.processBatch).toHaveBeenCalledTimes(1);
});
