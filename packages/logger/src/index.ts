export const logger = {
  info(message: string, payload?: unknown) {
    console.log(JSON.stringify({ level: "info", message, payload, ts: new Date().toISOString() }));
  },
  error(message: string, payload?: unknown) {
    console.error(JSON.stringify({ level: "error", message, payload, ts: new Date().toISOString() }));
  }
};
