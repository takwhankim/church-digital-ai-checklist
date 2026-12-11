// 검색 결과를 가져오는 Vercel 서버 함수입니다.
// 네이버 지도에서 찾기: 네이버 검색 페이지를 직접 가져옵니다. 키가 필요 없고 비용이 들지 않습니다.
// 구글에서 찾기: SerpAPI로 가져옵니다. 키는 환경 변수 SERPAPI_API_KEY에서만 읽습니다.
// AI에게 물어보기: SerpAPI 구글 AI 개요를 가져옵니다. 동네 근처 교회 추천에 AI가 답한 내용을 돌려줍니다.
// 제미나이에게 물어보기: 구글 AI 스튜디오 제미나이 API로 가져옵니다. 키는 환경 변수 GEMINI_API_KEY에서만 읽습니다.
// 키가 없으면 구글과 AI는 {configured:false}를 돌려줍니다. 키를 파일, 대화창, 로그에 적지 않습니다.

function stripTags(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, '|')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

// 주소에 들어가는 URL은 %EC%9D%BC 같은 인코딩을 한글로 풀어서 보여줍니다.
// 풀 수 없는 주소는 그대로 둡니다.
function decodeUrl(s) {
  try {
    return decodeURIComponent(String(s || ''));
  } catch (e) {
    return String(s || '');
  }
}

async function fetchNaverHtml(query) {
  const url = 'https://search.naver.com/search.naver?query=' + encodeURIComponent(query);
  const r = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      'Accept-Language': 'ko-KR,ko;q=0.9'
    }
  });
  if (!r.ok) return null;
  return await r.text();
}

// 네이버 검색 페이지에서 플레이스(지도) 결과를 순서대로 뽑습니다.
// 각 장소는 map.naver.com place 링크로 구분됩니다. 거리(km)는 보는 사람 위치마다 달라서 빼고,
// 동네 이름, 도로명 주소, 전화번호만 남깁니다.
function parseNaverPlaces(htmlText) {
  const idRe = /map\.naver\.com\/p\/search\/[^"']*\/place\/(\d+)/g;
  const ids = [];
  let m;
  while ((m = idRe.exec(htmlText)) !== null) {
    if (ids.indexOf(m[1]) === -1) ids.push(m[1]);
  }
  const poss = ids
    .map(function (pid) { return { pid: pid, pos: htmlText.indexOf('place/' + pid) }; })
    .filter(function (x) { return x.pos >= 0; })
    .sort(function (a, b) { return a.pos - b.pos; });
  const places = [];
  for (let i = 0; i < poss.length; i++) {
    const start = poss[i].pos;
    const end = (i + 1 < poss.length) ? poss[i + 1].pos : start + 4000;
    const seg = htmlText.slice(start, end);
    const text = stripTags(seg);
    const parts = text.split('|').map(function (p) { return p.trim(); }).filter(Boolean);
    while (parts.length && (/place\/\d/.test(parts[0]) || parts[0].indexOf('?') === 0 || /^https?:/.test(parts[0]))) parts.shift();
    if (!parts.length) continue;
    const nameParts = [];
    const phoneIdx = parts.findIndex(function (p) { return /^\d{2,3}-\d{3,4}-\d{4}$/.test(p) || /^0507-\d{4}-\d{4}$/.test(p); });
    if (phoneIdx >= 2) {
      // 이름은 전화번호 앞, 종류(개신교 등) 앞까지입니다. 지점 이름이 앞에 붙기도 합니다.
      for (let j = 0; j < phoneIdx - 1; j++) nameParts.push(parts[j]);
    } else {
      const locIdx = parts.indexOf('현재 위치에서');
      if (locIdx >= 2) {
        for (let j = 0; j < locIdx - 1; j++) nameParts.push(parts[j]);
      } else if (parts.length) {
        nameParts.push(parts[0]);
      }
    }
    const name = nameParts.join(' ');
    if (!name) continue;
    const phonePart = phoneIdx >= 0 ? parts[phoneIdx] : '';
    const phone = phonePart || '';
    const detailIdx = parts.indexOf('상세주소');
    const neighborhood = detailIdx > 0 ? parts[detailIdx - 1] : '';
    const roadM = seg.match(/data-line-description="([^"]+)"/);
    let road = roadM ? decodeEntities(roadM[1]) : '';
    if (road && name && road.endsWith(' ' + name)) road = road.slice(0, road.length - name.length - 1).trim();
    const addrParts = [];
    if (neighborhood) addrParts.push(neighborhood);
    if (road) addrParts.push(road);
    if (phone) addrParts.push(phone);
    places.push({ title: name, address: addrParts.join(' · '), placeId: poss[i].pid });
    if (places.length >= 6) break;
  }
  return places;
}

