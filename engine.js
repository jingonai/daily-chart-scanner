/* 일봉 해석 엔진: 이동평균선 → 캔들 패턴 → 차트 패턴 → 종합 해석 */
(function (root) {
'use strict';

let DEC = 0;
const PX = (x) => Number(x).toLocaleString('ko-KR', { minimumFractionDigits: DEC, maximumFractionDigits: DEC });
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pct = (a, b) => (b ? (a - b) / b : 0);

function sma(v, n) {
  const out = new Array(v.length).fill(null);
  let s = 0;
  for (let i = 0; i < v.length; i++) {
    s += v[i];
    if (i >= n) s -= v[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}

function sanitize(raw) {
  const bars = [];
  for (const r of raw) {
    const o = +r.open, h = +r.high, l = +r.low, c = +r.close;
    if (![o, h, l, c].every(Number.isFinite) || o <= 0 || c <= 0) continue;
    bars.push({
      date: String(r.date),
      open: o, close: c,
      high: Math.max(h, o, c),
      low: Math.min(l, o, c),
      volume: Number.isFinite(+r.volume) ? +r.volume : 0,
    });
  }
  return bars;
}

function indicators(bars) {
  const closes = bars.map((b) => b.close);
  const vols = bars.map((b) => b.volume);
  const tr = bars.map((b, i) => {
    if (!i) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
  const atr = tr.map((_, i) => avg(tr.slice(Math.max(0, i - 13), i + 1)));
  const atrPct = atr.map((a, i) => a / bars[i].close);
  return {
    ma5: sma(closes, 5), ma20: sma(closes, 20), ma60: sma(closes, 60), ma120: sma(closes, 120),
    vma20: sma(vols, 20), atr, atrPct,
  };
}

/* ---------- 캔들 패턴 ---------- */
function shape(b) {
  const top = Math.max(b.open, b.close), bot = Math.min(b.open, b.close);
  return {
    top, bot, body: top - bot, range: b.high - b.low,
    up: b.high - top, lo: bot - b.low,
    bull: b.close > b.open, bear: b.close < b.open,
  };
}

function detectCandles(bars, ind) {
  const out = [];
  const n = bars.length;
  const cd = bars.map(shape);
  const avgBody = (i) => {
    const arr = cd.slice(Math.max(0, i - 14), i).map((c) => c.body);
    return arr.length >= 3 ? avg(arr) : Math.max(cd[i].body, 1e-9);
  };
  const trend = (i) => {
    const k = 5;
    if (i - k < 0) return 0;
    const ch = pct(bars[i - 1].close, bars[i - k].close);
    const th = clamp(1.0 * (ind.atrPct[i] || 0.02), 0.012, 0.04);
    return ch > th ? 1 : ch < -th ? -1 : 0;
  };
  const volRatio = (i) => {
    const v = i > 0 ? ind.vma20[i - 1] : null;
    return v ? bars[i].volume / v : null;
  };
  const status = (i, bias, lo, hi) => {
    if (bias === 'neutral') return 'watch';
    if (i >= n - 1) return 'pending';
    const nx = bars[i + 1];
    if (bias === 'bull') return nx.close > hi ? 'confirmed' : nx.close < lo ? 'failed' : 'unconfirmed';
    return nx.close < lo ? 'confirmed' : nx.close > hi ? 'failed' : 'unconfirmed';
  };
  const add = (i, from, key, name, bias, weight, desc, extra = {}) => {
    let lo = Infinity, hi = -Infinity;
    for (let k = from; k <= i; k++) { lo = Math.min(lo, bars[k].low); hi = Math.max(hi, bars[k].high); }
    out.push(Object.assign({
      kind: 'candle', key, name, bias, weight, i, from, desc,
      status: extra.noConfirm ? 'info' : status(i, bias, lo, hi),
      trigger: bias === 'bull' ? hi : bias === 'bear' ? lo : null,
      stop: bias === 'bull' ? lo : bias === 'bear' ? hi : null,
      vol: volRatio(i),
    }, extra));
  };

  for (let i = 1; i < n; i++) {
    const c = cd[i], p = cd[i - 1], b = bars[i];
    if (c.range <= 0) continue;
    const ab = avgBody(i);
    const tr = trend(i);
    const isDoji = c.body <= 0.1 * c.range;
    const vr = volRatio(i);

    // 장대양봉 / 장대음봉
    if (!isDoji && c.body >= 1.8 * ab && c.body >= 0.6 * c.range) {
      const big = vr && vr >= 1.5 ? ' 거래량도 평균의 ' + vr.toFixed(1) + '배로 늘었습니다.' : '';
      if (c.bull) add(i, i, 'bigBull', '장대양봉', 'bull', 0.7, '몸통이 평소의 ' + (c.body / ab).toFixed(1) + '배인 강한 매수 압력입니다.' + big, { noConfirm: true });
      else add(i, i, 'bigBear', '장대음봉', 'bear', 0.7, '몸통이 평소의 ' + (c.body / ab).toFixed(1) + '배인 강한 매도 압력입니다.' + big, { noConfirm: true });
    }

    // 도지 계열
    if (isDoji && c.range >= 0.5 * (ind.atr[i] || c.range)) {
      if (c.lo >= 0.6 * c.range && c.up <= 0.1 * c.range) {
        const bias = tr < 0 ? 'bull' : 'neutral';
        add(i, i, 'dragonfly', '잠자리형 도지', bias, tr < 0 ? 0.8 : 0.3, tr < 0
          ? '하락 끝에서 긴 아랫꼬리가 나왔습니다. 저가에서 매수세가 되돌렸다는 뜻이며, 다음 봉 확인이 필요합니다.'
          : '시가와 종가가 같고 아랫꼬리가 긴 도지입니다. 하락 뒤에 나올 때 의미가 커집니다.');
      } else if (c.up >= 0.6 * c.range && c.lo <= 0.1 * c.range) {
        const bias = tr > 0 ? 'bear' : 'neutral';
        add(i, i, 'gravestone', '비석형 도지', bias, tr > 0 ? 0.8 : 0.3, tr > 0
          ? '상승 끝에서 긴 윗꼬리가 나왔습니다. 고가에서 매도세가 눌렀다는 뜻이며, 다음 봉 확인이 필요합니다.'
          : '시가와 종가가 같고 윗꼬리가 긴 도지입니다. 상승 뒤에 나올 때 의미가 커집니다.');
      } else {
        add(i, i, 'doji', '십자형 도지', 'neutral', 0.4, tr === 0
          ? '매수와 매도가 균형인 봉입니다. 추세가 없는 구간에서는 신호로 보기 어렵습니다.'
          : (tr > 0 ? '상승 중 나온 십자형은 상승 힘이 약해졌다는 경고입니다.' : '하락 중 나온 십자형은 하락 힘이 약해졌다는 경고입니다.'));
      }
    } else if (!isDoji && c.body >= 0.05 * c.range) {
      // 망치형 / 교수형
      if (c.lo >= 2 * c.body && c.up <= 0.15 * c.range) {
        if (tr < 0) add(i, i, 'hammer', '망치형(해머)', 'bull', 0.8, '하락 끝에서 아랫꼬리가 몸통의 ' + (c.lo / c.body).toFixed(1) + '배로 길게 나왔습니다. 몸통 색은 상관없고, 다음 봉이 확인해 줘야 합니다.');
        else if (tr > 0) add(i, i, 'hangingMan', '교수형(행잉맨)', 'bear', 0.7, '상승 끝에서 아랫꼬리가 긴 봉이 나왔습니다. 모양은 망치형과 같지만 위치가 고점이라 하락 전환 경고로 봅니다. 다음 봉 확인이 필요합니다.');
      }
      // 역망치형 / 유성형
      if (c.up >= 2 * c.body && c.lo <= 0.15 * c.range) {
        if (tr > 0) add(i, i, 'shootingStar', '유성형(슈팅스타)', 'bear', 0.8, '상승 끝에서 윗꼬리가 몸통의 ' + (c.up / c.body).toFixed(1) + '배로 길게 나왔습니다. 고가를 지키지 못했다는 뜻입니다. 다음 봉 확인이 필요합니다.');
        else if (tr < 0) add(i, i, 'invHammer', '역망치형', 'bull', 0.5, '하락 끝에서 윗꼬리가 긴 봉이 나왔습니다. 반등 시도이지만 신뢰도가 낮아 다음 봉 확인이 꼭 필요합니다.');
      }
    }

    // 장악형
    if (p.body >= 0.5 * avgBody(i - 1) && c.body > p.body) {
      if (p.bear && c.bull && b.open <= bars[i - 1].close && b.close >= bars[i - 1].open) {
        add(i, i - 1, 'bullEngulf', '상승장악형', 'bull', tr < 0 ? 0.9 : 0.4,
          tr < 0 ? '하락 끝에서 양봉 몸통이 직전 음봉 몸통을 완전히 덮었습니다. 매수세가 매도세를 이긴 반전 신호입니다.'
            : '양봉이 직전 음봉을 덮었지만 하락 추세 뒤가 아니라서 반전 신호로는 약합니다.');
      } else if (p.bull && c.bear && b.open >= bars[i - 1].close && b.close <= bars[i - 1].open) {
        add(i, i - 1, 'bearEngulf', '하락장악형', 'bear', tr > 0 ? 0.9 : 0.4,
          tr > 0 ? '상승 끝에서 음봉 몸통이 직전 양봉 몸통을 완전히 덮었습니다. 매도세가 매수세를 이긴 반전 신호입니다.'
            : '음봉이 직전 양봉을 덮었지만 상승 추세 뒤가 아니라서 반전 신호로는 약합니다.');
      }
    }

    // 잉태형(하라미)
    if (p.body >= 1.2 * avgBody(i - 1) && c.body <= 0.5 * p.body && c.top < p.top && c.bot > p.bot) {
      const dj = isDoji ? ' 십자' : '';
      if (p.bear && tr < 0) add(i, i - 1, 'bullHarami', '상승 잉태형(하라미)' + dj, 'bull', 0.6, '큰 음봉 몸통 안에 작은 봉이 들어갔습니다. 하락 힘이 줄었다는 뜻이며, 다음 봉이 직전 큰 봉의 고가를 넘어야 확인됩니다.');
      else if (p.bull && tr > 0) add(i, i - 1, 'bearHarami', '하락 잉태형(하라미)' + dj, 'bear', 0.6, '큰 양봉 몸통 안에 작은 봉이 들어갔습니다. 상승 힘이 줄었다는 뜻이며, 다음 봉이 직전 큰 봉의 저가를 깨야 확인됩니다.');
    }

    // 샛별형 / 석별형 (3봉)
    if (i >= 2) {
      const a = cd[i - 2], m = cd[i - 1];
      const ab2 = avgBody(i - 2);
      const mid = (bars[i - 2].open + bars[i - 2].close) / 2;
      const tPrev = trend(i - 2);
      if (a.bear && a.body >= ab2 && m.body <= 0.35 * a.body && m.top <= bars[i - 2].close * 1.002 && c.bull && b.close > mid && tPrev <= 0) {
        add(i, i - 2, 'morningStar', '샛별형(모닝스타)', 'bull', 0.95, '큰 음봉 → 작은 별 → 큰 양봉이 이어졌고, 세 번째 봉이 첫 봉 몸통의 중간 위로 마감했습니다. 하락이 멈추고 바닥을 다졌다는 3봉 반전 신호입니다.');
      }
      if (a.bull && a.body >= ab2 && m.body <= 0.35 * a.body && m.bot >= bars[i - 2].close * 0.998 && c.bear && b.close < mid && tPrev >= 0) {
        add(i, i - 2, 'eveningStar', '석별형(이브닝스타)', 'bear', 0.95, '큰 양봉 → 작은 별 → 큰 음봉이 이어졌고, 세 번째 봉이 첫 봉 몸통의 중간 아래로 마감했습니다. 상승이 멈추고 꺾였다는 3봉 반전 신호입니다.');
      }
    }
  }
  return out;
}

/* ---------- 피벗 ---------- */
function zigzag(bars, thr) {
  const piv = [];
  let dir = 0, hiI = 0, loI = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    if (dir === 0) {
      if (b.high > bars[hiI].high) hiI = i;
      if (b.low < bars[loI].low) loI = i;
      if (bars[hiI].high >= bars[loI].low * (1 + thr)) {
        if (hiI > loI) { piv.push({ i: loI, p: bars[loI].low, t: 'L' }); dir = 1; }
        else { piv.push({ i: hiI, p: bars[hiI].high, t: 'H' }); dir = -1; }
      }
    } else if (dir === 1) {
      if (b.high > bars[hiI].high) hiI = i;
      else if (b.low <= bars[hiI].high * (1 - thr)) { piv.push({ i: hiI, p: bars[hiI].high, t: 'H' }); dir = -1; loI = i; }
    } else {
      if (b.low < bars[loI].low) loI = i;
      else if (b.high >= bars[loI].low * (1 + thr)) { piv.push({ i: loI, p: bars[loI].low, t: 'L' }); dir = 1; hiI = i; }
    }
  }
  if (dir === 1) piv.push({ i: hiI, p: bars[hiI].high, t: 'H', tentative: true });
  else if (dir === -1) piv.push({ i: loI, p: bars[loI].low, t: 'L', tentative: true });
  return piv;
}

function fractals(bars, k, from) {
  const H = [], L = [];
  for (let i = Math.max(k, from); i < bars.length - k; i++) {
    let isH = true, isL = true;
    for (let j = 1; j <= k; j++) {
      if (bars[i].high < bars[i - j].high || bars[i].high <= bars[i + j].high) isH = false;
      if (bars[i].low > bars[i - j].low || bars[i].low >= bars[i + j].low) isL = false;
    }
    if (isH) H.push({ i, p: bars[i].high });
    if (isL) L.push({ i, p: bars[i].low });
  }
  return { H, L };
}

function linfit(pts) {
  const n = pts.length;
  const mx = avg(pts.map((p) => p.x)), my = avg(pts.map((p) => p.y));
  let sxx = 0, sxy = 0;
  for (const p of pts) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); }
  const m = sxx ? sxy / sxx : 0;
  return { m, at: (x) => my + m * (x - mx) };
}

function volAt(bars, ind, i) {
  const v = i > 0 ? ind.vma20[i - 1] : null;
  return v ? bars[i].volume / v : null;
}

/* ---------- 반전 패턴: 쌍봉/쌍바닥/삼중/헤드앤숄더 ---------- */
function detectReversals(bars, ind) {
  const out = [];
  const n = bars.length, last = bars[n - 1], li = n - 1;
  if (n < 40) return out;
  const thr = clamp(2.5 * avg(ind.atrPct.slice(-30)), 0.035, 0.09);
  const P = zigzag(bars, thr);
  const priorMove = (idx, dirUp) => {
    const s = Math.max(0, idx - 40);
    if (dirUp) { const lo = Math.min(...bars.slice(s, idx + 1).map((b) => b.low)); return pct(bars[idx].high, lo); }
    const hi = Math.max(...bars.slice(s, idx + 1).map((b) => b.high)); return pct(bars[idx].low, hi);
  };
  const maxAfter = (idx) => Math.max(...bars.slice(idx).map((b) => b.high));
  const minAfter = (idx) => Math.min(...bars.slice(idx).map((b) => b.low));

  for (const end of [P.length - 1, P.length - 2]) {
    if (end < 2) continue;
    const t = (k) => P[end - k];
    const lastPivIdx = P[end].i;
    if (li - lastPivIdx > 45) continue;

    // 쌍봉 / 쌍바닥
    for (const top of [true, false]) {
      const A = t(2), M = t(1), B = t(0);
      if (A.t !== (top ? 'H' : 'L') || M.t !== (top ? 'L' : 'H') || B.t !== A.t) continue;
      const lvl = (A.p + B.p) / 2;
      if (Math.abs(A.p - B.p) / lvl > 0.03) continue;
      if (B.i - A.i < 10) continue;
      const depth = top ? (lvl - M.p) / lvl : (M.p - lvl) / lvl;
      if (depth < 0.04) continue;
      if (Math.abs(priorMove(A.i, top)) < 0.08) continue;
      if (top && maxAfter(B.i) > lvl * 1.015) continue;
      if (!top && minAfter(B.i) < lvl * 0.985) continue;
      const neck = M.p, height = Math.abs(lvl - neck);
      const target = top ? neck - height : neck + height;
      const broke = top ? last.close < neck * 0.997 : last.close > neck * 1.003;
      if (top ? last.close < target - height * 0.5 : last.close > target + height * 0.5) continue;
      const bias = top ? 'bear' : 'bull';
      out.push({
        kind: 'chart', key: top ? 'doubleTop' : 'doubleBottom', name: top ? '쌍봉(이중 천장)' : '쌍바닥(이중 바닥)',
        bias, weight: broke ? 1 : 0.35, status: broke ? 'confirmed' : 'forming', i: B.i, from: A.i,
        desc: top
          ? '고점이 두 번 비슷한 가격(' + PX(A.p) + ', ' + PX(B.p) + ')에서 막혔습니다. 두 고점 사이 저점인 넥라인 ' + PX(neck) + '을 종가로 깨야 확인됩니다.'
          : '저점이 두 번 비슷한 가격(' + PX(A.p) + ', ' + PX(B.p) + ')에서 지지받았습니다. 두 저점 사이 고점인 넥라인 ' + PX(neck) + '을 종가로 넘어야 확인됩니다.',
        trigger: neck, stop: top ? Math.max(A.p, B.p) : Math.min(A.p, B.p), target,
        vol: volAt(bars, ind, li),
        lines: [
          { x0: A.i, y0: A.p, x1: M.i, y1: M.p, kind: 'shape' }, { x0: M.i, y0: M.p, x1: B.i, y1: B.p, kind: 'shape' },
          { x0: A.i, y0: neck, x1: Math.min(li + 8, li + 8), y1: neck, kind: 'neck', label: '넥라인' },
        ],
      });
    }

    // 헤드앤숄더 / 역헤드앤숄더 / 삼중천장·바닥
    if (end >= 4) {
      for (const top of [true, false]) {
        const S = [t(4), t(3), t(2), t(1), t(0)];
        const w = top ? 'H' : 'L', v = top ? 'L' : 'H';
        if (S[0].t !== w || S[1].t !== v || S[2].t !== w || S[3].t !== v || S[4].t !== w) continue;
        const [s1, n1, hd, n2, s2] = S;
        if (s2.i - s1.i < 14) continue;
        if (Math.abs(priorMove(s1.i, top)) < 0.08) continue;
        const sh = (s1.p + s2.p) / 2;
        const lineN = linfit([{ x: n1.i, y: n1.p }, { x: n2.i, y: n2.p }]);
        const neckNow = lineN.at(li);
        const neckHead = lineN.at(hd.i);
        const headDiff = top ? (hd.p - Math.max(s1.p, s2.p)) / sh : (Math.min(s1.p, s2.p) - hd.p) / sh;
        const isHS = headDiff >= 0.03 && Math.abs(s1.p - s2.p) / sh <= 0.07;
        const flat3 = Math.abs(s1.p - hd.p) / sh <= 0.03 && Math.abs(s2.p - hd.p) / sh <= 0.03;
        if (!isHS && !flat3) continue;
        if (top && maxAfter(s2.i) > Math.max(s2.p, hd.p) * 1.015) continue;
        if (!top && minAfter(s2.i) < Math.min(s2.p, hd.p) * 0.985) continue;
        const height = Math.abs(hd.p - neckHead);
        const target = top ? neckNow - height : neckNow + height;
        const broke = top ? last.close < neckNow * 0.997 : last.close > neckNow * 1.003;
        if (top ? last.close < target - height * 0.5 : last.close > target + height * 0.5) continue;
        const key = isHS ? (top ? 'headShoulders' : 'invHeadShoulders') : (top ? 'tripleTop' : 'tripleBottom');
        const name = isHS ? (top ? '헤드앤숄더(삼봉형 천장)' : '역헤드앤숄더(삼봉형 바닥)') : (top ? '삼중천장' : '삼중바닥');
        out.push({
          kind: 'chart', key, name, bias: top ? 'bear' : 'bull', weight: broke ? 1 : 0.35, status: broke ? 'confirmed' : 'forming',
          i: s2.i, from: s1.i,
          desc: (isHS ? (top ? '가운데 고점(머리)이 양쪽 어깨보다 높은 반전형입니다.' : '가운데 저점(머리)이 양쪽 어깨보다 낮은 반전형입니다.')
            : '비슷한 가격에서 세 번 막히거나 지지받은 반전형입니다.')
            + ' 넥라인 ' + PX(neckNow) + '을 종가로 ' + (top ? '깨야' : '넘어야') + ' 확인됩니다.',
          trigger: neckNow, stop: top ? Math.max(s2.p, hd.p) : Math.min(s2.p, hd.p), target,
          vol: volAt(bars, ind, li),
          lines: [
            { x0: s1.i, y0: s1.p, x1: n1.i, y1: n1.p, kind: 'shape' }, { x0: n1.i, y0: n1.p, x1: hd.i, y1: hd.p, kind: 'shape' },
            { x0: hd.i, y0: hd.p, x1: n2.i, y1: n2.p, kind: 'shape' }, { x0: n2.i, y0: n2.p, x1: s2.i, y1: s2.p, kind: 'shape' },
            { x0: n1.i, y0: n1.p, x1: li + 8, y1: lineN.at(li + 8), kind: 'neck', label: '넥라인' },
          ],
        });
      }
    }
  }
  // 같은 방향 중복은 확인된 것/최근 것 우선 1개만
  const seen = new Set();
  return out.sort((a, b) => (b.status === 'confirmed') - (a.status === 'confirmed') || b.i - a.i).filter((s) => {
    const k = s.bias + s.status; if (seen.has(k)) return false; seen.add(k); return true;
  });
}

/* ---------- 수렴·깃발·박스 ---------- */
function detectConsolidations(bars, ind) {
  const out = [];
  const n = bars.length, li = n - 1, last = bars[li];
  if (n < 40) return out;
  const atrPct = avg(ind.atrPct.slice(-30));
  let best = null;

  for (const W of [30, 45, 60]) {
    if (n < W + 6) continue;
    const from = n - W;
    const { H, L } = fractals(bars, 3, from);
    const hs = H.slice(-4), ls = L.slice(-4);
    if (hs.length < 2 || ls.length < 2) continue;
    if (hs[hs.length - 1].i - hs[0].i < W * 0.35 || ls[ls.length - 1].i - ls[0].i < W * 0.35) continue;
    const fh = linfit(hs.map((p) => ({ x: p.i, y: p.p }))), fl = linfit(ls.map((p) => ({ x: p.i, y: p.p })));
    const mean = avg(bars.slice(from).map((b) => b.close));
    const err = (pts, f) => avg(pts.map((p) => Math.abs(p.p - f.at(p.i)))) / mean;
    const eH = err(hs, fh), eL = err(ls, fl);
    const tol = Math.max(0.012, 0.7 * atrPct);
    if (eH > tol || eL > tol) continue;
    const x0 = Math.min(hs[0].i, ls[0].i), x1 = li;
    const w0 = (fh.at(x0) - fl.at(x0)) / mean, w1 = (fh.at(x1) - fl.at(x1)) / mean;
    if (w0 < 0.03 || w1 < 0.006) continue;
    const sH = fh.m / mean, sL = fl.m / mean;
    const FLAT = 0.0007;
    const hFlat = Math.abs(sH) < FLAT, lFlat = Math.abs(sL) < FLAT;
    const converge = w1 < 0.8 * w0;
    let type = null;
    if (hFlat && lFlat && w1 >= 0.03) type = 'box';
    else if (hFlat && sL > FLAT && converge) type = 'ascTri';
    else if (lFlat && sH < -FLAT && converge) type = 'descTri';
    else if (sH < -FLAT && sL > FLAT && converge) type = 'symTri';
    else if (sH > FLAT && sL > FLAT && converge && sL > sH) type = 'risingWedge';
    else if (sH < -FLAT && sL < -FLAT && converge && sH < sL) type = 'fallingWedge';
    if (!type) continue;
    const score = eH + eL;
    if (!best || score < best.score) best = { type, fh, fl, x0, x1, mean, W, score, hs, ls };
  }
  if (!best) return out;

  const { type, fh, fl, x0, x1 } = best;
  // 최근 3봉 안의 돌파/이탈
  let brk = null;
  for (let k = Math.max(x0 + 1, li - 2); k <= li; k++) {
    const u = fh.at(k), l = fl.at(k), c = bars[k].close;
    if (c > u * 1.003) { brk = { dir: 'up', i: k }; break; }
    if (c < l * 0.997) { brk = { dir: 'down', i: k }; break; }
  }
  const upper = fh.at(li), lower = fl.at(li);
  const NAMES = {
    box: '박스권(횡보)', ascTri: '상승삼각형', descTri: '하락삼각형', symTri: '대칭삼각형(삼각수렴)',
    risingWedge: '상승쐐기형', fallingWedge: '하락쐐기형',
  };
  const LEAN = { box: 'neutral', ascTri: 'bull', descTri: 'bear', symTri: 'neutral', risingWedge: 'bear', fallingWedge: 'bull' };
  const DESC = {
    box: '고점과 저점이 가로로 평행한 구간입니다. 어느 쪽으로든 종가가 벗어나기 전에는 방향이 없습니다.',
    ascTri: '고점은 같은 가격에서 막히고 저점은 계속 올라오는 구간입니다. 위쪽 저항선을 종가로 넘으면 상승 신호입니다.',
    descTri: '저점은 같은 가격에서 지지받고 고점은 계속 낮아지는 구간입니다. 아래쪽 지지선을 종가로 깨면 하락 신호입니다.',
    symTri: '고점은 낮아지고 저점은 높아지며 범위가 좁아지는 구간입니다. 방향이 정해져 있지 않으니 이탈하는 쪽을 따라갑니다.',
    risingWedge: '고점과 저점이 모두 오르지만 저점이 더 빨리 올라 범위가 좁아집니다. 보통 아래로 이탈하는 경우가 많아 상승 끝 경고로 봅니다.',
    fallingWedge: '고점과 저점이 모두 내리지만 고점이 더 빨리 내려 범위가 좁아집니다. 보통 위로 벗어나는 경우가 많아 하락 끝 신호로 봅니다.',
  };
  const lean = LEAN[type];
  let bias = lean, weight = 0.3, status = 'watch';
  let desc = DESC[type];
  const bv = brk ? volAt(bars, ind, brk.i) : null;
  if (brk) {
    bias = brk.dir === 'up' ? 'bull' : 'bear';
    const against = (lean === 'bull' && brk.dir === 'down') || (lean === 'bear' && brk.dir === 'up');
    status = 'confirmed';
    weight = against ? 0.8 : 1;
    desc += ' 최근 종가가 ' + (brk.dir === 'up' ? '위쪽 추세선을 넘었습니다' : '아래쪽 추세선을 깼습니다') + (bv ? ' (돌파 봉 거래량 ' + bv.toFixed(1) + '배)' : '') + '.';
    if (against) desc += ' 일반적인 방향과 반대로 벗어났으므로 속임수 가능성에 유의합니다.';
  } else if (lean !== 'neutral') {
    bias = lean; weight = 0.3; status = 'forming';
  } else {
    bias = 'neutral'; status = 'watch';
  }
  out.push({
    kind: 'chart', key: type, name: NAMES[type], bias, weight, status, i: li, from: x0, desc,
    trigger: brk ? null : (lean === 'bear' ? lower : upper), stop: null, vol: bv || volAt(bars, ind, li),
    upper, lower,
    lines: [
      { x0, y0: fh.at(x0), x1: li, y1: fh.at(li), kind: 'res', label: '저항선' },
      { x0, y0: fl.at(x0), x1: li, y1: fl.at(li), kind: 'sup', label: '지지선' },
    ],
  });
  return out;
}

function detectFlag(bars, ind) {
  const n = bars.length, li = n - 1, last = bars[li];
  if (n < 40) return [];
  const s0 = Math.max(0, n - 27);
  let best = null;
  for (const up of [true, false]) {
    // 깃대 끝(극점)을 찾고, 그 뒤를 깃발 구간으로 본다
    let pk = s0;
    for (let k = s0; k <= n - 2; k++) {
      if (up ? bars[k].high >= bars[pk].high : bars[k].low <= bars[pk].low) pk = k;
    }
    if (pk > n - 7 || pk < 5) continue;
    const ps = Math.max(0, pk - 20);
    const poleSeg = bars.slice(ps, pk + 1);
    const base = up ? Math.min(...poleSeg.map((b) => b.low)) : Math.max(...poleSeg.map((b) => b.high));
    const peak = up ? bars[pk].high : bars[pk].low;
    const pole = pct(peak, base);
    if (Math.abs(pole) < 0.1) continue;
    const seg = bars.slice(pk + 1, li);
    const hi = Math.max(...seg.map((b) => b.high)), lo = Math.min(...seg.map((b) => b.low));
    const retr = up ? (peak - lo) / (peak - base) : (hi - peak) / (base - peak);
    if (retr > 0.55 || retr < 0) continue;
    if ((hi - lo) / ((hi + lo) / 2) > 0.5 * Math.abs(pole) + 0.02) continue;
    const f = linfit(seg.map((b, k) => ({ x: pk + 1 + k, y: b.close })));
    const sl = f.m / avg(seg.map((b) => b.close));
    if (up ? sl > 0.0008 : sl < -0.0008) continue;
    if (!best || Math.abs(pole) > Math.abs(best.pole)) best = { up, pk, pole, retr, hi, lo };
  }
  if (!best) return [];
  const { up, pk, pole, retr, hi, lo } = best;
  const cl = last.close;
  const brokeOut = up ? cl > hi * 1.003 : cl < lo * 0.997;
  const failed = up ? cl < lo * 0.997 : cl > hi * 1.003;
  const v = volAt(bars, ind, li);
  const name = up ? '상승 깃발(불 플래그)' : '하락 깃발(베어 플래그)';
  let bias = up ? 'bull' : 'bear', status = 'forming', weight = 0.3;
  let desc = (up ? '급등(깃대) 뒤 가격이 눌리며 쉬는 구간입니다.' : '급락(깃대) 뒤 가격이 반등하며 쉬는 구간입니다.')
    + ' 깃발은 직전 추세와 반대 방향으로 기울거나 옆으로 갑니다. 깃대 ' + (pole * 100).toFixed(1) + '%, 되돌림 ' + (retr * 100).toFixed(0) + '%.';
  if (brokeOut) { status = 'confirmed'; weight = 1; desc += ' 마지막 종가가 깃발 ' + (up ? '위로 벗어났습니다' : '아래로 벗어났습니다') + (v ? ' (거래량 ' + v.toFixed(1) + '배)' : '') + '.'; }
  else if (failed) { status = 'failed'; weight = 0.6; bias = up ? 'bear' : 'bull'; desc += ' 반대 방향으로 이탈해 패턴이 실패했습니다.'; }
  return [{
    kind: 'chart', key: up ? 'bullFlag' : 'bearFlag', name, bias, weight, status, i: li, from: pk, desc,
    trigger: up ? hi : lo, stop: up ? lo : hi, vol: v, upper: hi, lower: lo,
    lines: [
      { x0: pk + 1, y0: hi, x1: li, y1: hi, kind: 'res', label: '깃발 상단' },
      { x0: pk + 1, y0: lo, x1: li, y1: lo, kind: 'sup', label: '깃발 하단' },
    ],
  }];
}

/* ---------- 이동평균선 ---------- */
function maState(bars, ind) {
  const n = bars.length, i = n - 1, c = bars[i].close;
  const g = (k) => ind['ma' + k][i];
  const m5 = g(5), m20 = g(20), m60 = g(60), m120 = g(120);
  const sl = (arr, k) => (arr[i] != null && i - k >= 0 && arr[i - k] != null ? pct(arr[i], arr[i - k]) : null);
  const s20 = sl(ind.ma20, 5), s60 = sl(ind.ma60, 10);
  let align = 'na', alignText = m60 == null ? '60일선을 만들 데이터가 없어 정배열·역배열은 판단하지 못합니다(60봉 이상 필요). ' + (m5 != null && m20 != null ? (m5 > m20 ? '5일선이 20일선 위에 있어 단기 흐름은 강한 편입니다.' : '5일선이 20일선 아래에 있어 단기 흐름은 약한 편입니다.') : '') : '';
  if (m5 != null && m20 != null && m60 != null) {
    const full = m120 != null;
    const up = m20 > m60 && (!full || m60 > m120);
    const dn = m20 < m60 && (!full || m60 < m120);
    align = up ? 'up' : dn ? 'down' : 'mixed';
    const lab = full ? '20·60·120일선' : '20·60일선';
    const short = m5 > m20 ? '5일선도 20일선 위에 있습니다.' : '5일선은 20일선 아래로 눌려 있습니다.';
    alignText = up ? lab + '이 위에서부터 짧은 순서로 늘어선 정배열입니다. ' + short
      : dn ? lab + '이 아래에서부터 짧은 순서로 늘어선 역배열입니다. ' + short
        : lab + '이 뒤섞여 있어 중장기 추세가 뚜렷하지 않습니다. ' + short;
  }
  const dir20 = s20 == null ? 'na' : s20 > 0.004 ? 'up' : s20 < -0.004 ? 'down' : 'flat';
  const dir60 = s60 == null ? 'na' : s60 > 0.004 ? 'up' : s60 < -0.004 ? 'down' : 'flat';
  // 최근 15봉 내 교차
  const crosses = [];
  const cross = (a, b, nameUp, nameDn) => {
    for (let k = Math.max(1, n - 15); k < n; k++) {
      if (a[k] == null || b[k] == null || a[k - 1] == null || b[k - 1] == null) continue;
      if (a[k - 1] <= b[k - 1] && a[k] > b[k]) crosses.push({ i: k, name: nameUp, bias: 'bull' });
      if (a[k - 1] >= b[k - 1] && a[k] < b[k]) crosses.push({ i: k, name: nameDn, bias: 'bear' });
    }
  };
  cross(ind.ma5, ind.ma20, '5일선이 20일선을 상향 돌파(단기 골든크로스)', '5일선이 20일선을 하향 이탈(단기 데드크로스)');
  cross(ind.ma20, ind.ma60, '20일선이 60일선을 상향 돌파(중기 골든크로스)', '20일선이 60일선을 하향 이탈(중기 데드크로스)');
  const near = (m) => m != null && bars.slice(-3).some((b) => b.low <= m * 1.02 && b.high >= m * 0.98);
  return {
    m5, m20, m60, m120, align, alignText, dir20, dir60, s20,
    dist20: m20 ? pct(c, m20) : null, dist60: m60 ? pct(c, m60) : null,
    near20: near(m20), near60: near(m60), crosses,
  };
}

/* ---------- 종합 ---------- */
function analyze(rawBars) {
  const bars = sanitize(rawBars);
  if (bars.length < 15) return { error: '일봉이 최소 15개 필요합니다. 60개 이상이면 이동평균선과 차트 패턴까지 해석합니다.', bars };
  const ind = indicators(bars);
  const n = bars.length, li = n - 1, last = bars[li];
  const tail20 = bars.slice(-20).map((b) => b.close);
  const anyFrac = tail20.some((v) => Math.abs(v - Math.round(v)) > 1e-6);
  const oneDec = tail20.every((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-6);
  const dec = last.close < 100 ? 2 : !anyFrac ? 0 : oneDec ? 1 : 2;
  DEC = dec;
  const notice = n < 60 ? '데이터가 ' + n + '봉뿐입니다. ' + (n < 20 ? '20일선, ' : '') + '60·120일선과 쌍봉·헤드앤숄더·삼각형·깃발 같은 차트 패턴은 40~60봉 이상이어야 판단할 수 있어 이번에는 빠집니다. 캔들 패턴과 20일선 중심으로 해석합니다.' : '';
  const ma = maState(bars, ind);
  const candles = detectCandles(bars, ind);
  const cons = detectConsolidations(bars, ind), flag = detectFlag(bars, ind);
  let rev = detectReversals(bars, ind);
  if (cons.length || flag.length) rev = rev.filter((s) => s.status === 'confirmed');
  const charts = [].concat(rev, cons, flag);
  const recentCandles = candles.filter((s) => s.i >= n - 3 && s.status !== 'failed');
  const recentCharts = charts.filter((s) => s.status !== 'failed');

  // 점수
  let score = 0; const why = [];
  const add = (v, t) => { score += v; if (v) why.push({ v, t }); };
  if (ma.align === 'up') add(22, '정배열');
  else if (ma.align === 'down') add(-22, '역배열');
  if (ma.dir20 === 'up') add(12, '20일선 상향');
  else if (ma.dir20 === 'down') add(-12, '20일선 하향');
  if (ma.m20 != null) add(last.close > ma.m20 ? 6 : -6, last.close > ma.m20 ? '종가가 20일선 위' : '종가가 20일선 아래');
  if (ma.m60 != null) add(last.close > ma.m60 ? 4 : -4, last.close > ma.m60 ? '종가가 60일선 위' : '종가가 60일선 아래');
  let cs = 0;
  for (const s of recentCandles) {
    const sign = s.bias === 'bull' ? 1 : s.bias === 'bear' ? -1 : 0;
    const mult = s.status === 'confirmed' ? 1.4 : 1;
    cs += sign * 8 * s.weight * mult;
  }
  cs = clamp(cs, -20, 20); if (Math.abs(cs) >= 1) add(Math.round(cs), '최근 3봉 캔들 신호');
  let ps = 0;
  for (const s of recentCharts) {
    const sign = s.bias === 'bull' ? 1 : s.bias === 'bear' ? -1 : 0;
    ps += sign * (s.status === 'confirmed' ? 28 * s.weight : 10);
  }
  ps = clamp(ps, -35, 35); if (Math.abs(ps) >= 1) add(Math.round(ps), '차트 패턴');
  const recentCross = ma.crosses.filter((c) => c.i >= n - 8);
  for (const c of recentCross) add(c.bias === 'bull' ? 5 : -5, c.name);
  score = clamp(Math.round(score), -100, 100);
  const label = score >= 50 ? '상승 우위가 강함' : score >= 20 ? '상승 우위' : score > -20 ? '중립·관망' : score > -50 ? '하락 우위' : '하락 우위가 강함';

  // 주요 가격대
  const { H, L } = fractals(bars, 3, Math.max(0, n - 80));
  const c0 = last.close;
  const sup = [], res = [];
  H.forEach((p) => (p.p > c0 ? res : sup).push({ p: p.p, t: '이전 스윙 고점', i: p.i }));
  L.forEach((p) => (p.p < c0 ? sup : res).push({ p: p.p, t: '이전 스윙 저점', i: p.i }));
  [['m20', '20일선'], ['m60', '60일선'], ['m120', '120일선']].forEach(([k, t]) => {
    if (ma[k] != null) (ma[k] < c0 ? sup : res).push({ p: ma[k], t, ma: true });
  });
  sup.sort((a, b) => b.p - a.p); res.sort((a, b) => a.p - b.p);
  const levels = { support: sup.slice(0, 3), resistance: res.slice(0, 3) };

  // 체크리스트
  const dirSign = score >= 0 ? 1 : -1;
  const checklist = [];
  checklist.push({
    label: '추세',
    state: ma.align === 'na' ? 'na' : ((ma.align === 'up' && ma.dir20 === 'up') || (ma.align === 'down' && ma.dir20 === 'down')) ? 'ok' : ma.align === 'mixed' ? 'warn' : 'warn',
    text: ma.align === 'na' ? ma.alignText : ma.alignText + ' 20일선은 ' + ({ up: '상향', down: '하향', flat: '횡보', na: '판단 불가' }[ma.dir20]) + '입니다.',
  });
  const nearTxt = ma.near20 ? '20일선' : ma.near60 ? '60일선' : null;
  checklist.push({
    label: '위치', state: nearTxt ? 'ok' : 'warn',
    text: nearTxt ? '최근 3봉이 ' + nearTxt + ' 근처(±2%)에서 움직였습니다. 이동평균선 근처의 신호는 무게가 큽니다.' : '최근 3봉이 20·60일선에서 떨어져 있습니다. 이 구간의 신호는 무게가 작습니다.',
  });
  const sigList = [].concat(recentCandles.filter((s) => s.bias !== 'neutral'), recentCharts.filter((s) => s.bias !== 'neutral'));
  const aligned = sigList.filter((s) => (s.bias === 'bull' ? 1 : -1) === dirSign);
  checklist.push({
    label: '신호', state: !sigList.length ? 'bad' : aligned.length ? 'ok' : 'warn',
    text: !sigList.length ? '최근 3봉 안에 방향을 가진 캔들 신호나 진행 중인 차트 패턴이 없습니다.'
      : aligned.length ? '현재 우세 방향과 같은 신호: ' + aligned.map((s) => s.name).join(', ') + '.'
        : '신호가 있지만 우세 방향과 반대입니다: ' + sigList.map((s) => s.name).join(', ') + '.',
  });
  const conf = sigList.filter((s) => s.status === 'confirmed');
  const volOK = sigList.some((s) => s.vol && s.vol >= 1.5);
  const hasVol = bars.some((b) => b.volume > 0);
  checklist.push({
    label: '확인', state: conf.length && (volOK || !hasVol) ? 'ok' : conf.length ? 'warn' : sigList.length ? 'bad' : 'na',
    text: conf.length ? '확인된 신호: ' + conf.map((s) => s.name).join(', ') + (!hasVol ? '. 데이터에 거래량 열이 없어 거래량 확인은 하지 못했습니다.' : volOK ? '. 거래량도 평균의 1.5배 이상입니다.' : '. 다만 거래량 증가는 확인되지 않았습니다.')
      : sigList.length ? '아직 다음 봉 종가나 패턴 돌파로 확인되지 않았습니다. 확인 전 진입은 속임수에 약합니다.' : '확인할 신호가 없습니다.',
  });
  const stopSig = sigList.find((s) => s.stop != null);
  checklist.push({
    label: '손절 기준', state: stopSig ? 'ok' : 'warn',
    text: stopSig ? stopSig.name + ' 기준 ' + (stopSig.bias === 'bull' ? '저가 ' : '고가 ') + PX(stopSig.stop) + ' ' + (stopSig.bias === 'bull' ? '이탈' : '돌파') + ' 시 시나리오가 무효입니다.'
      : '패턴이 만든 명확한 기준가가 없습니다. 가까운 지지선(' + (levels.support[0] ? PX(levels.support[0].p) : '-') + ')을 기준으로 삼을 수 있습니다.',
  });

  // 해설
  const f = (x) => PX(x);
  const story = [];
  story.push({ t: '추세', x: ma.alignText + (ma.dist20 != null ? ' 종가는 20일선보다 ' + (ma.dist20 >= 0 ? '+' : '') + (ma.dist20 * 100).toFixed(1) + '% ' + (ma.dist20 >= 0 ? '위' : '아래') + '에 있습니다.' : '') });
  if (recentCross.length) story.push({ t: '이동평균 교차', x: recentCross.map((c) => c.name).join(' / ') + '. 교차는 늦게 나오는 신호라 단독으로 쓰지 않습니다.' });
  const rc = candles.filter((s) => s.i >= n - 3);
  story.push({ t: '최근 3봉', x: rc.length ? rc.map((s) => s.name + ': ' + s.desc).join(' ') : '뚜렷한 캔들 패턴이 없습니다. 이럴 때는 신호가 없다는 것이 정보입니다.' });
  if (recentCharts.length) story.push({ t: '차트 패턴', x: recentCharts.map((s) => s.name + ': ' + s.desc).join(' ') });
  else story.push({ t: '차트 패턴', x: '최근 구간에서 쌍봉·쌍바닥·헤드앤숄더·삼각수렴·깃발·박스권 중 기준을 충족한 패턴이 없습니다.' });
  const vr = volAt(bars, ind, li);
  if (vr) story.push({ t: '거래량', x: '마지막 봉 거래량은 직전 20일 평균의 ' + vr.toFixed(1) + '배입니다.' + (vr >= 1.5 ? ' 돌파나 반전 신호에 힘이 실렸는지 볼 수 있는 수준입니다.' : '') });
  const r1 = levels.resistance[0], s1 = levels.support[0];
  story.push({
    t: '시나리오',
    x: (r1 ? '위쪽: 종가가 ' + f(r1.p) + '(' + r1.t + ')을 넘으면 상승 시나리오가 강해집니다. ' : '')
      + (s1 ? '아래쪽: 종가가 ' + f(s1.p) + '(' + s1.t + ')을 깨면 하락 시나리오가 강해집니다.' : ''),
  });

  return { bars, dec, notice, ind, ma, candles, charts, recentCandles, recentCharts, score, why, label, levels, checklist, story, crosses: ma.crosses };
}

/* ---------- CSV 읽기 ---------- */
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  const delim = (text.split('\n')[0].match(/\t/g) || []).length ? '\t' : ',';
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = []; let cur = '', q = false;
    for (let k = 0; k < line.length; k++) {
      const ch = line[k];
      if (ch === '"') q = !q;
      else if (ch === delim && !q) { cells.push(cur); cur = ''; }
      else cur += ch;
    }
    cells.push(cur);
    rows.push(cells.map((s) => s.trim()));
  }
  const num = (s) => parseFloat(String(s).replace(/[,\s원$]/g, '').replace(/[KkMm]$/, ''));
  const hdr = rows[0].map((s) => s.toLowerCase());
  const has = hdr.some((h) => /date|날짜|일자|open|시가|close|종가/.test(h));
  let map = { date: 0, open: 1, high: 2, low: 3, close: 4, volume: 5 };
  let body = rows;
  if (has) {
    const find = (re) => hdr.findIndex((h) => re.test(h));
    map = {
      date: find(/date|날짜|일자|time/), open: find(/open|시가|오픈/), high: find(/high|고가|높음|최고/),
      low: find(/low|저가|낮음|최저/), close: find(/^close|종가|adj|^가격|^price/), volume: find(/vol|거래량/),
    };
    if (map.close < 0) map.close = find(/close|종가/);
    body = rows.slice(1);
    if ([map.open, map.high, map.low, map.close].some((v) => v < 0)) return [];
    if (map.date < 0) map.date = 0;
  }
  const ymd = (s) => { const m = String(s).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/); return m ? m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0') : String(s); };
  let out = body.map((r) => ({
    date: ymd(r[map.date]), open: num(r[map.open]), high: num(r[map.high]), low: num(r[map.low]), close: num(r[map.close]),
    volume: map.volume >= 0 ? num(r[map.volume]) : 0,
  })).filter((r) => [r.open, r.high, r.low, r.close].every(Number.isFinite));
  // 최신순이면 뒤집기
  const d0 = Date.parse(String(out[0] && out[0].date)), d1 = Date.parse(String(out[out.length - 1] && out[out.length - 1].date));
  if (Number.isFinite(d0) && Number.isFinite(d1) && d0 > d1) out = out.reverse();
  return out;
}

root.Engine = { analyze, parseCSV, sma, sanitize, indicators };
if (typeof module !== 'undefined') module.exports = root.Engine;
})(typeof window !== 'undefined' ? window : globalThis);
