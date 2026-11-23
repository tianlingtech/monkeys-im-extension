import { expect, it, vi } from 'vitest';
import { createChromeMock } from './chrome-mock.js';
import { historyRecord } from '../src/observation/history-record.js';
const capture = '11111111-1111-4111-8111-111111111111';
const message = (text: string) => ({level:'log',text,url:'https://u:p@example.test/a?q=secret#fragment',receivedAt:1});
it('strips sensitive keys at every truncation boundary', () => {
  for (const prefix of ['', 'prefix ', '"leading" ', '{"ok":"x",', '{"ok":{"a":1},']) {
    for (const key of ['token', 'authorization', 'api_key', 'pass\\u0077ord']) {
      const text = prefix + '"' + key + '":"SYNTHETIC_SECRET"}';
      for (let end = text.indexOf('SYNTHETIC_SECRET') + 1; end <= text.length; end++) {
        const result = historyRecord(capture, 1, 'console', message(text.slice(0,end)));
        expect(JSON.stringify(result), text.slice(0,end)).not.toContain('SYNTHETIC');
      }
    }
  }
});
it('never saves headers and bodies and serializes pending writes', async () => {
  const mock = createChromeMock(); vi.stubGlobal('chrome', mock);
  const {ObservationHistory} = await import('../src/observation/history-store.js');
  const h = new ObservationHistory(); await h.configure(true);
  h.record(capture,1,'network',{requestId:'1',method:'GET',url:'https://u:p@example.test/a?q=private#x',type:'Fetch',receivedAt:1,state:'pending',requestHeaders:{values:{Authorization:'private'},omitted:0,redacted:0,truncated:false}});
  const data = await h.read({});
  expect(JSON.stringify(data)).not.toContain('private');
  const orig=mock.storage.local.set.getMockImplementation()!;
  let inFlight=0, peak=0;
  mock.storage.local.set.mockImplementation(async data=>{inFlight++;peak=Math.max(peak,inFlight);await new Promise(r=>setTimeout(r,2));await orig(data);inFlight--;});
  for(let i=0;i<100;i++){h.record(capture,1,'console',message(String(i)));await Promise.resolve();}
  await h.configure(false); await h.clear();
  expect(peak).toBe(1); expect((await new ObservationHistory().read({})).records).toHaveLength(0);
});
