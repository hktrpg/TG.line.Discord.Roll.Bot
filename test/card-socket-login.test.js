'use strict';

const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

test('login uses the active manager socket and releases listeners on success and logout', () => {
    const socket = new EventEmitter();
    socket.connected = false;
    const send = jest.fn();
    socket.emit = send;
    const receive = (...args) => EventEmitter.prototype.emit.call(socket, ...args);
    const window = { socketManager: { getSocket: () => socket } };
    runInNewContext(readFileSync(require.resolve('../views/common/authManager'), 'utf8'), {
        window, setTimeout, clearTimeout, debugLog: jest.fn()
    });
    const auth = window.authManager;
    auth.handleLoginResponse = jest.fn();
    auth.attemptAutoLogin('fixture', 'password');
    expect(send).not.toHaveBeenCalled();
    socket.connected = true;
    receive('connect');
    expect(send).toHaveBeenCalledTimes(1);
    receive('getListInfo', { temp: [] });
    receive('connect');
    expect(send).toHaveBeenCalledTimes(1);
    auth.attemptAutoLogin('fixture', 'password');
    receive('getListInfo', { temp: [] });
    expect(auth.handleLoginResponse).toHaveBeenCalledTimes(2);
    expect(socket.listenerCount('getListInfo')).toBe(0);
    auth.attemptAutoLogin('fixture', 'password');
    auth.cancelPendingLogin();
    receive('getListInfo', { temp: [] });
    expect(auth.handleLoginResponse).toHaveBeenCalledTimes(2);
    expect(socket.listenerCount('connect')).toBe(0);
});

test('public card mounting runs after the modal containing the list has loaded', () => {
    const html = readFileSync(require.resolve('../views/characterCardPublic.html'), 'utf8');
    const script = html.slice(html.indexOf('$("#commonModals").load'), html.indexOf('// Hide alerts initially'));
    let loaded;
    const initializeVueApps = jest.fn();
    runInNewContext(script, {
        $: () => ({ load: (_path, cb) => { loaded = cb; } }),
        PAGE_CONFIG: { isPublic: true }, initializeVueApps, debugLog: jest.fn()
    });
    expect(initializeVueApps).not.toHaveBeenCalled();
    loaded('', 'success');
    expect(initializeVueApps).toHaveBeenCalledWith(true, true);
});
