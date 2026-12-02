#!/usr/bin/env node
// The alphaTab desktop launcher. It keeps its own checkout of the default branch of
// https://github.com/javiesparza/alphaTab up to date, installs it and serves the Control player at
// http://127.0.0.1:5187/demos/control/. install.ps1 and install.sh set it up; see README.md.
//
//   node launcher.mjs prepare            Downloads or updates alphaTab and installs it.
//   node launcher.mjs serve [--stdin]    Updates and serves alphaTab in the foreground. With --stdin it
//                                        stops when its input closes, as used by the Windows tray app.
//   node launcher.mjs start [--open]     Starts alphaTab in the background unless it runs, and opens
//                                        the player with --open, as used by the macOS and Linux apps.
//   node launcher.mjs stop               Stops alphaTab.
//   node launcher.mjs restart [--open]   Stops alphaTab and starts it again, which installs updates.
//   node launcher.mjs status             Shows whether alphaTab runs, its version and available updates.
//
// ALPHATAB_SKIP_UPDATE=1 starts the installed version without updating it. ALPHATAB_PORT serves on
// another port; the browser keeps settings and folder access per port. The checkout, its state and
// the log live next to this file. Updates discard changes inside the checkout, so do not edit it.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const REPOSITORY = 'https://github.com/javiesparza/alphaTab.git';
const LAUNCHER_ID = 'alphatab-desktop-launcher';
const PORT = Number(process.env.ALPHATAB_PORT) || 5187;
const PLAYER_URL = `http://127.0.0.1:${PORT}/demos/control/`;
const STATUS_URL = `http://127.0.0.1:${PORT}/__alphatab_launcher`;
const NETWORK_TIMEOUT_MS = 2 * 60 * 1000;
const SETUP_TIMEOUT_MS = 15 * 60 * 1000;
// Longer than an update and installation can take: an older lock was left behind by a crash.
const LOCK_EXPIRY_MS = 45 * 60 * 1000;
const UPDATE_INTERVAL_MS = (Number(process.env.ALPHATAB_UPDATE_INTERVAL_SECONDS) || 600) * 1000;

const script = fileURLToPath(import.meta.url);
const home = path.dirname(script);
const checkout = path.join(home, 'app');
const files = {
    state: path.join(home, 'state.json'),
    server: path.join(home, 'server.json'),
    lock: path.join(home, 'launcher.lock'),
    log: path.join(home, 'launcher.log'),
    openRequest: path.join(home, 'open.request')
};
const env = childEnvironment();
const execFileAsync = promisify(execFile);
// `serve` reports its progress in lines the Windows tray app reads.
let protocol = false;
// Background servers of the macOS and Linux apps have no window and notify the user instead.
let notifications = false;
let availableUpdate = null;

/** The environment of git and npm: no credential prompts or notices, and this launcher's Node.js first. */
function childEnvironment() {
    const result = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        NO_COLOR: '1',
        npm_config_update_notifier: 'false'
    };
    const key = Object.keys(result).find(name => name.toUpperCase() === 'PATH') ?? 'PATH';
    const paths = [path.dirname(process.execPath)];
    // Apps opened in the macOS Finder do not get the shell's path, where Homebrew installs git.
    if (process.platform === 'darwin') {
        paths.push('/opt/homebrew/bin', '/usr/local/bin');
    }
    paths.push(...(result[key] ?? '').split(path.delimiter));
    result[key] = [...new Set(paths.filter(Boolean))].join(path.delimiter);
    return result;
}

function report(text) {
    console.log(protocol ? `ALPHATAB_STATUS=${text}` : `alphaTab: ${text}`);
}

