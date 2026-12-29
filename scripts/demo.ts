import type { CatalogTrack, MusicArchData } from '../src/types/music';

// All names, counts and dates are synthetic. No platform IDs, lyrics or media.
const titles = [
  '折光码头', '漫游信笺', '未寄出的蓝', '潮汐列车', '冬夜底片', '云层编号',
  '沙洲电台', '月面来风', '珊瑚坐标', '薄荷航线', '日落标本', '雾中投影',
];
const albums = ['纸上群岛', '低空航行', '深蓝时区', '黄昏散步', '远山索引'];
const artists = ['琥珀频段', '纸月实验室', '南岸观测站', '零号航船', '细雨邮局'];
const snapshotDate = '2024-04-30';

export function demoData(): MusicArchData {
  const tracks: CatalogTrack[] = albums.flatMap((album, i) => titles.map((title, j) => {
    const n = i * titles.length + j;
    return {
      id: `demo:${n}`, source: 'demo' as const, sourceId: '',
      title: `${title} · ${String(i + 1).padStart(2, '0')}`, artist: artists[(j + i) % artists.length],
      album, durationMs: (128 + (n * 47) % 180) * 1000,
      coverUrl: `img/demo-${n}.svg`, playlists: ['demo', n % 2 ? 'dawn' : 'dusk'],
      neteaseStatus: '', playbackMode: 'unavailable' as const, bilibili: null, fallbacks: [],
    };
  }));
  const playlists = [['demo', '示例曲库'], ['dawn', '晨间漫游'], ['dusk', '黄昏来信']].map(([id, name]) => ({
    id, name, kind: 'local' as const, source: 'demo', trackCount: tracks.filter(t => t.playlists.includes(id)).length,
  }));
  const rows = tracks.map(({ title, artist, durationMs }, i) => {
    const plays = 1 + (i * 13) % 19;
    return { title, artist, plays, listenMs: durationMs * plays };
  });
  const daily = rows.map(({ plays, listenMs }, i) => ({
    date: new Date(Date.UTC(2024, 2, i + 2)).toISOString().slice(0, 10), plays, listenMs,
  }));
  const sum = (items: typeof daily) => ({
    plays: items.reduce((n, row) => n + row.plays, 0),
    listenMs: items.reduce((n, row) => n + row.listenMs, 0),
  });
  const monthly = ['2024-03', '2024-04'].map(month => {
    const days = daily.filter(d => d.date.startsWith(month));
    return { month, activeDays: days.length, ...sum(days) };
  });
  const totals = { totalPlays: sum(daily).plays, totalListenMs: sum(daily).listenMs };
  return {
    meta: {
      snapshotDate,
      counts: {
        trackCount: tracks.length, playlistCount: playlists.length, statTrackCount: rows.length,
        activeDays: daily.length, unavailableCount: tracks.length, neteaseDirectCount: 0,
        biliFallbackCount: 0, bilibiliDirectCount: 0,
      },
    },
    catalog: { snapshotDate, playlists, tracks },
    stats: {
      snapshotDate, daily, monthly,
      cumulativeSummary: { trackCount: rows.length, ...totals },
      bucketSummary: { activeDays: daily.length, startDate: daily[0].date, endDate: snapshotDate, ...totals },
      leaderboardByPlays: [...rows].sort((a, b) => b.plays - a.plays)
        .map(({ title, artist, plays }, i) => ({ rank: i + 1, title, artist, playCount: plays })),
      leaderboardByDuration: [...rows].sort((a, b) => b.listenMs - a.listenMs)
        .map(({ title, artist, listenMs }, i) => ({ rank: i + 1, title, artist, totalListenMs: listenMs })),
    },
  };
}

// A small generative print series for the wall. No imported cover artwork.
export function cover(n: number): string {
  const palettes = [
    ['#1b3343', '#669b9c', '#fbda93'], ['#422137', '#d05345', '#ffd4ac'],
    ['#f8dfbf', '#e66940', '#342a43'], ['#222348', '#6c6cbe', '#ffaf97'],
    ['#1c3f3a', '#88b57e', '#ffdfaa'], ['#f5b670', '#b24441', '#52293c'],
    ['#132748', '#5483bd', '#e5ece5'], ['#ede5d5', '#78a6aa', '#15363f'],
  ];
  const [bg, mid, ink] = palettes[n % palettes.length];
  const x = 90 + (n * 83) % 220;
  const y = 102 + (n * 67) % 156;
  const landscape = Array.from({ length: 9 }, (_, i) => {
    const h = 205 + i * 20;
    const lift = 30 + (n * 31 + i * 19) % 128;
    return `<path d="M0 ${h} Q100 ${h - lift} 200 ${h} T400 ${h} V420H0Z" fill="${bg}" opacity=".5" stroke="${ink}" stroke-width="2"/>`;
  }).join('');
  const rings = Array.from({ length: 14 }, (_, i) =>
    `<circle cx="${x}" cy="${y}" r="${95 + i * 10}" fill="none" stroke="${ink}" opacity=".6" stroke-width="3"/>`
  ).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
    <defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${bg}"/><stop offset="1" stop-color="${mid}"/></linearGradient></defs>
    <rect width="400" height="400" fill="url(#g)"/>
    <circle cx="${x}" cy="${y}" r="${65 + n % 28}" fill="${ink}"/>
    ${n % 3 === 1 ? rings : landscape}
    <g fill="${ink}" font-family="monospace" font-weight="bold">
      <text x="22" y="36" font-size="14" letter-spacing="4">M / A</text>
      <text x="376" y="374" text-anchor="end" font-size="48">${String(n + 1).padStart(2, '0')}</text>
    </g></svg>`;
}
