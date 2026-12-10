// 검색 결과를 SerpAPI로 가져오는 Vercel 서버 함수입니다.
// 지도에서 찾기: engine=naver (네이버 검색 결과)
// 동네에서 찾기: engine=google (구글 검색 결과)
// 키는 환경 변수 SERPAPI_API_KEY에서만 읽습니다.
// 키가 없으면 {configured:false}를 돌려줍니다. 키를 파일, 대화창, 로그에 적지 않습니다.

function stripTags(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.SERPAPI_API_KEY;
  if (!key) {
    return res.status(200).json({ configured: false });
  }
  const kind = req.query && req.query.kind === 'local' ? 'local' : 'web';
  const q = String(req.query && req.query.q ? req.query.q : '').trim();
  if (!q) {
    return res.status(400).json({ configured: true, ok: false, error: 'missing query' });
  }
  const engine = kind === 'local' ? 'naver' : 'google';
  const param = kind === 'local' ? 'query' : 'q';
  const url = 'https://serpapi.com/search.json?engine=' + engine + '&' + param + '=' + encodeURIComponent(q) + '&num=5&api_key=' + encodeURIComponent(key);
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
      engine: engine,
      query: q,
      total: total,
      items: items
    });
  } catch (e) {
    console.error('search fetch failed');
    return res.status(200).json({ configured: true, ok: false, error: 'fetch failed' });
  }
};
