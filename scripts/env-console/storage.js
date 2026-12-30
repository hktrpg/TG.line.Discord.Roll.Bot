'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { requireSafe, Problem, parse } = require('./document');

function inRepo(file) {
    let dir = fs.realpathSync(path.dirname(file));
    for (;;) {
        if (fs.existsSync(path.join(dir, '.git'))) return true;
        const parent = path.dirname(dir);
        if (parent === dir) return false;
        dir = parent;
    }
}

const unsafe = '只可編輯一般私人 .env 檔，拒絕連結、共用檔或範本。';
function inspect(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    requireSafe(stat.isFile() && stat.nlink === 1 && stat.size <= 1024 * 1024 &&
        (!process.getuid || stat.uid === process.getuid()), unsafe);
    return stat;
}

function read(file) {
    const stat = inspect(file);
    if (!stat) return { doc: parse(''), stat: null };
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
        const opened = fs.fstatSync(fd);
        requireSafe(opened.ino === stat.ino && opened.dev === stat.dev && opened.nlink === 1, unsafe);
        const data = fs.readFileSync(fd);
        const source = data.toString('utf8');
        requireSafe(data.equals(Buffer.from(source)), '請先確認檔案使用 UTF-8 編碼。');
        return { doc: parse(source), stat };
    } finally {
        fs.closeSync(fd);
    }
}

// Windows replacements retain the destination ACL. Restrict the empty staging
// file BEFORE writing secrets, including when creating a brand new .env.
function windows(file, temp, checkTarget) {
    const script = checkTarget
        ? // Windows PowerShell coerces $null to an empty path on direct calls.
        '$hash=(Get-FileHash -LiteralPath $env:ENV_TARGET -Algorithm SHA256).Hash;' +
        "if($hash -ne $env:ENV_EXPECTED){throw 'concurrent edit'};" +
        "[IO.File].GetMethod('Replace',[type[]]@([string],[string],[string]))." +
        'Invoke($null,[object[]]@($env:ENV_STAGE,$env:ENV_TARGET,$null))'
        : '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;' +
        '$acl=New-Object Security.AccessControl.FileSecurity;' +
        '$acl.SetAccessRuleProtection($true,$false);' +
        '$acl.SetOwner($sid);' +
        '$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,"FullControl","Allow"));' +
        '[IO.File]::SetAccessControl($env:ENV_STAGE,$acl)';
    const expected = checkTarget && createHash('sha256').update(checkTarget.source).digest('hex');
    const { SystemRoot, TEMP, TMP } = process.env;
    execFileSync(path.join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + script],
        { windowsHide: true, stdio: 'ignore', timeout: 15_000,
            env: { SystemRoot, TEMP, TMP, ENV_STAGE: temp, ENV_TARGET: file, ENV_EXPECTED: expected || '' } });
}

function openFile(target) {
    const base = path.basename(target);
    const dir = fs.realpathSync(path.dirname(target));
    const file = path.join(dir, base);
    const repo = inRepo(file);
    requireSafe(base === '.env' || (!repo && /^(?:[\w-]+\.env|\.env\.local)$/.test(base)), unsafe);
    let snapshot = read(file);
    let invalid = false;
    function check() {
        const now = read(file);
        requireSafe(now.stat?.ino === snapshot.stat?.ino && now.stat?.dev === snapshot.stat?.dev &&
            now.stat?.mode === snapshot.stat?.mode && now.doc.source === snapshot.doc.source,
        '檔案已由其他程序修改，未有寫入。請重新開啟。');
    }
    function save(doc) {
        requireSafe(!invalid, '請重新開啟檔案，核對上次寫入結果。');
        requireSafe(Buffer.byteLength(doc.source) <= 1024 * 1024, '檔案超過 1 MiB，未有寫入。');
        const lock = file + '.hktrpg.lock';
        const temp = path.join(dir, '.hktrpg-env-' + randomUUID() + '.tmp');
        let verified;
        let locked = false;
        let staged = false;
        try {
            try {
                const fd = fs.openSync(lock, 'wx', 0o600);
                locked = true;
                fs.closeSync(fd);
            } catch {
                throw new Problem('未取得寫入鎖。請檢查其他編輯器及目錄權限。');
            }
            check();
            requireSafe(!snapshot.stat || (snapshot.stat.mode & 0o200), '這是唯讀檔案。');
            const fd = fs.openSync(temp, 'wx', 0o600);
            staged = true;
            try {
                if (process.platform === 'win32') windows(file, temp, false);
                fs.writeFileSync(fd, doc.source, 'utf8');
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            check();
            invalid = true;
            if (!snapshot.stat) {
                // Atomic no-clobber creation, even if a different program won the race.
                fs.linkSync(temp, file);
                fs.unlinkSync(temp);
            } else if (process.platform === 'win32') windows(file, temp, snapshot.doc);
            else fs.renameSync(temp, file);
            staged = false;
            verified = read(file);
            requireSafe(verified.doc.source === doc.source, '儲存後核對失敗。請先檢查檔案。');
        } finally {
            try {
                if (staged) fs.unlinkSync(temp);
            } finally {
                if (locked) fs.unlinkSync(lock);
            }
        }
        snapshot = verified;
        invalid = false;
        return snapshot.doc;
    }
    return { file, repo, doc: snapshot.doc, exists: Boolean(snapshot.stat), save };
}

module.exports = { openFile };
