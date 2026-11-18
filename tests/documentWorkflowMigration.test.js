'use strict';

const migrate = require('../app/migrations/addDocumentWorkflow');
const { DataTypes } = require('sequelize');

test('adds only the missing workflow columns and can resume a partially applied migration', async () => {
    const query = { describeTable: jest.fn().mockResolvedValueOnce({ revision: {} }).mockResolvedValueOnce({ ternaId: {} }), addColumn: jest.fn() };
    await migrate({ getQueryInterface: () => query });
    expect(query.addColumn).toHaveBeenCalledTimes(1);
    expect(query.addColumn).toHaveBeenCalledWith('terna', 'defensa', { type: DataTypes.JSON, allowNull: true });
});

test('running the workflow migration again preserves existing reviews and schedules', async () => {
    const query = { describeTable: jest.fn().mockResolvedValue({ revision: {}, defensa: {} }), addColumn: jest.fn() };
    await migrate({ getQueryInterface: () => query });
    expect(query.addColumn).not.toHaveBeenCalled();
});
