// 네이버 검색 API를 부르는 Vercel 서버 함수입니다.
// NAVER API HUB(네이버 클라우드 플랫폼) 방식을 씁니다.
// 호스트: https://naverapihub.apigw.ntruss.com
// 지역 검색: GET /search/v1/local (display 1~5)
// 웹문서 검색: GET /search/v1/webkr
// 인증 헤더: X-NCP-APIGW-API-KEY-ID, X-NCP-APIGW-API-KEY
// 키는 환경 변수 NAVER_CLIENT_ID, NAVER_CLIENT_SECRET에서만 읽습니다.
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
  const id = process.env.NAVER_CLIENT_ID;
  const secret = process.env.NAVER_CLIENT_SECRET;
  if (!id || !secret) {
    return res.status(200).json({ configured: false });
  }
  const kind = req.query && req.query.kind === 'local' ? 'local' : 'web';
  const q = String(req.query && req.query.q ? req.query.q : '').trim();
  if (!q) {
    return res.status(400).json({ configured: true, ok: false, error: 'missing query' });
  }
  const endpoint = kind === 'local'
    ? 'https://naverapihub.apigw.ntruss.com/search/v1/local'
    : 'https://naverapihub.apigw.ntruss.com/search/v1/webkr';
  const url = endpoint + '?query=' + encodeURIComponent(q) + '&display=5&format=json';
  try {
    const r = await fetch(url, {
      headers: {
        'X-NCP-APIGW-API-KEY-ID': id,
        'X-NCP-APIGW-API-KEY': secret
      }
    });
    if (!r.ok) {
      return res.status(200).json({ configured: true, ok: false, status: r.status });
    }
    const data = await r.json();
    const items = (data.items || []).map(function (it) {
      if (kind === 'local') {
        return {
          title: stripTags(it.title),
          address: stripTags(it.roadAddress || it.address),
          description: stripTags(it.category || '')
        };
      }
      return {
        title: stripTags(it.title),
        address: '',
        description: stripTags(it.description)
      };
    });
    return res.status(200).json({
      configured: true,
      ok: true,
      kind: kind,
      query: q,
      total: typeof data.total === 'number' ? data.total : items.length,
      items: items
    });
  } catch (e) {
    console.error('naver search fetch failed');
    return res.status(200).json({ configured: true, ok: false, error: 'fetch failed' });
  }
};
