'use strict';
/**
 * A tiny SSH server that answers terminal commands with recorded text.
 *
 * There is no switch in this sandbox, so every SSH path in the Switch Manager is
 * exercised against this instead. It speaks the real protocol (ssh2's server
 * side) and implements the subset a network CLI needs: password and
 * keyboard-interactive authentication, `exec`, an interactive `shell`, and the
 * file transfer the recorder uses. It deliberately keeps the one behaviour that
 * makes a fake dangerous — the exact output it returns is a recording, and the
 * tests assert on it verbatim.
 */
const { createRequire } = require('node:module');
const { generateKeyPairSync, createHash } = require('node:crypto');
const require2 = createRequire(__filename);
const ssh2 = require2('ssh2');

const { Server, utils } = ssh2;

/**
 * @param {object} options
 * @param {string} options.password
 * @param {Record<string,string>} options.responses command -> output
 * @param {(command: string, session: object) => void} [options.onCommand]
 */
function startMockSwitch(options) {
  const hostKey = options.hostKeyPem
    ? options.hostKeyPem
    : generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
        publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
      }).privateKey;

  /** @type {{commands: string[], shellInput: string[], uploads: {name: string, content: string}[], authAttempts: number}} */
  const state = { commands: [], shellInput: [], uploads: [], authAttempts: 0, opens: [] };
  let privilegeLevel = Number(options.privilegeLevel ?? 15);
  state.privilegeLevel = privilegeLevel;

  /**
   * Where the shell's prompt sits.
   *
   * A device that lands the account in privileged mode is reported by its prompt,
   * and that is the only signal the privileged-mode step trusts. A mock that always
   * prints `switch>` cannot reach privileged mode at all, so a change against it
   * fails for the right reason ("no privileged mode") but proves nothing about a
   * change that should work. `shellPrompt` is therefore explicit, and `exec` remains
   * the transport for the commands themselves — the same split a real exec-mode
   * switch has.
   */
  const shellPrompt = options.shellPrompt ?? 'switch> ';
  /**
   * The prompt of an unprivileged shell, when the mock can be asked for privilege.
   *
   * `enableSecret` turns the shell into a CLI that says `switch>`, answers `en` with
   * `Password:`, and only accepts the secret before moving to `switch#`. Without it the mock
   * stays what it always was — a shell whose prompt never changes — so no existing test moves.
   */
  const userPrompt = options.userPrompt ?? 'switch> ';
  const privilegedPrompt = options.privilegedPrompt ?? 'switch# ';
  const enableSecret = options.enableSecret ?? '';
  let currentPrompt = shellPrompt;

  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (context) => {
      state.authAttempts += 1;
      if (context.method === 'password' && context.password === options.password) {
        context.accept();
        return;
      }
      if (context.method === 'keyboard-interactive') {
        // The challenge/response flow some switches use even for a password:
        // one prompt, answered with the same password.
        context.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
          if (Array.isArray(answers) && answers[0] === options.password) context.accept();
          else context.reject(['password', 'keyboard-interactive']);
        });
        return;
      }
      context.reject(['password', 'keyboard-interactive']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => acceptPty && acceptPty());
        session.on('window-change', (acceptWindow) => acceptWindow && acceptWindow());
        session.on('shell', (acceptShell) => {
          const stream = acceptShell();
          stream.write(options.banner ?? '');
          currentPrompt = shellPrompt;
          if (!options.promptOnNudge) stream.write(currentPrompt);
          /** The privileged-mode handshake, only when the mock was asked to have one. */
          let waitingForEnableSecret = false;
          stream.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            state.shellInput.push(text);
            // Echo, then answer a line with the configured response.
            stream.write(text);
            for (const line of text.split(/\r?\n/).map((entry) => entry.trim())) {
              if (!line) {
                if (options.promptOnNudge) stream.write('\r\n' + currentPrompt);
                continue;
              }
              /**
               * `en` and its secret, exactly as a switch asks for them.
               *
               * The secret is never echoed (a real CLI does not echo a password prompt's answer),
               * and the only thing that changes the prompt is the right secret — which is what
               * makes `switch#` evidence that the enable step really happened.
               */
              if (enableSecret && waitingForEnableSecret) {
                waitingForEnableSecret = false;
                if (line === enableSecret) {
                  privilegeLevel = 15;
                  state.privilegeLevel = privilegeLevel;
                  currentPrompt = privilegedPrompt;
                  stream.write('\r\n' + currentPrompt);
                } else {
                  stream.write('\r\n% Bad secrets\r\n' + userPrompt);
                }
                continue;
              }
              if (enableSecret && (line === 'en' || line === 'enable')) {
                waitingForEnableSecret = true;
                state.enableAsked = true;
                stream.write('\r\nPassword: ');
                continue;
              }
              // The shell answers from the same table as exec, so a device whose
              // only transport is a shell still returns the recorded output.
              const response = line === 'show privilege'
                ? `Current privilege level is ${privilegeLevel}`
                : options.responses[line] ?? options.shellFallback ?? `% Invalid input detected at '^' marker.\r\n`;
              stream.write('\r\n' + response + '\r\n' + currentPrompt);
            }
          });
          session.on('close', () => stream.end());
        });
        session.on('exec', (acceptExec, rejectExec, info) => {
          const command = String(info.command || '').trim();
          // Some network firmware implements only an interactive shell and refuses
          // the exec channel outright. `execUnsupported` reproduces that device.
          if (options.execUnsupported) {
            rejectExec?.();
            return;
          }
          state.commands.push(command);
          options.onCommand?.(command, state);
          if (options.failCommands && options.failCommands.includes(command)) {
            rejectExec?.();
            return;
          }
          const stream = acceptExec();
          const response = options.responses[command];
          if (response === undefined) {
            stream.write('% Invalid input detected at \'^\' marker.\n');
            stream.exit(1);
            stream.end();
            return;
          }
          stream.write(response.endsWith('\n') ? response : response + '\n');
          stream.exit(0);
          stream.end();
        });
        session.on('sftp', (acceptSftp, rejectSftp) => {
          // A device without an SFTP subsystem fails the channel request; it does
          // not go silent, and a client that hangs cannot tell the difference.
          if (options.disableSftp) return rejectSftp();
          const sftp = acceptSftp();
          // A file the server will hand out, if the test asked for one.
          const served = options.servedFiles ?? {};
          let nextHandle = 1;
          const opened = new Map();
          const handleFor = (name) => {
            const handle = Buffer.alloc(4);
            handle.writeUInt32BE(nextHandle, 0);
            nextHandle += 1;
            opened.set(handle.readUInt32BE(0), { name, buffer: Buffer.from(served[name] ?? '', 'utf8'), sent: false });
            return handle;
          };
          const attrs = (buffer) => ({ mode: 0o644, uid: 0, gid: 0, size: buffer.length, atime: 0, mtime: 0 });

          sftp.on('REALPATH', (reqid, path) => {
            sftp.name(reqid, [{ filename: path, longname: path, attrs: attrs(Buffer.alloc(0)) }]);
          });
          sftp.on('OPEN', (reqid, filename) => {
            state.opens.push(filename);
            if (!(filename in served)) {
              sftp.status(reqid, 2); // SSH_FX_NO_SUCH_FILE
              return;
            }
            sftp.handle(reqid, handleFor(filename));
          });
          sftp.on('READ', (reqid, handle, offset, length) => {
            const record = opened.get(handle.readUInt32BE(0));
            if (!record) {
              sftp.status(reqid, 4);
              return;
            }
            if (offset >= record.buffer.length) {
              sftp.status(reqid, 1); // end of file
              return;
            }
            sftp.data(reqid, record.buffer.subarray(offset, offset + Number(length)));
          });
          sftp.on('CLOSE', (reqid) => sftp.status(reqid, 0));
          sftp.on('FSTAT', (reqid, handle) => {
            const record = opened.get(handle.readUInt32BE(0));
            sftp.attrs(reqid, record ? attrs(record.buffer) : { mode: 0o644, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 });
          });
          sftp.on('STAT', (reqid, path) => {
            if (path in served) sftp.attrs(reqid, attrs(Buffer.from(served[path], 'utf8')));
            else sftp.status(reqid, 2);
          });
        });
      });
    });
    client.on('error', () => {
      // A rejected connection is expected in the negative tests.
    });
  });

  return new Promise((resolve) => {
    // Port 0 asks the OS for a free port, which is what the tests want; a fixed
    // port is only used when a running console needs a stable device address.
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: address.port,
        host: '127.0.0.1',
        state,
        hostKeyPem: hostKey,
        /** The key as ssh2 reports it, which is what a client pins. */
        hostKeyBase64: utils.parseKey(hostKey).getPublicSSH().toString('base64'),
        close: () => new Promise((done) => server.close(done)),
        fingerprintSha256: createHash('sha256').update(utils.parseKey(hostKey).getPublicSSH()).digest('base64'),
      });
    });
  });
}

module.exports = { startMockSwitch };