// 네이버 검색 페이지에서 웹사이트 결과를 순서대로 뽑습니다.
// 웹사이트 링크는 data-nlog-area="urB_coR.w.link" 로 구분되고, cr_rank_legacy가 순서입니다.
function parseNaverWeb(htmlText) {
  const re = /<a[^>]*href="(https?:\/\/[^"]+)"[^>]*data-nlog-area="urB_coR\.w\.link"[^>]*data-nlog-params="\{[^"]*?cr_rank_legacy[^"]*?&quot;(\d+)&quot;[^"]*?\}"[^>]*>([\s\S]*?)<\/a>/g;
  const seen = {};
  let m;
  while ((m = re.exec(htmlText)) !== null) {
    const url = m[1];
    const rank = parseInt(m[2], 10);
    let title = m[3].replace(/<[^>]*>/g, '').trim().replace(/새 창 열림/g, '').trim();
    title = decodeEntities(title);
    if (title && !(rank in seen)) seen[rank] = { title: title, url: url };
  }
  return Object.keys(seen).sort(function (a, b) { return a - b; }).map(function (k) { return seen[k]; });
}

// 구글 AI 개요에서 답한 내용과 추천한 교회 이름을 순서대로 뽑습니다.
// 추천 목록은 AI 개요의 목록 항목 제목에서 먼저 찾고, 없으면 본문에서 교회 이름을 찾습니다.
// AI 개요가 없으면 null을 돌려줍니다.
function parseAiOverview(data) {
  const ov = data && data.ai_overview;
  if (!ov) return null;
  const parts = [];
  const listChurches = [];
  if (Array.isArray(ov.text_blocks)) {
    ov.text_blocks.forEach(function (b) {
      if (!b) return;
      if (typeof b.snippet === 'string' && b.snippet.trim()) parts.push(b.snippet.trim());
      if (typeof b.text === 'string' && b.text.trim()) parts.push(b.text.trim());
      if (Array.isArray(b.list)) {
        b.list.forEach(function (li) {
          if (!li) return;
          const t = [li.title, li.snippet, li.text].filter(function (x) { return typeof x === 'string' && x.trim(); }).join(' ').trim();
          if (t) parts.push(t);
          if (typeof li.title === 'string') {
            const m = li.title.match(/([가-힣]{2,20}교회)/);
            if (m && m[1] !== '교회' && listChurches.indexOf(m[1]) === -1) listChurches.push(m[1]);
          }
        });
      }
    });
  }
  if (typeof ov.text === 'string' && ov.text.trim()) parts.push(ov.text.trim());
  let text = parts.join('\n').trim();
  if (!text) return null;
  if (text.length > 1200) text = text.slice(0, 1200).trim();
  let churches = listChurches;
  if (!churches.length) {
    churches = [];
    const re = /([가-힣]{2,20}교회)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = m[1];
      if (n === '교회') continue;
      if (churches.indexOf(n) === -1) churches.push(n);
    }
  }
  // 교단 이름이나 종류 이름만으로는 특정 교회가 아니어서 추천 목록에서 뺍니다.
  const generic = ['예수교대한성결교회', '기독교대한성결교회', '감리교회', '성결교회', '장로교회', '침례교회', '순복음교회', '오순절교회', '대형교회', '소형교회', '중형교회'];
  churches = churches.filter(function (n) { return generic.indexOf(n) === -1; });
  if (!churches.length) return null;
  return { text: text, churches: churches };
}

