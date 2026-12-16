import { escapeHtml, type Locale } from "./html.ts";

interface XhsCardSpec {
  readonly id: string;
  readonly kind: "pick" | "ad" | "noise";
  readonly rank?: number;
  readonly score?: string;
  readonly ratio: "tall" | "portrait" | "square";
  readonly mediaBadge?: string;
  readonly palette: readonly [string, string, string];
  readonly artKind:
    | "coat"
    | "film"
    | "shirt"
    | "arch"
    | "cafe"
    | "silk"
    | "camera"
    | "knit"
    | "sunlight"
    | "vinyl"
    | "ad-spf"
    | "ad-whitening"
    | "ad-gym"
    | "noise-rant"
    | "ad-clinic";
  readonly titleZh: string;
  readonly titleEn: string;
  readonly authorZh: string;
  readonly authorEn: string;
  readonly avatarInitials: string;
  readonly avatarBg: string;
  readonly likes: string;
  readonly tagZh: string;
  readonly tagEn: string;
}

const XHS_CARDS: readonly XhsCardSpec[] = [
  {
    id: "c1",
    kind: "pick",
    rank: 1,
    score: "9.8",
    ratio: "tall",
    mediaBadge: "35mm",
    palette: ["#e7dfd5", "#c8b6a2", "#3b3028"],
    artKind: "coat",
    titleZh: "秋冬燕麦大衣松弛感｜巴黎街拍极简配色公式",
    titleEn: "Oatmeal wool coat styling — effortless Paris street palette",
    authorZh: "林屿 Lin",
    authorEn: "Lin Studio",
    avatarInitials: "林",
    avatarBg: "#8f7560",
    likes: "2.4万",
    tagZh: "极简穿搭",
    tagEn: "Minimalist",
  },
  {
    id: "ad1",
    kind: "ad",
    ratio: "square",
    palette: ["#ffe066", "#ff6b6b", "#c92a2a"],
    artKind: "ad-spf",
    titleZh: "【限时2折】全网疯抢防晒霜！今天拍一发三错过等一年",
    titleEn: "[80% OFF] Viral sunscreen flash sale! Buy 1 get 3 today only",
    authorZh: "好物严选官号",
    authorEn: "FlashDeals Co.",
    avatarInitials: "广",
    avatarBg: "#ef4444",
    likes: "128",
    tagZh: "广告",
    tagEn: "Ad",
  },
  {
    id: "c2",
    kind: "pick",
    rank: 2,
    score: "9.7",
    ratio: "portrait",
    mediaBadge: "1/6",
    palette: ["#cad8de", "#7e99a8", "#1e2c36"],
    artKind: "film",
    titleZh: "Portra 400｜阴天海边的清冷电影感人像调色",
    titleEn: "Portra 400 — overcast coastal portrait color grading",
    authorZh: "胶片纪事",
    authorEn: "Film Journal",
    avatarInitials: "胶",
    avatarBg: "#4a6b7c",
    likes: "3.1万",
    tagZh: "胶片人像",
    tagEn: "Film Portrait",
  },
  {
    id: "c3",
    kind: "pick",
    rank: 3,
    score: "9.6",
    ratio: "portrait",
    mediaBadge: "1/5",
    palette: ["#f3f1ed", "#d8d3c8", "#232325"],
    artKind: "shirt",
    titleZh: "Clean Fit 白衬衫叠穿｜三件基础款穿出杂志感",
    titleEn: "Clean Fit white shirt layering — 3 staples, editorial feel",
    authorZh: "周几一",
    authorEn: "Jiyi Zhou",
    avatarInitials: "周",
    avatarBg: "#334155",
    likes: "1.8万",
    tagZh: "极简穿搭",
    tagEn: "Clean Fit",
  },
  {
    id: "noise1",
    kind: "noise",
    ratio: "square",
    palette: ["#e5e7eb", "#cbd5e1", "#475569"],
    artKind: "noise-rant",
    titleZh: "家人们谁懂啊，今天外卖又洒了无语死了避雷",
    titleEn: "Ugh my lunch spilled again today, worst delivery ever",
    authorZh: "随便发发88",
    authorEn: "RandomPost88",
    avatarInitials: "随",
    avatarBg: "#94a3b8",
    likes: "19",
    tagZh: "水贴",
    tagEn: "Off-topic",
  },
  {
    id: "c4",
    kind: "pick",
    rank: 4,
    score: "9.6",
    ratio: "tall",
    mediaBadge: "▶",
    palette: ["#d9d7d2", "#8e8d8a", "#171717"],
    artKind: "arch",
    titleZh: "黑白光影人像｜利用美术馆窗格拍出建筑线条感",
    titleEn: "Monochrome gallery portraits using natural window geometry",
    authorZh: "阿澈摄影",
    authorEn: "Che Photo",
    avatarInitials: "澈",
    avatarBg: "#27272a",
    likes: "4.6万",
    tagZh: "光影构图",
    tagEn: "Monochrome",
  },
  {
    id: "ad2",
    kind: "ad",
    ratio: "portrait",
    palette: ["#ffd6e7", "#ff4d94", "#9d174d"],
    artKind: "ad-whitening",
    titleZh: "9.9元全身冷白皮贴！学生党闭眼冲不黑返现",
    titleEn: "$1.99 instant glow patches! Sponsored beauty mega deal",
    authorZh: "美妆折扣站",
    authorEn: "GlowPromo",
    avatarInitials: "赞",
    avatarBg: "#ec4899",
    likes: "64",
    tagZh: "赞助",
    tagEn: "Sponsored",
  },
  {
    id: "c5",
    kind: "pick",
    rank: 5,
    score: "9.5",
    ratio: "portrait",
    mediaBadge: "1/8",
    palette: ["#ebd5bc", "#b68356", "#3d2616"],
    artKind: "cafe",
    titleZh: "午后4点黄金光｜京都老咖啡馆里的美拉德穿搭",
    titleEn: "4 PM golden hour — Maillard autumn tones in Kyoto",
    authorZh: "南风集",
    authorEn: "Southwind",
    avatarInitials: "南",
    avatarBg: "#9a6338",
    likes: "1.5万",
    tagZh: "美拉德",
    tagEn: "Golden Hour",
  },
  {
    id: "c6",
    kind: "pick",
    rank: 6,
    score: "9.5",
    ratio: "tall",
    mediaBadge: "35mm",
    palette: ["#dfe5dd", "#9ab09a", "#26362a"],
    artKind: "silk",
    titleZh: "莫兰迪鼠尾草绿真丝裙｜低饱和度高级显白模板",
    titleEn: "Sage silk slip dress — low-saturation editorial harmony",
    authorZh: "苏禾 Atelier",
    authorEn: "Suhe Atelier",
    avatarInitials: "禾",
    avatarBg: "#5b7a5e",
    likes: "2.9万",
    tagZh: "色彩美学",
    tagEn: "Editorial",
  },
  {
    id: "ad3",
    kind: "ad",
    ratio: "square",
    palette: ["#d8f5a2", "#37b24d", "#2b8a3e"],
    artKind: "ad-gym",
    titleZh: "【推广】同城私教年卡低至 399！前 50 名送体测",
    titleEn: "[Promo] Local gym annual pass $49 — first 50 get free scan",
    authorZh: "燃脂私教馆",
    authorEn: "FitPass Local",
    avatarInitials: "推",
    avatarBg: "#22c55e",
    likes: "43",
    tagZh: "推广",
    tagEn: "Promo",
  },
  {
    id: "c7",
    kind: "pick",
    rank: 7,
    score: "9.4",
    ratio: "portrait",
    mediaBadge: "1/4",
    palette: ["#d6d2df", "#8b83a8", "#231e36"],
    artKind: "camera",
    titleZh: "理光 GR3 扫街直出｜蓝调时刻的都市情绪人像",
    titleEn: "Ricoh GR3 straight-out-of-camera blue hour street portraits",
    authorZh: "夜色快门",
    authorEn: "Night Shutter",
    avatarInitials: "夜",
    avatarBg: "#635b8a",
    likes: "1.9万",
    tagZh: "蓝调摄影",
    tagEn: "Blue Hour",
  },
  {
    id: "c8",
    kind: "pick",
    rank: 8,
    score: "9.4",
    ratio: "portrait",
    mediaBadge: "1/6",
    palette: ["#eee6dc", "#c7b299", "#4a3c30"],
    artKind: "knit",
    titleZh: "羊绒针织 + 阔腿西裤｜不费力的静奢通勤一周look",
    titleEn: "Cashmere knit & wide trousers — quiet luxury week",
    authorZh: "知秋 Wardrobe",
    authorEn: "Zhiqiu Closet",
    avatarInitials: "秋",
    avatarBg: "#8a725a",
    likes: "3.4万",
    tagZh: "静奢风",
    tagEn: "Quiet Luxury",
  },
  {
    id: "ad4",
    kind: "ad",
    ratio: "square",
    palette: ["#dbeafe", "#3b82f6", "#1d4ed8"],
    artKind: "ad-clinic",
    titleZh: "【赞助】光子嫩肤团购 99 元体验一次，点击领券",
    titleEn: "[Sponsored] Clinic voucher $19 trial — tap to claim coupon",
    authorZh: "轻颜美学机构",
    authorEn: "ClinicDeals",
    avatarInitials: "广",
    avatarBg: "#3b82f6",
    likes: "51",
    tagZh: "广告",
    tagEn: "Ad",
  },
  {
    id: "c9",
    kind: "pick",
    rank: 9,
    score: "9.3",
    ratio: "portrait",
    mediaBadge: "▶",
    palette: ["#f6e2cf", "#d99d73", "#4c2b1a"],
    artKind: "sunlight",
    titleZh: "百叶窗丁达尔光｜在家用 50mm 定焦拍法式复古画报",
    titleEn: "Venetian blind sunlight — 50mm at-home French editorial",
    authorZh: "慢门少女",
    authorEn: "SlowShutter",
    avatarInitials: "慢",
    avatarBg: "#b87449",
    likes: "2.1万",
    tagZh: "复古画报",
    tagEn: "50mm Film",
  },
];