function readJson(file) {
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

function writeJson(file, value) {
    writeFileSync(file, `${JSON.stringify(value, null, 4)}\n`, { mode: 0o600 });
}

function run(command, args, { cwd = checkout, timeout = SETUP_TIMEOUT_MS, echo = false } = {}) {
    const result = spawnSync(command, args, {
        cwd,
        env,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout,
        windowsHide: true
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
    const name = command === process.execPath ? `npm ${args[1]}` : `${command} ${args[0]}`;
    if (result.error?.code === 'ETIMEDOUT') {
        throw new Error(`${name} took too long.`);
    }
    if (result.signal) {
        // Stopping a starting launcher also ends its git and npm processes.
        throw Object.assign(new Error(`${name} was stopped.`), { stopped: true });
    }
    if (result.error || result.status !== 0) {
        if (output) {
            console.log(output);
        }
        throw new Error(`${name} failed: ${result.error?.message ?? `exit code ${result.status}`}.`);
    }
    if (echo && output) {
        console.log(output);
    }
    return (result.stdout ?? '').trim();
}

function git(args, options) {
    return run('git', args, options);
}

function npm(args, { echo = true } = {}) {
    const bin = path.dirname(process.execPath);
    const cli = [
        path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
    ].find(candidate => existsSync(candidate));
    if (!cli) {
        throw new Error(`npm was not found next to ${process.execPath}. Run the installer again.`);
    }
    return run(process.execPath, [cli, ...args], { echo });
}

/** The default branch of the GitHub repository and its latest commit, from `git ls-remote --symref`. */
function parseRemoteHead(output) {
    const branch = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(output)?.[1];
    const commit = /^([0-9a-f]{40})\s+HEAD$/m.exec(output)?.[1];
    return branch && commit ? { branch, commit } : null;
}

function resetTo(state, commit) {
    // Survives an interrupted reset: the next start finishes it.
    state.checkout = commit;
    writeJson(files.state, state);
    git(['reset', '--hard', commit], { echo: true });
    delete state.checkout;
    writeJson(files.state, state);
}

/** Removes the lock files of git commands that were killed; nothing else uses the checkout. */
function clearGitLocks() {
    const gitDir = path.join(checkout, '.git');
    const clear = (dir, recursive) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory() && recursive) {
                clear(file, true);
            } else if (entry.isFile() && entry.name.endsWith('.lock')) {
                console.log(`Removing ${file}, left behind by an interrupted git command.`);
                rmSync(file, { force: true });
            }
        }
    };
    clear(gitDir, false);
    clear(path.join(gitDir, 'refs'), true);
}

/** Whether the checkout has a commit; an interrupted download has none. */
function hasCommit() {
    if (!existsSync(path.join(checkout, '.git'))) {
        return false;
    }
    try {
        git(['rev-parse', '--verify', '-q', 'HEAD']);
        return true;
    } catch (error) {
        if (error.stopped) {
            throw error;
        }
        return false;
    }
}

/** Brings the checkout to the latest commit of the default branch, if GitHub is reachable. */
function update(state) {
    let remote = null;
    if (process.env.ALPHATAB_SKIP_UPDATE === '1') {
        console.log('Starting the installed version without updating it (ALPHATAB_SKIP_UPDATE=1).');
    } else {
        report('checking for updates');
        try {
            const output = git(['ls-remote', '--symref', REPOSITORY, 'HEAD'], { cwd: home, timeout: NETWORK_TIMEOUT_MS });
            remote = parseRemoteHead(output);
        } catch (error) {
            if (error.stopped) {
                throw error;
            }
            console.log(`GitHub is not reachable, starting the installed version. ${error.message}`);
        }
    }

    clearGitLocks();
    if (state.cloning || !hasCommit()) {
        if (!remote) {
            throw new Error('The first start downloads alphaTab from GitHub and needs an internet connection.');
        }
        report('downloading alphaTab');
        notify('Downloading alphaTab. The player opens when it is ready.');
        // Marks the download, so that the next start downloads again if this one is interrupted.
        state.cloning = true;
        writeJson(files.state, state);
        rmSync(checkout, { recursive: true, force: true });
        git(['clone', '--depth', '1', '--branch', remote.branch, REPOSITORY, checkout], { cwd: home, echo: true });
        delete state.cloning;
        delete state.checkout;
        writeJson(files.state, state);
        return;
    }
    if (state.checkout) {
        report('updating alphaTab');
        try {
            resetTo(state, state.checkout);
        } catch (error) {
            if (error.stopped) {
                throw error;
            }
            delete state.checkout;
            writeJson(files.state, state);
            console.log(`The interrupted update could not be finished. ${error.message}`);
        }
    }
    if (!remote || remote.commit === git(['rev-parse', 'HEAD'])) {
        return;
    }
    report('updating alphaTab');
    try {
        git(['fetch', '--depth', '1', REPOSITORY, `refs/heads/${remote.branch}`], { timeout: NETWORK_TIMEOUT_MS });
    } catch (error) {
        if (error.stopped) {
            throw error;
        }
        console.log(`The update could not be downloaded, starting the installed version. ${error.message}`);
        return;
    }
    resetTo(state, git(['rev-parse', 'FETCH_HEAD']));
}

