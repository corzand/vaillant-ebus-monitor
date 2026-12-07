import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lowRegimeMail } from '../../src/jobs/runner.ts';

describe('lowRegimeMail', () => {
  it('describes the stretch of 3 Dec 2026', () => {
    const start = Date.UTC(2026, 11, 3, 4, 16) / 1000;
    const mail = lowRegimeMail({ start, end: start + 260 * 60, steadyKw: 0.4, outdoorTemp: 0.6, afterDefrost: true });
    assert.equal(mail.subject, 'regime basso per 4 h 20 min');
    assert.match(mail.text, /dalle 03\/12, 05:16 alle 03\/12, 09:36 \(4 h 20 min\), a 0,4 kW/);
    assert.match(mail.text, /esterna media: 0,6 °C\. È partito subito dopo uno sbrinamento\./);
  });

  it('gives short stretches in minutes and says when no defrost came before', () => {
    const mail = lowRegimeMail({ start: 0, end: 25 * 60, steadyKw: 0.3, outdoorTemp: null, afterDefrost: false });
    assert.equal(mail.subject, 'regime basso per 25 min');
    assert.match(mail.text, /esterna media: non nota\. Non è partito dopo uno sbrinamento\./);
  });
});