function renderCoverArt(card: XhsCardSpec, en: boolean): string {
  const [c1, c2, c3] = card.palette;
  if (card.kind === "ad") {
    const headline =
      card.artKind === "ad-spf"
        ? en
          ? "80% OFF"
          : "限时 2 折"
        : card.artKind === "ad-whitening"
          ? en
            ? "$1.99"
            : "¥9.9 秒杀"
          : card.artKind === "ad-gym"
            ? en
              ? "PROMO"
              : "立减 800"
            : en
              ? "COUPON"
              : "99 元团购";
    return `<svg class="xhs-cover-svg" viewBox="0 0 240 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="g-${card.id}" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/>
        </linearGradient>
      </defs>
      <rect width="240" height="240" fill="url(#g-${card.id})"/>
      <circle cx="196" cy="44" r="52" fill="#fff" opacity="0.22"/>
      <circle cx="38" cy="202" r="44" fill="${c3}" opacity="0.18"/>
      <rect x="26" y="84" width="188" height="72" rx="14" fill="${c3}" opacity="0.9"/>
      <text x="120" y="128" text-anchor="middle" fill="#fff" font-size="24" font-weight="800" font-family="system-ui,sans-serif">${headline}</text>
      <text x="120" y="182" text-anchor="middle" fill="${c3}" font-size="12" font-weight="700" font-family="system-ui,sans-serif">${en ? "SPONSORED · TAP NOW" : "精选推广 · 立即抢购"}</text>
    </svg>`;
  }

  if (card.kind === "noise") {
    return `<svg class="xhs-cover-svg" viewBox="0 0 240 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="240" height="240" fill="${c1}"/>
      <rect x="24" y="34" width="192" height="172" rx="12" fill="#fff" opacity="0.72"/>
      <rect x="44" y="64" width="120" height="12" rx="6" fill="${c2}"/>
      <rect x="44" y="90" width="152" height="10" rx="5" fill="${c2}" opacity="0.7"/>
      <rect x="44" y="112" width="136" height="10" rx="5" fill="${c2}" opacity="0.6"/>
      <circle cx="120" cy="162" r="22" fill="${c3}" opacity="0.2"/>
      <text x="120" y="168" text-anchor="middle" fill="${c3}" font-size="18" font-weight="700">...</text>
    </svg>`;
  }

  const height = card.ratio === "tall" ? 310 : 275;
  let motif = "";
  switch (card.artKind) {
    case "coat":
      motif = `
        <ellipse cx="120" cy="74" rx="22" ry="26" fill="${c3}" opacity="0.86"/>
        <path d="M62 295 L84 128 Q120 112 156 128 L178 295 Z" fill="${c3}" opacity="0.84"/>
        <path d="M104 126 L120 184 L136 126" fill="none" stroke="${c1}" stroke-width="3" opacity="0.7"/>
        <line x1="24" y1="34" x2="88" y2="34" stroke="${c3}" stroke-width="1.2" opacity="0.35"/>
        <text x="24" y="28" fill="${c3}" opacity="0.55" font-size="9" letter-spacing="2" font-family="ui-monospace,monospace">PARIS · AW26</text>`;
      break;
    case "film":
      motif = `
        <rect x="0" y="176" width="240" height="100" fill="${c3}" opacity="0.34"/>
        <circle cx="172" cy="76" r="34" fill="#fff" opacity="0.42"/>
        <circle cx="96" cy="112" r="20" fill="${c3}" opacity="0.82"/>
        <path d="M54 275 Q72 154 96 144 Q124 152 146 275 Z" fill="${c3}" opacity="0.84"/>
        <rect x="14" y="14" width="212" height="247" fill="none" stroke="#fff" stroke-width="1" opacity="0.38"/>
        <text x="22" y="252" fill="#fff" opacity="0.75" font-size="9" letter-spacing="1.8" font-family="ui-monospace,monospace">PORTRA 400 · 18A</text>`;
      break;
    case "shirt":
      motif = `
        <rect x="34" y="28" width="172" height="218" rx="6" fill="#fff" opacity="0.48"/>
        <path d="M72 256 L88 118 L120 138 L152 118 L168 256 Z" fill="#fff" opacity="0.92"/>
        <path d="M98 116 L120 150 L142 116" fill="none" stroke="${c3}" stroke-width="2" opacity="0.45"/>
        <circle cx="120" cy="82" r="19" fill="${c3}" opacity="0.78"/>
        <text x="44" y="48" fill="${c3}" opacity="0.55" font-size="9" letter-spacing="2" font-family="ui-monospace,monospace">CLEAN FIT 03</text>`;
      break;
    case "arch":
      motif = `
        <rect x="26" y="22" width="54" height="266" fill="#fff" opacity="0.38"/>
        <rect x="94" y="22" width="54" height="266" fill="#fff" opacity="0.22"/>
        <rect x="162" y="22" width="52" height="266" fill="#fff" opacity="0.12"/>
        <circle cx="128" cy="126" r="21" fill="${c3}" opacity="0.9"/>
        <path d="M88 310 L108 164 Q128 154 148 164 L168 310 Z" fill="${c3}" opacity="0.9"/>
        <text x="24" y="294" fill="${c3}" opacity="0.6" font-size="9" letter-spacing="2" font-family="ui-monospace,monospace">MONO · LIGHT</text>`;
      break;
    case "cafe":
      motif = `
        <polygon points="0,0 165,0 240,210 0,275" fill="#fff" opacity="0.18"/>
        <circle cx="176" cy="72" r="44" fill="#fff3e0" opacity="0.45"/>
        <ellipse cx="108" cy="108" rx="22" ry="25" fill="${c3}" opacity="0.82"/>
        <path d="M58 275 Q82 146 108 142 Q140 146 160 275 Z" fill="${c3}" opacity="0.8"/>
        <rect x="150" y="198" width="44" height="32" rx="6" fill="#fff" opacity="0.65"/>`;
      break;
    case "silk":
      motif = `
        <path d="M0 90 Q120 40 240 110 L240 310 L0 310 Z" fill="${c2}" opacity="0.42"/>
        <circle cx="120" cy="86" r="20" fill="${c3}" opacity="0.82"/>
        <path d="M74 310 Q94 144 120 132 Q146 144 166 310 Z" fill="${c3}" opacity="0.78"/>
        <path d="M86 310 Q112 204 148 310" fill="none" stroke="#fff" stroke-width="1.5" opacity="0.55"/>
        <text x="22" y="34" fill="${c3}" opacity="0.58" font-size="9" letter-spacing="2" font-family="ui-monospace,monospace">SAGE SILK</text>`;
      break;
    case "camera":
      motif = `
        <rect x="40" y="78" width="160" height="106" rx="16" fill="${c3}" opacity="0.88"/>
        <circle cx="126" cy="131" r="36" fill="${c1}" opacity="0.22" stroke="#fff" stroke-width="2"/>
        <circle cx="126" cy="131" r="20" fill="${c2}" opacity="0.7"/>
        <rect x="64" y="64" width="38" height="14" rx="4" fill="${c3}" opacity="0.88"/>
        <circle cx="176" cy="96" r="5" fill="#fb7185"/>
        <text x="24" y="252" fill="#fff" opacity="0.72" font-size="9" letter-spacing="1.8" font-family="ui-monospace,monospace">GR III · F2.8 · BLUE</text>`;
      break;
    case "knit":
      motif = `
        <circle cx="120" cy="78" r="20" fill="${c3}" opacity="0.82"/>
        <path d="M66 275 L82 120 Q120 106 158 120 L174 275 Z" fill="${c2}" opacity="0.92"/>
        <line x1="94" y1="120" x2="88" y2="275" stroke="${c3}" stroke-width="1" opacity="0.25"/>
        <line x1="120" y1="114" x2="120" y2="275" stroke="${c3}" stroke-width="1" opacity="0.25"/>
        <line x1="146" y1="120" x2="152" y2="275" stroke="${c3}" stroke-width="1" opacity="0.25"/>
        <text x="24" y="34" fill="${c3}" opacity="0.55" font-size="9" letter-spacing="2" font-family="ui-monospace,monospace">QUIET LUXURY</text>`;
      break;
    default:
      motif = `
        <g stroke="#fff" stroke-width="9" opacity="0.28">
          <line x1="0" y1="36" x2="240" y2="12"/>
          <line x1="0" y1="74" x2="240" y2="50"/>
          <line x1="0" y1="112" x2="240" y2="88"/>
          <line x1="0" y1="150" x2="240" y2="126"/>
          <line x1="0" y1="188" x2="240" y2="164"/>
        </g>
        <circle cx="122" cy="108" r="22" fill="${c3}" opacity="0.84"/>
        <path d="M68 275 Q92 146 122 142 Q154 146 176 275 Z" fill="${c3}" opacity="0.82"/>`;
      break;
  }

  return `<svg class="xhs-cover-svg" viewBox="0 0 240 ${height}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="g-${card.id}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="68%" stop-color="${c2}"/>
        <stop offset="100%" stop-color="${c3}" stop-opacity="0.72"/>
      </linearGradient>
    </defs>
    <rect width="240" height="${height}" fill="url(#g-${card.id})"/>
    ${motif}
  </svg>`;
}

const xhsSearchSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
const xhsHeartSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20.5 4.9 13.8a4.8 4.8 0 0 1 0-6.8 4.7 4.7 0 0 1 6.7 0L12 7.5l.4-.5a4.7 4.7 0 0 1 6.7 0 4.8 4.8 0 0 1 0 6.8Z"/></svg>`;
const xhsDiscoverSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.2 13.2 8.5 15.5 10.8 10.8 15.5 8.5" fill="currentColor" stroke="none"/></svg>`;
const xhsPlusSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg>`;
const xhsBellSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9m-4.27 13a2 2 0 0 1-3.46 0"/></svg>`;

function formatXhsLikes(raw: string, en: boolean): string {
  if (!en) return raw;
  const match = /^(\d+(?:\.\d+)?)万$/u.exec(raw);
  if (!match) return raw;
  const thousands = Math.round(Number(match[1]) * 10);
  return `${thousands}K`;
}

export function buildXhsMoodboardCsv(locale: Locale): string {
  const en = locale === "en";
  const header = en
    ? "Rank,Title,Author,Category,Score,Likes,NoteURL"
    : "序号,笔记标题,博主,风格标签,质感评分,点赞数,笔记链接";
  const picks = XHS_CARDS.filter((c) => c.kind === "pick");
  const rows = picks.map((c) => {
    const title = en ? c.titleEn : c.titleZh;
    const author = en ? c.authorEn : c.authorZh;
    const tag = en ? c.tagEn : c.tagZh;
    return `${c.rank},"${title}","${author}","${tag}",${c.score},${formatXhsLikes(c.likes, en)},https://www.xiaohongshu.com/explore/${c.id}`;
  });
  return `${header}\n${rows.join("\n")}\n`;
}