/** Installs the dependencies and generates the sources the checkout needs; returns its commit. */
function prepare(state) {
    const commit = git(['rev-parse', 'HEAD']);
    const lock = createHash('sha256')
        .update(readFileSync(path.join(checkout, 'package-lock.json')))
        .digest('hex');
    if (state.lock !== lock || !existsSync(path.join(checkout, 'node_modules', 'vite', 'package.json'))) {
        report('installing dependencies');
        notify('Installing an alphaTab update. The player opens when it is ready.');
        npm(['ci', '--no-audit', '--no-fund', '--loglevel=error']);
        state.lock = lock;
        writeJson(files.state, state);
    }
    const versionInfo = path.join(checkout, 'packages', 'alphatab', 'src', 'generated', 'VersionInfo.ts');
    if (state.generated !== commit || !existsSync(versionInfo)) {
        report('preparing alphaTab');
        // Its output lists every generated file; it is shown only if the generation fails.
        npm(['run', 'generate-typescript', '--silent'], { echo: false });
        state.generated = commit;
        writeJson(files.state, state);
    }
    return commit;
}

function isAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === 'EPERM';
    }
}

/** The process that updates and starts alphaTab right now, or null. */
function lockOwner() {
    try {
        const owner = Number(readFileSync(files.lock, 'utf8'));
        const age = Date.now() - statSync(files.lock).mtimeMs;
        return age < LOCK_EXPIRY_MS && isAlive(owner) ? owner : null;
    } catch {
        return null;
    }
}

/** Takes the lock that lets one launcher at a time update and start alphaTab; null if it is taken. */
function acquireLock() {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            writeFileSync(files.lock, String(process.pid), { flag: 'wx' });
            let held = true;
            return () => {
                if (held) {
                    held = false;
                    rmSync(files.lock, { force: true });
                }
            };
        } catch (error) {
            if (error.code !== 'EEXIST') {
                throw error;
            }
            if (lockOwner() !== null) {
                return null;
            }
            // Left behind by a launcher that crashed.
            rmSync(files.lock, { force: true });
        }
    }
    return null;
}

/** The status of the running launcher, or null if alphaTab is not serving. */
async function health() {
    try {
        const response = await fetch(STATUS_URL, { signal: AbortSignal.timeout(3000) });
        const body = response.ok ? await response.json() : null;
        return body?.launcher === LAUNCHER_ID ? body : null;
    } catch {
        return null;
    }
}

function portInUse() {
    return new Promise(resolve => {
        const socket = net.connect({ host: '127.0.0.1', port: PORT });
        socket.setTimeout(2000);
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.once('timeout', () => {
            socket.destroy();
            resolve(false);
        });
        socket.once('error', () => resolve(false));
    });
}