// 제미나이에게 동네 근처 교회를 물어봅니다. 키는 환경 변수 GEMINI_API_KEY에서만 읽습니다.
// 답에서 교회 이름을 순서대로 뽑습니다.
async function geminiSearch(q) {
  const gkey = process.env.GEMINI_API_KEY;
  if (!gkey) return { ok: false, configured: false };
  const prompt = '다음 질문에 답해줘. 교회 이름만 번호 순서대로 알려줘.\n' + q;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 8000);
    let r;
    try {
      r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': gkey },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 200, temperature: 0.2 } }),
        signal: ctrl.signal
      });
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) {
      let detail = '';
      try { detail = (await r.text()).slice(0, 300); } catch (e) {}
      console.error('gemini error', r.status, detail);
      return { ok: false, error: 'gemini error', status: r.status, detail: detail };
    }
    const data = await r.json();
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
    const text = Array.isArray(parts) ? parts.map(function (p) { return p.text || ''; }).join('\n').trim() : '';
    if (!text) return { ok: false, error: 'no answer' };
    const generic = ['예수교대한성결교회', '기독교대한성결교회', '감리교회', '성결교회', '장로교회', '침례교회', '순복음교회', '오순절교회', '대형교회', '소형교회', '중형교회'];
    const churches = [];
    const re = /([가-힣]{2,20}교회)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = m[1];
      if (n === '교회') continue;
      if (generic.indexOf(n) !== -1) continue;
      if (churches.indexOf(n) === -1) churches.push(n);
    }
    return {
      ok: true,
      kind: 'gemini',
      engine: 'gemini',
      query: q,
      text: text.length > 1200 ? text.slice(0, 1200).trim() : text,
      churches: churches,
      items: churches.map(function (n) { return { title: n, address: '', description: '' }; }),
      total: churches.length
    };
  } catch (e) {
    return { ok: false, error: 'fetch failed' };
  }
}

