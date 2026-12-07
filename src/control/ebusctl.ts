import { connect } from 'node:net';

/**
 * Sends one command to ebusctl (ebusd's TCP command port, reachable only on the Docker network and
 * from the Pi) and resolves when ebusd answers "done".
 *
 * Only the three approved writers use it, each with its own fixed commands: `EbusctlClockWriter`
 * (clock-sync.ts), `EbusctlZoneModeWriter` (restart-test.ts) and `EbusctlHeatingWriter` (modulation-test.ts).
 * Nothing else may call it.
 */
export function ebusctlWrite(host: string, port: number, line: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, host, () => socket.write(`${line}\n`));
    let answer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`ebusctl timeout: ${line}`));
    }, timeoutMs);
    // ebusctl answers with text ending in an empty line.
    socket.on('data', (chunk) => {
      answer += chunk.toString();
      if (!answer.includes('\n\n')) return;
      clearTimeout(timer);
      socket.end();
      const text = answer.trim();
      if (text === 'done') resolve();
      else reject(new Error(`ebusctl "${line}": ${text.slice(0, 200)}`));
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
