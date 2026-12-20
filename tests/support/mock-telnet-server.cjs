'use strict';
/**
 * A mock switch that answers only on telnet.
 *
 * Reported requirement: there are switches in the field — older IOS images, and
 * anything behind a serial-to-Ethernet converter — that never answer on 22 and do
 * answer on 23. This fixture is a real telnet server (IAC negotiation, `Username:`,
 * `Password:`, `Switch>` and `Switch#`) so the client is proven against the wire
 * format rather than against a stub that was written to match the client.
 *
 * Optional enable step: with `enableSecret` set, `enable` asks for it and only a
 * correct answer moves the prompt from `>` to `#`. Everything except `enable`,
 * `exit` and the read-only `show` commands is refused until then, which is exactly
 * the behaviour that made a change fail with `% Invalid input` on a real device.
 */
const net = require('node:net');

const IAC = 255;
const DO = 253;
const WILL = 251;

function startTelnetSwitch(options = {}) {
  const username = options.username ?? 'admin';
  const password = options.password ?? 'switch-pass';
  const enableSecret = options.enableSecret ?? '';
  const initialPrivilegeLevel = Number(options.initialPrivilegeLevel ?? 1);
  /** A device with the echo option off does not repeat what the client typed. */
  const echo = options.echo !== false;
  /**
   * A vty with line editing echoes every keystroke the moment it arrives — the line is
   * on screen before Enter is pressed. Reported: a client that judged "am I at a prompt?"
   * off the screen tail could type exactly one character after an automatic login, because
   * this device's echo of that character (`Switch#a`) broke the match and the following
   * keystrokes were dropped. The default line echo hides that; `charEcho` reproduces the
   * real device.
   */
  const charEcho = options.charEcho === true;
  /**
   * Refuse configuration commands the way a switch with **AAA command authorization**
   * does — reported with a port change whose commands were visibly correct: `Command
   * authorization failed.` for some lines, `% Invalid input detected at '^' marker.`
   * (with the command reprinted under a caret) for others, while `show interfaces
   * status` keeps working. That mix is the device's authorization refusing the account,
   * not a byte sent wrong.
   */
  const refuseConfig = options.refuseConfig === true;
  const state = {
    /** Every complete line the client sent, in order. */
    input: [],
    /**
     * Every raw byte the client sent, in arrival order (latin1, so nothing is lost).
     *
     * `input` shows the lines a parser saw; `wire` shows what actually arrived — the
     * difference is where an invisible byte (a stray escape, a NUL, a backspace) hides
     * when a device rejects a line that looks clean on screen.
     */
    wire: [],
    privileged: false,
    privilegeLevel: initialPrivilegeLevel,
    loggedIn: false,
    /** Set to true when the client answered `enable` with the right secret. */
    enableAttempts: 0,
    descriptions: {},
    adminStatus: {},
  };

  /** Every open connection, so a test can shut the fixture down without leaking. */
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let privileged = false;
    let privilegeLevel = initialPrivilegeLevel;
    let configMode = false;
    let interfaceMode = false;
    /**
     * A vty that uses a **line password** (`line vty 0 4` / `password …` / `login`,
     * with no `login local`) asks for the password *only* — there is no username
     * prompt at all. Reported: this is one of the shapes in the field, and a client
     * that assumes a username prompt sends the username as the password.
     */
    const linePasswordOnly = options.linePasswordOnly === true;
    /**
     * A vty with no login at all (`line vty ... no login`): the device greets with its
     * prompt straight away and every stored credential goes unused. Reported need:
     * Scenario D of the telnet login — the client must recognise a shell it was never
     * asked to authenticate for, and must not wait at a prompt that never comes.
     */
    const noAuth = options.noAuth === true;
    /**
     * A build that counts an empty line at a login prompt as a failed attempt:
     * `% Login invalid`, then the prompt again. Reported need: a client that opens the
     * connection by writing a line of its own used to have that line counted against the
     * stored credentials before any of them were ever sent — the automatic login failed
     * on the client's own opening byte while a hand-typed session walked straight in.
     */
    const rejectEmpty = options.rejectEmpty === true;
    /**
     * A release whose port table is called something the adapter does not list.
     *
     * Reported need: log in by hand, press one button, and have the console collect everything.
     * A read still has to *name* a command, and the honest case where the operator's own typing
     * is the only clue to the right name is a release whose table has a non-IOS name. This
     * option reproduces it, so the "use what the operator typed" path is proven end to end.
     */
    const oddPortTable = options.oddPortTable === true;
    /**
     * A device whose vty asks a TACACS+/RADIUS server before it looks at the local account.
     *
     * Reported with a real configuration: `aaa authentication login telnet group tacacs+
     * local`. When that server cannot be reached the device *waits* — it prints no prompt
     * and no error — and falls back to the local account only after the server's own
     * timeout. A client that gives up sooner calls a working login broken. `authStallMs`
     * reproduces the wait: the prompts arrive, late, in order.
     */
    const authStallMs = Number(options.authStallMs ?? 0);
    /**
     * A device whose failed `enable` restarts the whole login instead of re-asking for the
     * secret: `% Authentication failed`, then `Username:` again. Reported from the field —
     * the console had settled the login by then and never answered that prompt, so the
     * operator was left typing the account by hand into a screen that showed nothing until
     * Enter. This reproduces the restart, so the re-answering is proven against the wire.
     */
    const enableFailRestartsLogin = options.enableFailRestartsLogin === true;
    let awaitingUser = !linePasswordOnly && !noAuth;
    let awaitingPassword = false;
    let awaitingLinePassword = linePasswordOnly;
    let awaitingEnable = false;
    let pending = '';

    // Negotiate like a real device so the client has to filter the option bytes.
    socket.write(Buffer.from([IAC, WILL, 1, IAC, WILL, 3, IAC, DO, 1, IAC, DO, 3]));
    // Real IOS says `User Name:` and some builds print `Login invalid` for a wrong
    // *username* only. `options.prompt` lets a test reproduce either wording.
    const userPrompt = options.userPrompt ?? 'Username: ';
    const greet = () =>
      socket.write(
        noAuth
          ? '\r\nWelcome to the floor switch\r\nSwitch>'
          : linePasswordOnly
            ? '\r\nUser Access Verification\r\n\r\nPassword: '
            : '\r\nUser Access Verification\r\n\r\n' + userPrompt,
      );
    if (authStallMs > 0) setTimeout(greet, authStallMs);
    else greet();

    const prompt = () => socket.write(
      configMode
        ? interfaceMode ? 'Switch(config-if)#' : 'Switch(config)#'
        : privileged || privilegeLevel > 1 ? 'Switch#' : 'Switch>',
    );

    /**
     * A device that only accepts a bare CR.
     *
     * Reported: a password stored correctly is still refused over telnet. One cause is
     * mechanical — an old image or a serial-to-Ethernet box treats `\r\n` as an empty
     * line and never delivers the credential, then prints its prompt again, which a
     * client reads as a rejection. `options.lineEndingOnly` reproduces that: anything
     * but the ending it wants is dropped, exactly as the device drops it.
     */
    const requiredEnding = options.lineEndingOnly ?? '';
    const endingHere = (index) => (pending[index] === '\r' && pending[index + 1] === '\n' ? '\r\n' : pending[index]);

    socket.on('data', (chunk) => {
      state.wire.push(chunk.toString('latin1'));
      // Ignore negotiation replies from the client.
      let text = '';
      for (let index = 0; index < chunk.length; index += 1) {
        const byte = chunk[index];
        if (byte === IAC) {
          index += 2;
          continue;
        }
        text += String.fromCharCode(byte);
      }
      // Line editing: each printable keystroke is echoed as it arrives (the line
      // ending itself is echoed when the line completes, below).
      if (echo && charEcho) {
        for (const character of text) {
          if (character !== '\r' && character !== '\n') socket.write(character);
        }
      }
      pending += text;
      if (requiredEnding) {
        // Drop every line whose ending is not the one this device speaks.
        for (;;) {
          const terminator = pending.search(/\r\n|\n|\r/);
          if (terminator === -1) break;
          const ending = endingHere(terminator);
          const length = ending === '\r\n' ? 2 : 1;
          const candidate = pending.slice(0, terminator).trim();
          pending = pending.slice(terminator + length);
          if (ending !== requiredEnding) continue;
          if (candidate) handle(candidate);
          else if (rejectEmpty && (awaitingUser || awaitingPassword || awaitingEnable || awaitingLinePassword)) {
            socket.write(`\r\n% Login invalid\r\n\r\n${awaitingUser ? userPrompt : 'Password: '}`);
          } else if (!awaitingUser && !awaitingPassword && !awaitingEnable && !awaitingLinePassword) {
            socket.write(`\r\n${privileged ? 'Switch#' : 'Switch>'}`);
          }
        }
        return;
      }
      let newline = pending.search(/\r\n|\n|\r/);
      while (newline !== -1) {
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + (pending[newline] === '\r' && pending[newline + 1] === '\n' ? 2 : 1));
        if (line) dispatch(line);
        // A real CLI answers an empty line by printing its prompt again, which is
        // how a client nudges a screen that is waiting.
        // Only an idle, logged-in CLI answers an empty line with its prompt. A device
        // waiting at `Password:` (login or enable) says nothing, which is exactly what
        // makes the enable step unambiguous. A build that *counts* the empty line
        // (`rejectEmpty`) refuses it in its own words instead.
        else if (rejectEmpty && (awaitingUser || awaitingPassword || awaitingEnable || awaitingLinePassword)) {
          socket.write(`\r\n% Login invalid\r\n\r\n${awaitingUser ? userPrompt : 'Password: '}`);
        } else if (!awaitingUser && !awaitingPassword && !awaitingEnable && !awaitingLinePassword) {
          socket.write(`\r\n${privileged ? 'Switch#' : 'Switch>'}`);
        }
        newline = pending.search(/\r\n|\n|\r/);
      }
    });

    const handle = (line) => {
      state.input.push(line);
      // A telnet server echoes the line it received, which is what makes the echo
      // usable as a delimiter for the answer that follows.
      if (echo) socket.write(charEcho ? '\r\n' : line + '\r\n');
      if (awaitingLinePassword) {
        if (line !== password) {
          socket.write('\r\n% Authentication failed\r\n\r\nPassword: ');
          return;
        }
        awaitingLinePassword = false;
        state.loggedIn = true;
        socket.write('\r\n');
        prompt();
        return;
      }
      if (awaitingUser) {
        if (line !== username) {
          socket.write('\r\n% Login invalid\r\n\r\n' + userPrompt);
          return;
        }
        awaitingUser = false;
        awaitingPassword = true;
        socket.write(`\r\nPassword: `);
        return;
      }
      if (awaitingPassword) {
        if (line !== password) {
          socket.write('\r\n% Login invalid\r\n\r\n' + userPrompt);
          awaitingUser = true;
          awaitingPassword = false;
          return;
        }
        awaitingPassword = false;
        state.loggedIn = true;
        socket.write('\r\n');
        prompt();
        return;
      }
      if (awaitingEnable) {
        state.enableAttempts += 1;
        if (line !== enableSecret) {
          if (enableFailRestartsLogin) {
            // The login starts over: the account is asked for again, from the top.
            awaitingEnable = false;
            awaitingUser = !linePasswordOnly;
            awaitingLinePassword = linePasswordOnly;
            socket.write('\r\n% Authentication failed\r\n\r\n' + (linePasswordOnly ? 'Password: ' : userPrompt));
            return;
          }
          socket.write('\r\n% Bad secrets\r\n');
          socket.write('\r\nPassword: ');
          return;
        }
        awaitingEnable = false;
        privileged = true;
        state.privileged = true;
        privilegeLevel = 15;
        state.privilegeLevel = 15;
        socket.write('\r\n');
        prompt();
        return;
      }
      socket.write('\r\n');
      if (line === 'enable') {
        if (!enableSecret || privileged) {
          privileged = true;
          state.privileged = true;
          privilegeLevel = 15;
          state.privilegeLevel = 15;
          prompt();
          return;
        }
        awaitingEnable = true;
        socket.write('Password: ');
        return;
      }
      if ((line === 'exit' && !configMode) || line === 'logout') {
        socket.write('\r\n');
        socket.end();
        return;
      }
      if (line === 'show privilege') {
        socket.write(`\r\nCurrent privilege level is ${privileged ? 15 : privilegeLevel}\r\n`);
        prompt();
        return;
      }
      if (!privileged && !line.startsWith('show')) {
        socket.write('% Invalid input detected at \'^\' marker.\r\n');
        prompt();
        return;
      }
      /**
       * IOS 12.2 predates `show mac address-table`; it answers that name with
       * `% Invalid input` and only knows the hyphenated form. `options.legacyMacTable`
       * reproduces it, so the client's candidate list is proven against the wire.
       */
      if (oddPortTable && line === 'show interfaces status') {
        socket.write("% Invalid input detected at '^' marker.\r\n");
        prompt();
        return;
      }
      if (oddPortTable && line === 'show port-status') {
        socket.write('\r\nPort      Name               Status       Vlan       Duplex  Speed Type\r\n');
        socket.write('Fa0/1                        connected    10         a-full  a-100 10/100BaseTX\r\n');
        socket.write('Fa0/2                        notconnect   10           auto   auto 10/100BaseTX\r\n');
        prompt();
        return;
      }
      if (options.legacyMacTable && line === 'show mac address-table') {
        socket.write("% Invalid input detected at '^' marker.\r\n");
        prompt();
        return;
      }
      if (options.legacyMacTable && /^show mac-address-table/.test(line)) {
        socket.write('\r\nMac Address Table\r\n-------------------------------------------\r\n');
        socket.write('Vlan    Mac Address       Type        Ports\r\n');
        socket.write('----    -----------       --------    -----\r\n');
        socket.write('  50    001b.2f3a.4c5d    DYNAMIC     Fa0/1\r\n');
        socket.write('  50    001b.2f3a.4c5e    DYNAMIC     Fa0/2\r\n');
        prompt();
        return;
      }
      /**
       * The modern name, on a device that has it.
       *
       * `legacyMacTable` covers the 12.2 box; without it the fixture must still be a switch
       * that learns MACs, otherwise a read over this session collects no forwarding table and
       * the terminal-read test would be asserting the wrong thing.
       */
      if (line === 'show mac address-table') {
        socket.write('          Mac Address Table\r\n-------------------------------------------\r\n');
        socket.write('Vlan    Mac Address       Type        Ports\r\n----    -----------       --------    -----\r\n');
        socket.write('  50    001b.2f3a.4c5d    DYNAMIC     Gi0/1\r\n');
        socket.write('  50    001b.2f3a.4c5e    DYNAMIC     Gi0/2\r\n');
        prompt();
        return;
      }
      if (
        refuseConfig &&
        /^(terminal length 0|configure terminal|interface \S+|no shutdown|end)$/.test(line)
      ) {
        if (line === 'terminal length 0') socket.write('Command authorization failed.');
        else socket.write(`${line}\r\n% Invalid input detected at '^' marker.`);
        prompt();
        return;
      }
      if (line === 'terminal length 0') {
        socket.write('');
        prompt();
        return;
      }
      if (line.startsWith('show version')) {
        socket.write('Cisco IOS Software, C3560 Software (C3560-IPSERVICESK9-M), Version 15.0(2)SE11\r\n');
        socket.write('cisco WS-C3560-48PS (PowerPC405) processor\r\n');
        prompt();
        return;
      }
      if (line.startsWith('show interface status') || line.startsWith('show interfaces status')) {
        socket.write('Port      Name               Status       Vlan       Duplex  Speed Type\r\n');
        socket.write('Gi0/1     uplink             connected    10         a-full  a-100 10/100/1000BaseTX\r\n');
        socket.write('Gi0/2     desk               notconnect   20         auto    auto  10/100/1000BaseTX\r\n');
        prompt();
        return;
      }
      /**
       * The switch's own IP-to-MAC table.
       *
       * Without it, a read over this session would collect ports and VLANs but no addresses,
       * and the test that proves a terminal read is stored exactly like any other read would
       * have nothing to check.
       */
      if (line.startsWith('show ip arp')) {
        socket.write('Protocol  Address          Age (min)  Hardware Addr   Type   Interface\r\n');
        socket.write('Internet  192.168.50.10          12  001b.2f3a.4c5d  ARPA   Vlan50\r\n');
        socket.write('Internet  192.168.50.20           3  001b.2f3a.4c5e  ARPA   Vlan50\r\n');
        prompt();
        return;
      }
      if (line.startsWith('show vlan brief')) {
        socket.write('VLAN Name                             Status    Ports\r\n');
        socket.write('---- -------------------------------- --------- -------------------------------\r\n');
        socket.write('10   Floor one                        active    Gi0/1\r\n');
        socket.write('20   Printers                         active    Gi0/2\r\n');
        prompt();
        return;
      }
      if (line.startsWith('configure terminal')) {
        configMode = true;
        interfaceMode = false;
        socket.write('Enter configuration commands, one per line.  End with CNTL/Z.\r\n');
        prompt();
        return;
      }
      if (line.startsWith('interface ')) {
        interfaceMode = true;
        const name = line.slice('interface '.length).trim();
        state.descriptions[name] = state.descriptions[name] ?? '';
        socket.write('');
        prompt();
        return;
      }
      if (line.startsWith('shutdown')) {
        socket.write('');
        prompt();
        return;
      }
      if (line.startsWith('no shutdown')) {
        socket.write('');
        prompt();
        return;
      }
      if (line.startsWith('description ')) {
        socket.write('');
        prompt();
        return;
      }
      if (line === 'end' || line === 'exit') {
        if (line === 'end') {
          configMode = false;
          interfaceMode = false;
        } else if (interfaceMode) {
          interfaceMode = false;
        } else {
          configMode = false;
        }
        socket.write('');
        prompt();
        return;
      }
      if (line.startsWith('show running-config')) {
        socket.write('Building configuration...\r\n\r\nCurrent configuration : 1024 bytes\r\n!');
        socket.write('\r\nhostname Switch\r\n!');
        socket.write('\r\nend\r\n');
        prompt();
        return;
      }
      socket.write('% Invalid input detected at \'^\' marker.\r\n');
      prompt();
    };

    /** Delay one named command to exercise timeout and stream-desynchronization handling. */
    const dispatch = (line) => {
      if (line === options.delayCommand) {
        setTimeout(() => handle(line), Math.max(0, Number(options.commandDelayMs ?? 0)));
      } else {
        handle(line);
      }
    };

    socket.on('error', () => undefined);
  });

  return new Promise((resolve) => {
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        host: '127.0.0.1',
        state,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            server.close(done);
          }),
      });
    });
  });
}

module.exports = { startTelnetSwitch };