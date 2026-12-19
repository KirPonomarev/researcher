import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A large or malformed report must not stop polling or exhaust the bot's heap.
// Keep the payload out of argv, environment, temporary files and error logs.
const renderer = fileURLToPath(new URL('./pdf-render.mjs',import.meta.url));
const failure = () => new Error('Не удалось подготовить PDF.');

export async function reportPdf(report) {
  const input = JSON.stringify(report);
  if (!input || Buffer.byteLength(input) > 2 * 1024 * 1024) throw failure();
  return new Promise((resolve,reject) => {
    const child = execFile(process.execPath,['--max-old-space-size=112',renderer],{
      env:{}, encoding:'buffer', timeout:15_000, killSignal:'SIGKILL', maxBuffer:12 * 1024 * 1024
    },(error,output) => {
      if (error || output.subarray(0,5).toString() !== '%PDF-' || !output.subarray(-32).includes('%%EOF')) {
        reject(failure());
      } else resolve(output);
    });
    child.stdin.on('error',() => reject(failure()));
    child.stdin.end(input);
  });
}