export function renderXhsMockPage(locale: Locale, ghostCursorHtml: string): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const channels = en
    ? ["For You", "Fashion", "Film", "Minimal", "Cafe", "Makeup", "Home", "Art"]
    : ["推荐", "穿搭", "摄影", "极简", "探店", "彩妆", "家居", "美学"];

  const cardsHtml = XHS_CARDS.map((card) => {
    const title = en ? card.titleEn : card.titleZh;
    const author = en ? card.authorEn : card.authorZh;
    const tag = en ? card.tagEn : card.tagZh;
    const isPick = card.kind === "pick";
    const rankStr = card.rank ? `#${String(card.rank).padStart(2, "0")}` : "";
    const mediaTag = card.mediaBadge
      ? `<span class="xhs-media-pill">${escapeHtml(card.mediaBadge)}</span>`
      : "";
    const adFlag = card.kind === "ad" ? `<span class="xhs-ad-flag">${escapeHtml(tag)}</span>` : "";
    const pickOverlay = isPick
      ? `<span class="xhs-pick-badge" data-xhs-pick-badge><b>${rankStr}</b><i>${card.score}</i></span>`
      : `<span class="xhs-reject-stamp" data-xhs-reject-stamp>${
          card.kind === "ad"
            ? t("✕ 已过滤 · 广告", "✕ Filtered · Ad")
            : t("✕ 已过滤 · 水贴", "✕ Filtered · Noise")
        }</span>`;

    return `<article class="xhs-card is-ratio-${card.ratio} is-kind-${card.kind}" data-xhs-card="${card.id}" data-xhs-kind="${card.kind}" data-xhs-rank="${card.rank ?? ""}" data-xhs-color="${card.palette[1]}">
      <div class="xhs-cover">
        ${renderCoverArt(card, en)}
        ${mediaTag}
        ${adFlag}
        ${pickOverlay}
      </div>
      <div class="xhs-card-body">
        <p class="xhs-card-title">${escapeHtml(title)}</p>
        <div class="xhs-card-foot">
          <span class="xhs-author">
            <span class="xhs-avatar" data-xhs-av="${card.id}">${escapeHtml(card.avatarInitials)}</span>
            <span class="xhs-author-name">${escapeHtml(author)}</span>
          </span>
          <span class="xhs-likes">${xhsHeartSvg}<span>${escapeHtml(formatXhsLikes(card.likes, en))}</span></span>
        </div>
      </div>
    </article>`;
  }).join("");

  return `<div class="mock-webapp mock-xhs-app" data-magic-stage="xhs">
    ${ghostCursorHtml}
    <div class="xhs-fly-layer" data-xhs-fly-layer aria-hidden="true"></div>
    <header class="xhs-topbar">
      <div class="xhs-brand">
        <span class="xhs-logo-pill">${t("小红书", "REDnote")}</span>
      </div>
      <div class="xhs-search-pill" aria-hidden="true">
        <span>${t("搜索小红书 · 极简穿搭 / 胶片人像", "Search REDnote · Minimalist / Film")}</span>
        ${xhsSearchSvg}
      </div>
      <div class="xhs-top-links" aria-hidden="true">
        <span>${t("创作中心", "Creator")}</span>
      </div>
    </header>
    <div class="xhs-shell">
      <aside class="xhs-sidebar" aria-hidden="true">
        <span class="xhs-nav-item is-active">${xhsDiscoverSvg}<b>${t("发现", "Explore")}</b></span>
        <span class="xhs-nav-item">${xhsPlusSvg}<b>${t("发布", "Post")}</b></span>
        <span class="xhs-nav-item has-dot">${xhsBellSvg}<b>${t("通知", "Alerts")}</b><i>6</i></span>
        <span class="xhs-nav-item"><span class="xhs-me-dot">ME</span><b>${t("我", "Me")}</b></span>
      </aside>
      <div class="xhs-main">
        <div class="xhs-channels" aria-hidden="true">
          ${channels
            .map(
              (ch, idx) => `<span class="${idx === 0 ? "is-active" : ""}">${escapeHtml(ch)}</span>`,
            )
            .join("")}
        </div>
        <div class="xhs-hud" data-xhs-hud hidden>
          <span class="xhs-hud-dot" aria-hidden="true"></span>
          <strong data-xhs-hud-text>${t("正在扫描瀑布流 · 0 / 20 组", "Scanning feed · 0 / 20")}</strong>
          <span class="xhs-hud-stat" data-xhs-hud-filtered>${t("过滤 0 条广告", "0 ads hidden")}</span>
          <span class="xhs-hud-dock" data-xhs-dock>
            <b data-xhs-count>0</b><small>/20</small>
          </span>
          <button type="button" class="xhs-mode-toggle" data-xhs-toggle-mode hidden>${t("看原瀑布流", "Original feed")}</button>
        </div>
        <div class="xhs-viewport" data-xhs-viewport>
          <div class="xhs-scan-beam" data-xhs-beam aria-hidden="true"></div>
          <div class="xhs-moodboard-banner" data-xhs-mood-banner hidden>
            <span class="xhs-mood-kicker">✨ ${t("AI 已原地重排为精选情绪板", "LIVE MOODBOARD CURATED IN-PLACE")}</span>
            <span class="xhs-mood-meta">${t("20 组高质感灵感 · 已折叠 14 条广告与水贴", "20 editorial picks · 14 ads & noise collapsed")}</span>
          </div>
          <div class="xhs-feed-grid" data-xhs-grid>
            ${cardsHtml}
          </div>
        </div>
      </div>
    </div>
  </div>`;
}
