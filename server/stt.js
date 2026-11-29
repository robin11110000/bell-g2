// Speech-to-text for raw PCM from the G2 microphone.
// The SDK hands us signed 16-bit little-endian mono PCM; we wrap it in a WAV
// header and send it to any OpenAI-compatible /audio/transcriptions endpoint
// (OpenAI Whisper, Groq whisper-large-v3, a local whisper server, ...).

export function pcmToWav(pcm, sampleRate = 16000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const PROMPT = 'Stock orders: buy 10 NVDA limit 5 under, sell half my Tesla, close AAPL, buy 2k worth of AMD.';

export async function transcribe(pcm, env = process.env) {
  const key = env.STT_API_KEY || env.OPENAI_API_KEY;
  if (!key) throw new Error('Speech-to-text not configured (set STT_API_KEY)');
  const base = env.STT_BASE_URL || 'https://api.openai.com/v1';
  const model = env.STT_MODEL || 'whisper-1';
  const wav = pcmToWav(pcm, Number(env.STT_SAMPLE_RATE || 16000));
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', model);
  form.append('language', 'en');
  form.append('prompt', PROMPT);
  const r = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `STT failed (${r.status})`);
  return (j.text || '').trim();
}