async function naverSearch(q, area) {
  const htmlText = await fetchNaverHtml(q);
  if (!htmlText) return { ok: false, error: 'fetch failed' };
  const places = parseNaverPlaces(htmlText);
  const web = parseNaverWeb(htmlText);
  let targetRank = null;
  let targetId = null;
  if (area) {
    try {
      const htmlArea = await fetchNaverHtml(area + ' ' + q);
      if (htmlArea) {
        const areaPlaces = parseNaverPlaces(htmlArea);
        if (areaPlaces.length) {
          targetId = areaPlaces[0].placeId;
          const idx = places.findIndex(function (p) { return p.placeId === targetId; });
          if (idx >= 0) targetRank = idx + 1;
        }
      }
    } catch (e) {
      // 동네 이름으로 찾는 데 실패해도 이름만으로 찾은 결과는 그대로 보여줍니다.
    }
  }
  const sections = [];
  if (places.length) {
    sections.push({
      heading: '플레이스',
      numbered: true,
      items: places.map(function (p) { return { title: p.title, address: p.address }; })
    });
  }
  if (web.length) {
    sections.push({
      heading: '웹사이트',
      numbered: true,
      items: web.slice(0, 5).map(function (w) {
        return { title: w.title, address: decodeUrl(w.url.replace(/^https?:\/\//, '')) };
      })
    });
  }
  return {
    ok: true,
    kind: 'local',
    engine: 'naver-direct',
    query: q,
    total: places.length,
    items: places.map(function (p) { return { title: p.title, address: p.address }; }),
    sections: sections,
    targetRank: targetRank,
    targetId: targetId
  };
}

// 홈페이지 첫 화면을 직접 가져와서 확인합니다. 글자로 된 내용만 볼 수 있습니다.
// 이미지 안에만 있는 글자(예: 히어로 배너 속 예배 시간)는 읽지 못합니다.
async function homeCheck(rawUrl, name, area) {
  let url = String(rawUrl || '').trim();
  if (!url) return { ok: false, error: 'no url' };
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let text = '';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 8000);
    let r;
    try {
      r = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          'Accept-Language': 'ko-KR,ko;q=0.9'
        },
        signal: ctrl.signal,
        redirect: 'follow'
      });
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) return { ok: false, error: 'http ' + r.status };
    const html = await r.text();
    // script/style을 빼고 태그를 지워 글자만 남깁니다.
    const noScript = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
    text = decodeEntities(noScript.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  } catch (e) {
    return { ok: false, error: 'fetch failed' };
  }
  if (!text) return { ok: false, error: 'no text' };
  const hasName = name ? text.indexOf(name) !== -1 : false;
  const hasArea = area ? text.indexOf(area) !== -1 : false;
  // 예배 시간: "예배" 근처에 시간(9:00, 11시 등)이 있는지 봅니다.
  let hasTime = false;
  const timeRe = /(주일|수요|금요|새벽|예배)[^。\n]{0,60}?(\d{1,2}:\d{2}|\d{1,2}\s*시)/;
  if (timeRe.test(text)) hasTime = true;
  return {
    ok: true,
    kind: 'home',
    engine: 'direct',
    query: url,
    hasName: hasName,
    hasTime: hasTime,
    hasArea: hasArea,
    snippet: text.slice(0, 600)
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const kind = req.query && req.query.kind ? String(req.query.kind) : 'web';
  const q = String(req.query && req.query.q ? req.query.q : '').trim();
  const area = String(req.query && req.query.area ? req.query.area : '').trim();
  if (!q) {
    return res.status(400).json({ configured: true, ok: false, error: 'missing query' });
  }
  if (kind === 'local') {
    try {
      const result = await naverSearch(q, area);
      if (!result.ok) {
        return res.status(200).json({ configured: true, ok: false, error: result.error || 'fetch failed' });
      }
      return res.status(200).json(Object.assign({ configured: true }, result));
    } catch (e) {
      console.error('naver fetch failed');
      return res.status(200).json({ configured: true, ok: false, error: 'fetch failed' });
    }
  }
  if (kind === 'gemini') {
    const result = await geminiSearch(q);
    if (!result.ok && result.configured === false) {
      return res.status(200).json({ configured: false });
    }
    if (!result.ok) {
      return res.status(200).json({ configured: true, ok: false, error: result.error || 'fetch failed', status: result.status || null, detail: result.detail || null });
    }
    return res.status(200).json(Object.assign({ configured: true }, result));
  }
  if (kind === 'home') {
    // 홈페이지 주소로 직접 가져와 첫 화면 글자를 확인합니다. 키가 필요 없습니다.
    const name = String(req.query && req.query.name ? req.query.name : '').trim();
    const result = await homeCheck(q, name, area);
    if (!result.ok) {
      return res.status(200).json({ configured: true, ok: false, error: result.error || 'fetch failed' });
    }
    return res.status(200).json(Object.assign({ configured: true }, result));
  }
  const key = process.env.SERPAPI_API_KEY;
  if (!key) {
    return res.status(200).json({ configured: false });
  }
  if (kind === 'ai') {
    // 구글 AI 개요는 검색 결과에 바로 들어 있을 때도 있고, page_token으로 따로 가져와야 할 때도 있습니다.
    // page_token은 1분 안에 써야 해서 바로 두 번째로 가져옵니다.
    // AI 개요가 없을 때는 구글이 이 질문에 보여주는 일반 검색 결과를 대신 가져옵니다.
    const base = 'https://serpapi.com/search.json?hl=ko&gl=kr&location=South Korea&api_key=' + encodeURIComponent(key);
    try {
      const r = await fetch(base + '&engine=google&q=' + encodeURIComponent(q) + '&num=5');
      if (!r.ok) {
        return res.status(200).json({ configured: true, ok: false, status: r.status });
      }
      const data = await r.json();
      if (data.error) {
        return res.status(200).json({ configured: true, ok: false, error: 'search error' });
      }
      let parsed = parseAiOverview(data);
      if (!parsed && data.ai_overview && data.ai_overview.page_token) {
        const r2 = await fetch(base + '&engine=google_ai_overview&page_token=' + encodeURIComponent(data.ai_overview.page_token));
        if (r2.ok) {
          const data2 = await r2.json();
          if (!data2.error) parsed = parseAiOverview(data2);
        }
      }
      if (parsed) {
        return res.status(200).json({
          configured: true,
          ok: true,
          kind: 'ai',
          engine: 'google',
          query: q,
          overview: true,
          text: parsed.text,
          churches: parsed.churches,
          items: parsed.churches.map(function (n) { return { title: n, address: '', description: '' }; }),
          sections: [{ heading: 'AI가 추천한 교회', numbered: true, items: parsed.churches.map(function (n) { return { title: n, address: '' }; }) }],
          total: parsed.churches.length
        });
      }
      let raw = [];
      if (Array.isArray(data.local_results) && data.local_results.length > 0) {
        raw = data.local_results;
      } else if (Array.isArray(data.organic_results)) {
        raw = data.organic_results;
      }
      if (!raw.length) {
        return res.status(200).json({ configured: true, ok: false, error: 'no ai overview' });
      }
      const items = raw.slice(0, 5).map(function (it) {
        return {
          title: stripTags(it.title),
          address: stripTags(it.address || ''),
          description: stripTags(it.snippet || it.description || '')
        };
      });
      const generic = ['예수교대한성결교회', '기독교대한성결교회', '감리교회', '성결교회', '장로교회', '침례교회', '순복음교회', '오순절교회', '대형교회', '소형교회', '중형교회'];
      const churches = [];
      items.forEach(function (it) {
        const hay = (it.title || '') + ' ' + (it.description || '') + ' ' + (it.address || '');
        const re = /([가-힣]{2,20}교회)/g;
        let m;
        while ((m = re.exec(hay)) !== null) {
          const n = m[1];
          if (n === '교회') continue;
          if (generic.indexOf(n) !== -1) continue;
          if (churches.indexOf(n) === -1) churches.push(n);
        }
      });
      return res.status(200).json({
        configured: true,
        ok: true,
        kind: 'ai',
        engine: 'google',
        query: q,
        overview: false,
        text: null,
        churches: churches,
        items: items,
        total: items.length
      });
    } catch (e) {
      console.error('ai fetch failed');
      return res.status(200).json({ configured: true, ok: false, error: 'fetch failed' });
    }
  }
  const url = 'https://serpapi.com/search.json?engine=google&q=' + encodeURIComponent(q) + '&num=5&hl=ko&gl=kr&location=South Korea&api_key=' + encodeURIComponent(key);
  try {
    const r = await fetch(url);
    if (!r.ok) {
      return res.status(200).json({ configured: true, ok: false, status: r.status });
    }
    const data = await r.json();
    if (data.error) {
      return res.status(200).json({ configured: true, ok: false, error: 'search error' });
    }
    let raw = [];
    if (Array.isArray(data.local_results) && data.local_results.length > 0) {
      raw = data.local_results;
    } else if (Array.isArray(data.organic_results)) {
      raw = data.organic_results;
    }
    const items = raw.slice(0, 5).map(function (it) {
      return {
        title: stripTags(it.title),
        address: stripTags(it.address || ''),
        description: stripTags(it.snippet || it.description || '')
      };
    });
    const total = data.search_information && typeof data.search_information.total_results === 'number'
      ? data.search_information.total_results
      : items.length;
    return res.status(200).json({
      configured: true,
      ok: true,
      kind: kind,
      engine: 'google',
      query: q,
      total: total,
      items: items
    });
  } catch (e) {
    console.error('search fetch failed');
    return res.status(200).json({ configured: true, ok: false, error: 'fetch failed' });
  }
};