function openBrowser() {
    const [command, args] =
        process.platform === 'darwin'
            ? ['open', [PLAYER_URL]]
            : process.platform === 'win32'
              ? ['explorer.exe', [PLAYER_URL]]
              : ['xdg-open', [PLAYER_URL]];
    const child = spawn(command, args, { env, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', error => console.log(`The browser could not be opened (${error.message}). Open ${PLAYER_URL}`));
    child.unref();
}

function notify(message) {
    if (!notifications || process.platform === 'win32') {
        return;
    }
    const appleText = text => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const [command, args] =
        process.platform === 'darwin'
            ? ['osascript', ['-e', `display notification ${appleText(message)} with title "alphaTab"`]]
            : ['notify-send', ['--app-name=alphaTab', 'alphaTab', message]];
    const child = spawn(command, args, { env, detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
}

async function startServer(commit, token, stop) {
    const root = path.join(checkout, 'packages', 'playground');
    process.chdir(root);
    // A notice about a future Vite default that would fill every log.
    process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING ??= 'true';
    const require = createRequire(path.join(checkout, 'package.json'));
    const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
    const server = await createServer({
        root,
        configFile: path.join(root, 'vite.config.ts'),
        // Also enables the Control demo's opt-in Songsterr import.
        mode: 'songsterr-import',
        server: { host: '127.0.0.1', port: PORT, strictPort: true, open: false },
        plugins: [
            {
                name: 'alphatab-desktop-launcher',
                configureServer(vite) {
                    vite.middlewares.use('/__alphatab_launcher', (request, response) => {
                        response.setHeader('Cache-Control', 'no-store');
                        if (request.url === '/stop') {
                            const allowed =
                                request.method === 'POST' && request.headers['x-alphatab-launcher'] === token;
                            response.statusCode = allowed ? 202 : 403;
                            response.end();
                            if (allowed) {
                                stop();
                            }
                            return;
                        }
                        response.setHeader('Content-Type', 'application/json');
                        response.end(
                            JSON.stringify({
                                launcher: LAUNCHER_ID,
                                commit,
                                update: availableUpdate,
                                url: PLAYER_URL,
                                pid: process.pid
                            })
                        );
                    });
                }
            }
        ]
    });
    try {
        await server.listen();
    } catch (error) {
        await server.close();
        throw error;
    }
    return server;
}

/** Announces when the default branch on GitHub moves past the commit being served. */
function watchForUpdates(commit) {
    let latest = commit;
    setInterval(async () => {
        try {
            const { stdout } = await execFileAsync('git', ['ls-remote', '--symref', REPOSITORY, 'HEAD'], {
                cwd: home,
                env,
                timeout: NETWORK_TIMEOUT_MS,
                windowsHide: true
            });
            const remote = parseRemoteHead(stdout);
            if (!remote || remote.commit === latest) {
                return;
            }
            latest = remote.commit;
            availableUpdate = remote.commit === commit ? null : remote.commit;
            if (availableUpdate) {
                const version = availableUpdate.slice(0, 7);
                console.log(`ALPHATAB_UPDATE=${version}`);
                notify(
                    process.platform === 'darwin'
                        ? `Version ${version} is available. Quit alphaTab and open it again to install it.`
                        : `Version ${version} is available. Right-click alphaTab and choose Restart and update.`
                );
            }
        } catch {
            // Offline: look again at the next interval.
        }
    }, UPDATE_INTERVAL_MS).unref();
}

async function serve({ watchStdin, open, background }) {
    protocol = true;
    notifications = background;
    const release = acquireLock();
    if (!release) {
        // Another launcher is updating and starting alphaTab; it opens the player when it is ready.
        if (open) {
            writeFileSync(files.openRequest, '');
        }
        console.log('alphaTab is already starting.');
        return;
    }

    let server;
    let stopping = false;
    const stop = async () => {
        if (stopping) {
            return;
        }
        stopping = true;
        try {
            // Open player pages keep connections alive; do not wait for them for long.
            await Promise.race([server?.close(), delay(5000)]);
        } finally {
            process.exit(0);
        }
    };
    process.on('exit', () => {
        release();
        if (server) {
            rmSync(files.server, { force: true });
        }
    });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    if (watchStdin) {
        // The pipe closes even if the Windows tray app ends unexpectedly.
        process.stdin.on('end', stop);
        process.stdin.resume();
    }

    const token = randomBytes(16).toString('hex');
    let commit;
    try {
        // Never update the checkout under a server that still runs.
        if (await portInUse()) {
            throw new Error(`Port ${PORT} is in use. Is alphaTab already running?`);
        }
        const state = readJson(files.state) ?? {};
        update(state);
        commit = prepare(state);
        report('starting');
        server = await startServer(commit, token, stop);
    } catch (error) {
        if (!error.stopped) {
            notify(`alphaTab could not start: ${error.message} Details are in ${files.log}`);
        }
        throw error;
    }
    // From now on the port keeps a second server from starting.
    release();
    writeJson(files.server, { pid: process.pid, url: PLAYER_URL, commit, token });
    console.log(`ALPHATAB_VERSION=${commit.slice(0, 7)}`);
    console.log(`ALPHATAB_READY=${PLAYER_URL}`);
    if (open || existsSync(files.openRequest)) {
        rmSync(files.openRequest, { force: true });
        openBrowser();
    }
    watchForUpdates(commit);
}

async function start({ open }) {
    if (await health()) {
        if (open) {
            openBrowser();
        }
        console.log(`alphaTab is running at ${PLAYER_URL}`);
        return;
    }
    if (lockOwner() !== null) {
        // Another launcher is updating and starting alphaTab; it opens the player when it is ready.
        if (open) {
            writeFileSync(files.openRequest, '');
        }
        console.log('alphaTab is starting.');
        return;
    }
    try {
        if (statSync(files.log).size > 1024 * 1024) {
            renameSync(files.log, `${files.log}.old`);
        }
    } catch {
        // No log yet.
    }
    const log = openSync(files.log, 'a');
    try {
        const args = [script, 'serve', '--background', ...(open ? ['--open'] : [])];
        spawn(process.execPath, args, {
            cwd: home,
            env,
            detached: true,
            stdio: ['ignore', log, log],
            windowsHide: true
        }).unref();
    } finally {
        closeSync(log);
    }
    console.log(`Starting alphaTab in the background. The log is ${files.log}`);
}

function signal(pid, name) {
    // A background server leads its own process group, which includes git and npm.
    if (process.platform !== 'win32') {
        try {
            process.kill(-pid, name);
            return;
        } catch {
            // Not a group leader.
        }
    }
    try {
        process.kill(pid, name);
    } catch {
        // Already gone.
    }
}

async function exited(pid, timeout) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(200)) {
        if (!isAlive(pid)) {
            return true;
        }
    }
    return !isAlive(pid);
}

async function stop() {
    const running = await health();
    const pid = running?.pid ?? lockOwner();
    if (!pid) {
        rmSync(files.server, { force: true });
        console.log('alphaTab is not running.');
        return;
    }
    const server = readJson(files.server);
    let asked = false;
    if (running && server?.pid === running.pid && server.token) {
        try {
            const response = await fetch(`${STATUS_URL}/stop`, {
                method: 'POST',
                headers: { 'x-alphatab-launcher': server.token },
                signal: AbortSignal.timeout(5000)
            });
            asked = response.status === 202;
        } catch {
            // Falls back to a signal.
        }
    }
    if (!asked) {
        signal(pid, 'SIGTERM');
    }
    if (!(await exited(pid, 15000))) {
        signal(pid, 'SIGKILL');
        await exited(pid, 5000);
    }
    rmSync(files.server, { force: true });
    console.log('alphaTab stopped.');
}

async function status() {
    const running = await health();
    if (running) {
        console.log(`alphaTab ${running.commit.slice(0, 7)} is running at ${running.url} (process ${running.pid}).`);
        if (running.update) {
            console.log(`Version ${running.update.slice(0, 7)} is available; restart alphaTab to install it.`);
        }
        return 0;
    }
    const owner = lockOwner();
    if (owner !== null) {
        console.log(`alphaTab is starting (process ${owner}).`);
        return 0;
    }
    console.log('alphaTab is not running.');
    return 1;
}

async function prepareOnly() {
    if (await health()) {
        throw new Error('alphaTab is running. Stop it first.');
    }
    const release = acquireLock();
    if (!release) {
        throw new Error('alphaTab is starting right now. Try again when it is ready.');
    }
    try {
        const state = readJson(files.state) ?? {};
        update(state);
        const commit = prepare(state);
        console.log(`alphaTab ${commit.slice(0, 7)} is installed.`);
    } finally {
        release();
    }
}

const [command = 'status', ...options] = process.argv.slice(2);
try {
    switch (command) {
        case 'prepare':
            await prepareOnly();
            break;
        case 'serve':
            await serve({
                watchStdin: options.includes('--stdin'),
                open: options.includes('--open'),
                background: options.includes('--background')
            });
            break;
        case 'start':
            await start({ open: options.includes('--open') });
            break;
        case 'stop':
            await stop();
            break;
        case 'restart':
            await stop();
            await start({ open: options.includes('--open') });
            break;
        case 'status':
            process.exitCode = await status();
            break;
        default:
            throw new Error(`Unknown command "${command}". Use start, stop, restart, status, prepare or serve.`);
    }
} catch (error) {
    if (command === 'serve') {
        console.error('Unable to start the alphaTab player:', error);
    } else {
        console.error(`alphaTab: ${error.message}`);
    }
    process.exit(1);
}
