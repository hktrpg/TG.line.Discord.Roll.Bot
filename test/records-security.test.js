"use strict";

describe("records security and connection safeguards", () => {
    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
    });

    function setupMocks({ readyState = 1, isConnected = true } = {}) {
        const chatRoomMock = jest.fn().mockImplementation((payload) => ({
            ...payload,
            save: jest.fn().mockResolvedValue(true)
        }));
        chatRoomMock.find = jest.fn().mockReturnValue({
            sort: jest.fn().mockResolvedValue([])
        });
        chatRoomMock.countDocuments = jest.fn().mockResolvedValue(0);
        chatRoomMock.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 0 });

        const genericCollection = {
            findOneAndUpdate: jest.fn().mockResolvedValue({ ok: 1 }),
            find: jest.fn().mockResolvedValue([])
        };

        jest.doMock("../modules/db/schema.js", () => ({
            chatRoom: chatRoomMock,
            groupSetting: genericCollection,
            forwardedMessage: {
                findOne: jest.fn(),
                find: jest.fn().mockReturnValue({ sort: jest.fn().mockResolvedValue([]) }),
                create: jest.fn(),
                findOneAndDelete: jest.fn(),
                countDocuments: jest.fn(),
                collection: { dropIndexes: jest.fn(), createIndex: jest.fn() }
            }
        }));

        jest.doMock("../modules/db/connector.js", () => ({
            mongoose: { connection: { readyState } },
            connect: jest.fn().mockResolvedValue(),
            checkHealth: jest.fn().mockReturnValue({ isConnected })
        }));
    }

    test("get returns empty array for unknown collection", async () => {
        setupMocks({ readyState: 1, isConnected: true });
        const records = require("../modules/db/records.js");
        const result = await records.get("unknownCollection");
        expect(result).toEqual([]);
    });

    test.each([null, undefined, '', '  '])('invalid groupid %p never reaches an upsert', async groupid => {
        setupMocks();
        const records = require('../modules/db/records');
        const model = require('../modules/db/schema').groupSetting;
        await expect(records.updateRecord('groupSetting', { groupid }, {}, { upsert: true }))
            .rejects.toThrow(/Invalid groupId/);
        expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test("chatRoomPush rejects suspicious script payloads", async () => {
        setupMocks();
        const records = require("../modules/db/records.js");

        await expect(records.chatRoomPush({
            name: "tester",
            msg: "<script>alert(1)</script>",
            roomNumber: "room-1"
        })).rejects.toThrow("Invalid chat message");
    });

    test("forward lookups immediately see target changes and deletion across all query shapes", async () => {
        setupMocks();
        const records = require("../modules/db/records");
        const model = require("../modules/db/schema").forwardedMessage;
        let row = { userId: 'u', fixedId: 2, sourceMessageId: 'm', target: 'old' };
        model.findOne.mockImplementation(() => Object.assign(Promise.resolve(row), {
            sort: async () => row
        }));
        model.findOneAndDelete.mockImplementation(async () => {
            const previous = row;
            row = null;
            return previous;
        });
        const readAll = () => Promise.all([
            records.findForwardedMessage({ userId: 'u' }),
            records.findForwardedMessage({ sourceMessageId: 'm' }),
            records.findForwardedMessage({ userId: 'u', sourceMessageId: 'm' }),
            records.findForwardedMessage({ userId: 'u', fixedId: 2 }),
            records.findForwardedMessage({ userId: 'u' }, { sort: { fixedId: -1 } })
        ]);
        expect(await readAll()).toEqual(Array(5).fill(row));
        row = { ...row, target: 'new' };
        expect(await readAll()).toEqual(Array(5).fill(row));
        await records.deleteForwardedMessage({ userId: 'u', fixedId: 2 });
        expect(await readAll()).toEqual(Array(5).fill(null));
    });
});
