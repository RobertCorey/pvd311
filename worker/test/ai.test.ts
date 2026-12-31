import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/contracts';
import { AI_MODEL, readAiJson } from '../src/ai';
import { drainCleared, moderate } from '../src/moderation';
import { aiAsksResident } from '../src/cityask';

const env = { ANTHROPIC_API_KEY: 'test' } as Env;
const CLEAN = { flags: [], polishedDescription: null, note: null };
let sent: any;
/** The API answers with this stop reason and text, after an (empty) thinking block. */
const reply = (text: string, stop_reason = 'end_turn') => vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
  sent = JSON.parse(String(init.body));
  return Response.json({ id: 'msg_1', type: 'message', role: 'assistant', model: AI_MODEL, stop_reason, content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } });
}));
const report = { category: 'pothole', description: 'Deep pothole by the crosswalk', address: '1 Main St', extra: {}, hasPhoto: true };

afterEach(() => { vi.unstubAllGlobals(); });

describe('AI checks', () => {
  it('moderation asks for JSON, sends the photo, and never forces a tool (a 400 on this model)', async () => {
    reply(JSON.stringify({ ...CLEAN, flags: ['photo', 'made_up'], note: 'The photo shows a room.' }));
    const r = await moderate(env, { ...report, photo: { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' } });
    expect(r).toEqual({ flags: ['photo'], polishedDescription: null, note: 'The photo shows a room.', model: AI_MODEL });
    expect(sent.model).toBe(AI_MODEL);
    expect(sent.tool_choice).toBeUndefined();
    expect(sent.output_config.format.type).toBe('json_schema');
    expect(sent.messages[0].content[0].source).toEqual({ type: 'base64', media_type: 'image/jpeg', data: 'AQID' });
  });

  it.each(['refusal', 'max_tokens', 'schema_enforcement_failed'])('moderation throws on %s, so the report goes to a person instead of passing as clean', async (stop) => {
    reply(JSON.stringify(CLEAN), stop);
    await expect(moderate(env, report)).rejects.toThrow(stop);
  });

  it('a cleared drain passes with leaves left on it; only a blocked one or another photo is turned down', async () => {
    const photo = { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' };
    for (const [after, passes] of [['open', true], ['partly_open', true], ['still_blocked', false], ['wrong_photo', false]] as const) {
      reply(JSON.stringify({ after }));
      expect(await drainCleared(env, photo, photo), after).toBe(passes);
      expect(sent.output_config.format.schema.properties.after.enum).toContain(after);
    }
  });

  it('readAiJson rejects text that is not a JSON object', () => {
    const msg = (text: string) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text, citations: null }] }) as Parameters<typeof readAiJson>[0];
    for (const t of ['', 'null', '[]', '{"flags":']) expect(() => readAiJson(msg(t))).toThrow();
    expect(readAiJson(msg('{"a":1}'))).toEqual({ a: 1 });
  });

  it('city mail: reads the answer; an unusable reply is null, not "no"', async () => {
    reply('{"asksResident":true}');
    expect(await aiAsksResident(env, 'Your request', 'Which side of the street is it on?')).toBe(true);
    expect(sent.tool_choice).toBeUndefined();
    reply('{"asksResident":false}', 'refusal');
    expect(await aiAsksResident(env, 'Your request', 'Which side of the street is it on?')).toBeNull();
  });
});
