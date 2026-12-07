/** Logs go to stdout only, one JSON object per line: Docker rotates them, nothing is written to the microSD by the app. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type Logger = (level: LogLevel, message: string, data?: Record<string, unknown>) => void;

export const consoleLogger: Logger = (level, message, data) => {
  const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...data });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
};

export const silentLogger: Logger = () => {};
