"use strict";

const check = require('../modules/chat/check.js');
const i18n = require('../modules/i18n/i18n.js');

describe('Check Module Tests', () => {
    beforeAll(async () => {
        await i18n.init();
    });

    describe('Role Constants', () => {
        test('Role constants are correctly defined', () => {
            expect(check.role.ban).toBe(-1);
            expect(check.role.nothing).toBe(0);
            expect(check.role.user).toBe(1);
            expect(check.role.dm).toBe(2);
            expect(check.role.admin).toBe(3);
            expect(check.role.superAdmin).toBe(4);
        });
    });

    describe('Flag Constants', () => {
        test('Flag constants are correctly defined', () => {
            expect(check.flag.ChkGuild).toBe(0x3); // 0x1 | 0x2
            expect(check.flag.ChkChannel).toBe(0x1);
            expect(check.flag.ChkChannelManager).toBe(0x5); // 0x1 | 0x4
            expect(check.flag.ChkChannelAdmin).toBe(0x3); // 0x1 | 0x2
            expect(check.flag.ChkBot).toBe(0xD); // 0x1 | 0x4 | 0x8
            expect(check.flag.ChkManager).toBe(0x4);
        });
    });

    describe('Permission Error Messages', () => {
        test('Returns empty string when all permissions are valid', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkGuild,
                gid: '123',
                role: check.role.admin,
                name: 'Discord'
            });
            expect(result).toBe('');
        });

        test('Returns channel error when not in a channel', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkGuild,
                gid: null,
                role: check.role.admin,
                name: 'Discord'
            });
            expect(result).toContain('請在群組或伺服器的文字頻道使用這個指令');
        });

        test('Returns admin error when user is not admin', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkGuild,
                gid: '123',
                role: check.role.user,
                name: 'Discord'
            });
            expect(result).toContain('只有群組管理員可執行這個指令');
        });

        test('Returns manager error when user is not manager', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkChannelManager,
                gid: '123',
                role: check.role.user,
                name: 'Discord'
            });
            expect(result).toContain('需要頻道管理權限或群組管理員權限');
        });

        test('Returns Discord error when not in Discord', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkBot,
                gid: '123',
                role: check.role.admin,
                name: 'Telegram'
            });
            expect(result).toContain('只適用於 Discord');
        });

        test('Returns multiple error messages when multiple checks fail', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkBot,
                gid: null,
                role: check.role.user,
                name: 'Telegram'
            });
            expect(result).toContain('請在群組或伺服器的文字頻道使用這個指令');
            expect(result).toContain('需要頻道管理權限或群組管理員權限');
            expect(result).toContain('只適用於 Discord');
        });

        test('Handles superAdmin role correctly', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkGuild,
                gid: '123',
                role: check.role.superAdmin,
                name: 'Discord'
            });
            expect(result).toBe('');
        });

        test('Handles dm role correctly', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkChannelManager,
                gid: '123',
                role: check.role.dm,
                name: 'Discord'
            });
            expect(result).toBe('');
        });

        test('Handles ban role correctly', () => {
            const result = check.permissionErrMsg({
                flag: check.flag.ChkGuild,
                gid: '123',
                role: check.role.ban,
                name: 'Discord'
            });
            expect(result).toContain('只有群組管理員可執行這個指令');
        });
    });
}); 