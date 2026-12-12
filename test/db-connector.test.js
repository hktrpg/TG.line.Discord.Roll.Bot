"use strict";

describe("db-connector", () => {
    const originalEnv = process.env;

    afterEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        process.env = originalEnv;
    });

    test("exports fallback API when mongoURL is missing", async () => {
        process.env = { ...originalEnv };
        delete process.env.mongoURL;

        const connector = require("../modules/db/connector.js");
        expect(connector.checkHealth().isConnected).toBe(false);
        await expect(connector.connect()).rejects.toThrow("MongoDB URL is not configured");
    });

    test("supports transaction success and rollback", async () => {
        process.env = { ...originalEnv, mongoURL: "mongodb://example/test" };

        const close = jest.fn().mockResolvedValue();
        const session = {
            startTransaction: jest.fn(),
            commitTransaction: jest.fn().mockResolvedValue(),
            abortTransaction: jest.fn().mockResolvedValue(),
            endSession: jest.fn()
        };

        const mockConnection = {
            readyState: 1,
            error: null,
            close,
            once: jest.fn(),
            on: jest.fn(function () { return this; }),
            removeAllListeners: jest.fn(),
            getClient: jest.fn(() => ({ topology: { on: jest.fn() } }))
        };

        jest.doMock("mongoose", () => ({
            set: jest.fn(),
            connect: jest.fn().mockResolvedValue(true),
            startSession: jest.fn().mockResolvedValue(session),
            connection: mockConnection
        }));
        jest.doMock("recachegoose", () => jest.fn());

        const connector = require("../modules/db/connector.js");

        const ok = await connector.withTransaction(async () => "ok");
        expect(ok).toBe("ok");
        expect(session.commitTransaction).toHaveBeenCalled();

        await expect(connector.withTransaction(async () => {
            throw new Error("boom");
        })).rejects.toThrow("boom");
        expect(session.abortTransaction).toHaveBeenCalled();
    });

    test("shutdown gate blocks restart and checkHealth remains accessible", async () => {
        process.env = { ...originalEnv, mongoURL: "mongodb://example/test" };

        const mockConnection = {
            readyState: 1,
            error: null,
            close: jest.fn().mockResolvedValue(),
            once: jest.fn(),
            on: jest.fn(function () { return this; }),
            removeAllListeners: jest.fn(),
            getClient: jest.fn(() => ({ topology: { on: jest.fn() } }))
        };

        jest.doMock("mongoose", () => ({
            set: jest.fn(),
            connect: jest.fn().mockResolvedValue(true),
            startSession: jest.fn(),
            connection: mockConnection
        }));
        jest.doMock("recachegoose", () => jest.fn());

        const connector = require("../modules/db/connector.js");
        connector.notifyShuttingDown();
        const restarted = await connector.restart();
        expect(restarted).toBe(false);
        expect(connector.checkHealth()).toHaveProperty("isShuttingDown", true);
    });

    test.each([[undefined, false], ['', false], ['true', true], ['false', false]])(
        'offline retry shares one connection and keeps TLS options with MONGODB_AUTO_INDEX=%s', async (value, expected) => {
            jest.useFakeTimers();
            const { EventEmitter } = require('node:events');
            const uri = 'mongodb://localhost/fixture?tls=true&tlsCAFile=test-ca.pem';
            process.env = { ...originalEnv, mongoURL: uri, DEBUG: 'false' };
            if (value === undefined) delete process.env.MONGODB_AUTO_INDEX;
            else process.env.MONGODB_AUTO_INDEX = value;
            const connection = Object.assign(new EventEmitter(), {
                readyState: 0, getClient: () => ({ topology: new EventEmitter() })
            });
            const logs = jest.spyOn(console, 'error').mockImplementation(() => {});
            const connect = jest.fn().mockRejectedValueOnce(new Error('ECONNREFUSED mongodb://fixture:private@localhost/fixture'))
                .mockImplementation(async () => { connection.readyState = 1; });
            jest.doMock('mongoose', () => ({ set: jest.fn(), connection, connect }));
            jest.doMock('recachegoose', () => jest.fn());
            const connector = require('../modules/db/connector');
            try {
                const initialized = jest.fn();
                connector.connectionEmitter.once('connected', initialized);
                const external = jest.fn();
                connection.on('reconnected', external);
                const waiting = Promise.all([connector.connect(), connector.connect()]);
                await jest.advanceTimersByTimeAsync(5000);
                expect(connect).toHaveBeenCalledTimes(2);
                expect(JSON.stringify(logs.mock.calls)).not.toContain('fixture:private');
                expect(await waiting).toEqual([true, true]);
                connection.readyState = 0;
                await connector.restart();
                expect(connect).toHaveBeenCalledTimes(3);
                for (const [url, options] of connect.mock.calls) {
                    expect(url).toBe(uri);
                    expect(options.autoIndex).toBe(expected);
                    expect(options.tlsAllowInvalidCertificates).toBeUndefined();
                }
                expect(connection.listenerCount('connected')).toBe(1);
                connection.emit('reconnected');
                expect(external).toHaveBeenCalledTimes(1);
                expect(initialized).toHaveBeenCalledTimes(1);
            } finally {
                logs.mockRestore();
                connector.notifyShuttingDown();
                jest.useRealTimers();
            }
        });
});
