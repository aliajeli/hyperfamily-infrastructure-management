'use strict';
/**
 * A mock switch with a real `enable` step.
 *
 * Reported: the switch has an admin account and, as on every Cisco, `enable`
 * asks for a password before the session reaches privileged mode. Reading ports
 * and changing them both need that mode, so a session that stays at `Switch>` is
 * authenticated and still cannot do anything.
 *
 * This fixture reproduces the whole sequence over a shell that does *not* allow
 * exec (the reported device), so a test can prove the enable step is performed
 * exactly once rather than assumed:
 *
 *   Switch> enable
 *   Password: ******
 *   Switch#
 */
const { createRequire } = require('node:module');
const { generateKeyPairSync } = require('node:crypto');

const requireHere = createRequire(__filename);
const ssh2 = requireHere('ssh2');

const PASSWORD = 'switch-pass';
const ENABLE_SECRET = 'enable-secret';

function startEnableSwitch(options = {}) {
  const hostKey = options.hostKeyPem
    ? options.hostKeyPem
    : generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
        publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
      }).privateKey;

  const state = {
    /** Every line the client sent, in order, for asserting the sequence. */
    input: [],
    privileged: false,
    enableAttempts: 0,
    /** Set when the wrong enable secret was supplied. */
    rejectedEnable: false,
    /** Configuration the client wrote, so a change can be proved to have landed. */
    configMode: false,
    configInterface: null,
    descriptions: {},
    adminStatus: {},
    /** VLANs as the device holds them: id -> { name, ports }. */
    vlans: new Map([
      [10, { name: 'Floor one', ports: ['Gi1/0/1', 'Gi1/0/2'] }],
      [20, { name: 'Printers', ports: ['Gi1/0/3'] }],
    ]),
    configVlan: null,
  };

  const banner =
    options.banner ??
    'Cisco IOS Software, C2960S Software (C2960S-UNIVERSALK9-M), Version 15.0(2)SE11\r\n';

  // The table is rendered from mutable state so a configuration change shows up on
  // the next read, exactly as it does on a real switch. Without that, a change could
  // not be verified by reading the port back.
  const ports = [
    { port: 'Gi1/0/1', name: 'uplink-core', status: 'connected', vlan: '10', duplex: 'a-full', speed: 'a-1000' },
    { port: 'Gi1/0/2', name: '', status: 'notconnect', vlan: '10', duplex: 'auto', speed: 'auto' },
    { port: 'Gi1/0/3', name: 'printer', status: 'connected', vlan: '20', duplex: 'a-full', speed: 'a-1000' },
    { port: 'Gi1/0/4', name: '', status: 'disabled', vlan: '10', duplex: 'auto', speed: 'auto' },
  ];
  // Room to grow, so a fixture can reproduce a full switch (the reported one has
  // 24 ports) without rewriting the table above.
  for (let index = 5; index <= (options.portCount ?? 4); index += 1) {
    ports.push({ port: `Gi1/0/${index}`, name: '', status: 'notconnect', vlan: '1', duplex: 'auto', speed: 'auto' });
  }

  const vlanTable = () =>
    [
      'VLAN Name                             Status    Ports',
      '---- -------------------------------- --------- -------------------------------',
      ...[...state.vlans.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([id, row]) => `${String(id).padEnd(5)}${row.name.padEnd(33)}active    ${row.ports.join(', ')}`),
    ].join('\r\n');

  const portTable = () =>
    [
      'Port      Name               Status       Vlan       Duplex  Speed Type',
      ...ports.map(
        (row) =>
          `${row.port.padEnd(10)}${row.name.padEnd(19)}${row.status.padEnd(13)}${row.vlan.padEnd(11)}` +
          `${row.duplex.padEnd(8)}${row.speed.padEnd(6)}10/100/1000BaseTX`,
      ),
    ].join('\r\n');

  const prompt = () => (state.privileged ? 'CoreSwitch# ' : 'CoreSwitch> ');

  /** Page size, when the fixture should behave like a switch whose pager is on. */
  state.pagerLines = options.pagerLines ?? 0;

  const answer = (line) => {
    const command = line.trim();
    if (!command) return '';
    // Privileged mode is required for everything worth doing, exactly as on a
    // real IOS: at `Switch>` even `show` is refused.
    if (!state.privileged) {
      if (command === 'enable') return 'Password: ';
      return "% Invalid input detected at '^' marker.";
    }
    if (command === 'show version' || command === 'show version | include Version') return banner.trim();
    if (command === 'show interfaces status') {
      /**
       * Paging, as a real switch does it when `terminal length 0` never arrived:
       * one screen, then `--More--` and nothing else until a key is pressed. The
       * old reader waited for a prompt that could not come and returned whatever
       * had arrived, which on a 48-port table is a header and no rows.
       *
       * The rows are split rather than repeated, so a reader that ignores the
       * pager genuinely loses the rest of the table — which is the reported bug.
       */
      if (state.pagerLines) {
        const lines = portTable().split('\r\n');
        const screen = Math.max(1, Number(state.pagerLines) - 1);
        state.paging = true;
        state.pendingRows = lines.slice(screen);
        return lines.slice(0, screen).join('\r\n') + '\r\n --More-- ';
      }
      return portTable();
    }
    if (command.startsWith('show interfaces status | include')) {
      const name = command.split('include')[1].trim();
      const row = portTable()
        .split('\r\n')
        .find((candidate) => candidate.startsWith(name));
      return row ?? '';
    }
    if (command === 'show mac address-table') {
      // One row per learned address, with a repeated address on two ports and a
      // static self entry, because those are the shapes that break a naive reader.
      const rows = state.macRows ?? [
        '   1    001b.2f3a.4c5d    DYNAMIC     Gi1/0/1',
        '   1    001b.2f3a.4c5e    DYNAMIC     Gi1/0/1, Gi1/0/2',
        '  10    001b.2f3a.4c5f    STATIC      Gi1/0/3',
        'All    0100.0ccc.cccc    STATIC      CPU',
      ];
      return [
        '          Mac Address Table',
        '-------------------------------------------',
        '',
        'Vlan    Mac Address       Type        Ports',
        '----    -----------       --------    -----',
        ...rows,
        `Total Mac Addresses for this criterion: ${rows.length}`,
      ].join('\r\n');
    }
    if (command === 'show vlan brief') return vlanTable();
    if (command === 'terminal length 0') return '';
    if (command === 'configure terminal') {
      state.configMode = true;
      state.exitedOnce = false;
      return 'Enter configuration commands, one per line.  End with CNTL/Z.';
    }
    if (command === 'end') {
      state.configMode = false;
      state.exitedOnce = false;
      state.configVlan = null;
      return '';
    }
    if (command === 'exit') {
      // Two exits leave interface configuration and then global configuration.
      state.configVlan = null;
      state.configInterface = null;
      if (state.configMode && !state.exitedOnce) state.exitedOnce = true;
      else state.configMode = false;
      return '';
    }
    const vlanMatch = command.match(/^(?:no )?vlan (\d+)$/);
    if (vlanMatch) {
      const id = Number(vlanMatch[1]);
      if (command.startsWith('no ')) {
        state.vlans.delete(id);
        return '';
      }
      if (!state.vlans.has(id)) state.vlans.set(id, { name: `VLAN${String(id).padStart(4, '0')}`, ports: [] });
      state.configVlan = id;
      return '';
    }
    if (command.startsWith('name ') && state.configVlan !== null) {
      const row = state.vlans.get(state.configVlan);
      if (row) row.name = command.slice('name '.length).trim();
      return '';
    }
    if (command.startsWith('interface ')) {
      state.configInterface = command.slice('interface '.length).trim();
      return '';
    }
    if (command.startsWith('description ') || command === 'no description') {
      const name = command === 'no description' ? '' : command.slice('description '.length).trim();
      state.descriptions[state.configInterface ?? ''] = name;
      const row = ports.find((entry) => entry.port === state.configInterface);
      if (row) row.name = name;
      return '';
    }
    if (command === 'shutdown' || command === 'no shutdown') {
      const status = command === 'shutdown' ? 'disabled' : 'notconnect';
      state.adminStatus[state.configInterface ?? ''] = status;
      const row = ports.find((entry) => entry.port === state.configInterface);
      if (row) row.status = status;
      return '';
    }
    if (command === 'show running-config') return 'version 15.0\r\nhostname CoreSwitch\r\n!';
    return "% Invalid input detected at '^' marker.";
  };

  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (context) => {
      if (context.method === 'password' && context.password === PASSWORD) return context.accept();
      if (context.method === 'keyboard-interactive') return context.accept();
      return context.reject(['password']);
    });
    client.on('error', () => {});
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => acceptPty && acceptPty());
        session.on('window-change', (acceptWindow) => acceptWindow && acceptWindow());
        // By default there is no exec handler at all: a channel request is simply
        // refused, which is what the reported device does. A fixture can opt into a
        // broken exec channel that opens, prints nothing and closes immediately.
        if (options.brokenExec) {
          session.on('exec', (acceptExec) => {
            const stream = acceptExec();
            state.execRequests = (state.execRequests ?? 0) + 1;
            stream.write('');
            stream.exit(0);
            stream.end();
          });
        }
        session.on('shell', (acceptShell) => {
          const stream = acceptShell();
          stream.write(banner);
          stream.write(prompt());
          let awaitingPassword = false;
          stream.on('data', (chunk) => {
            for (const raw of chunk.toString('utf8').split(/\r?\n/).filter((entry) => entry.length > 0)) {
              const line = raw.replace(/\r/g, '');
              // A single space is the pager's "next page", so it is not dropped.
              if (line === '') continue;
              state.input.push(line.trim());
              // Echo, as a terminal does. The password is never echoed.
              if (!awaitingPassword) stream.write(line + '\r\n');
              if (awaitingPassword) {
                awaitingPassword = false;
                state.enableAttempts += 1;
                if (line.trim() === (options.enableSecret ?? ENABLE_SECRET)) {
                  state.privileged = true;
                  stream.write('\r\n' + prompt());
                } else {
                  state.rejectedEnable = true;
                  stream.write('\r\n% Bad secrets\r\n\r\n' + prompt());
                }
                continue;
              }
              /**
               * A space at the `--More--` prompt advances the pager: the rest of the
               * table is printed and the prompt comes back. Answered here so the
               * client's space is visible in `state.input` and in the assertions.
               */
              if (state.paging && line.trim() === '') {
                // A space advances to the next page and the prompt comes back.
                state.paging = false;
                state.pagerAnswers = (state.pagerAnswers ?? 0) + 1;
                const rest = (state.pendingRows ?? []).join('\r\n');
                state.pendingRows = [];
                stream.write('\r\n' + rest + '\r\n' + prompt());
                continue;
              }
              if (!state.privileged && line.trim() === 'enable') {
                awaitingPassword = true;
                stream.write(answer('enable'));
                continue;
              }
              const response = answer(line);
              /**
               * A paging device prints a screenful and stops. Sending the prompt
               * anyway would make the pager indistinguishable from a completed
               * command, which is how a truncated read used to look successful.
               */
              stream.write('\r\n' + response + (state.paging ? '' : '\r\n' + prompt()));
            }
          });
          session.on('close', () => stream.end());
        });
      });
    });
  });

  return new Promise((resolve) => {
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        state,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = { startEnableSwitch, ENABLE_SECRET, PASSWORD };
