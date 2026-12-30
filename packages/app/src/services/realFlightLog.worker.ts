import { readRealFlightLog, reduceRealFlightLog, type LogAnswer, type LogRequest } from './realFlightLog.js';

let parsed: Awaited<ReturnType<typeof readRealFlightLog>> | undefined;
let pending = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<LogRequest>) => {
  pending = pending.then(async () => {
    const { id, files, conditions } = data;
    const reply = (answer: LogAnswer) => self.postMessage(answer);
    try {
      if (files) parsed = await readRealFlightLog(files);
      if (!parsed?.ok) { reply({ id, error: parsed?.reason ?? 'Choose the Blue Raven files again.' }); return; }
      reply({ id, result: reduceRealFlightLog(parsed.flight, conditions) });
    } catch { reply({ id, error: 'Could not read or reduce the Blue Raven files.' }); }
  });
};
