import type { ProductCategory } from './types.js';

const STOPWORDS = new Set([
  'de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'as', 'os',
  'em', 'para', 'por', 'com', 'the', 'of', 'and', 'for', 'to', 'in', 'on'
]);

const SOFTWARE_PATTERNS: RegExp[] = [
  /\bwindows\s*(7|8|10|11|server|pro|home|enterprise|ltsc)?\b/i,
  /\b(microsoft\s*)?office\s*(365|2016|2019|2021|2024|home|pro|professional)?\b/i,
  /\bmicrosoft\s*365\b/i,
  /\b(adobe|photoshop|illustrator|premiere|acrobat|lightroom|coreldraw|autocad|solidworks)\b/i,
  /\b(antiv[ií]rus|kaspersky|norton|bitdefender|mcafee|avast|eset|malwarebytes)\b/i,
  /\b(vmware|parallels|jetbrains|nordvpn|expressvpn|surfshark|canva\s*pro|chatgpt|copilot|claude)\b/i,
  /\b(licen[çc]a\s+digital|chave\s+windows|serial\s+windows|sistema\s+operacional)\b/i
];

const HARDWARE_PATTERNS: RegExp[] = [
  /\b(rtx|gtx|rx|radeon)\s*\d{3,4}\b/i,
  /\b(ryzen\s*[3579]|core\s*i[3579]|core\s*ultra|xeon|threadripper)\b/i,
  /\b(ssd|nvme|hd\s*externo|ddr[45]|mem[óo]ria\s*ram|placa\s*de\s*v[ií]deo|placa\s*m[ãa]e)\b/i,
  /\b(water\s*cooler|fonte\s*\d+w|gabinete|monitor\s*gamer|teclado\s*mec[âa]nico|mouse\s*gamer|headset)\b/i
];

const ELECTRONICS_PATTERNS: RegExp[] = [
  /\b(iphone|ipad|macbook|airpods|apple\s*watch|samsung\s*galaxy|xiaomi|redmi|poco|motorola|moto\s*g|pixel\s*\d)\b/i,
  /\b(notebook|laptop|ultrabook|smart\s*tv|tv\s*4k|oled|qled|kindle|alexa|echo\s*dot|chromecast|fone\s*bluetooth|caixa\s*de\s*som|jbl)\b/i,
  /\b(playstation\s*5|ps5\s*console|xbox\s*series|nintendo\s*switch|steam\s*deck|rog\s*ally|c[âa]mera|gopro|drone)\b/i
];

const HOME_APPLIANCE_PATTERNS: RegExp[] = [
  /\b(air\s*fryer|fritadeira|geladeira|refrigerador|fog[ãa]o|cooktop|microondas|micro-ondas|lavadora|m[áa]quina\s*de\s*lavar|lava\s*e\s*seca|lava\s*lou[çc]as)\b/i,
  /\b(aspirador|rob[ôo]\s*aspirador|cafeteira|nespresso|liquidificador|batedeira|ventilador|ar\s*condicionado|purificador|panelas?|colch[ãa]o|sof[áa]|cadeira\s*ergon[ôo]mica)\b/i
];

const FASHION_SPORT_PATTERNS: RegExp[] = [
  /\b(t[êe]nis|sapato|bota|sand[áa]lia|chinelo|camiseta|jaqueta|moletom|cal[çc]a|jeans|vestido|mochila|bolsa|rel[óo]gio)\b/i,
  /\b(nike|adidas|asics|mizuno|new\s*balance|puma|olympikus|vans|converse|oakley|bicicleta|esteira|halter|creatina|whey\s*protein)\b/i
];

const HEALTH_BEAUTY_PATTERNS: RegExp[] = [
  /\b(perfume|eau\s*de\s*parfum|col[ôo]nia|protetor\s*solar|shampoo|condicionador|hidratante|s[ée]rum|maquiagem|barbeador|escova\s*secadora|secador\s*de\s*cabelo|chapinha|fralda|vitamina)\b/i
];

const BOOKS_PATTERNS: RegExp[] = [
  /\b(livro|box\s*de\s*livros|mang[áa]|hq|quadrinhos|kindle\s*edition|capa\s*dura|capa\s*comum)\b/i
];

const GAME_PATTERNS: RegExp[] = [
  /\b(elden\s*ring|hades|cyberpunk\s*2077|gta\s*(v|5|6|vi)|grand\s*theft\s*auto|red\s*dead|the\s*witcher|hollow\s*knight|god\s*of\s*war|resident\s*evil|final\s*fantasy|zelda|super\s*mario|ea\s*fc|fifa\s*\d{2}|call\s*of\s*duty|baldurs?\s*gate|dark\s*souls|sekiro|bloodborne|minecraft|diablo|stardew\s*valley|palworld|helldivers|silksong|monster\s*hunter|assassin'?s\s*creed|forza|gran\s*turismo|mortal\s*kombat|street\s*fighter|tekken|persona\s*\d|metaphor|black\s*myth|wukong|hogwarts\s*legacy|spider[-\s]*man|last\s*of\s*us|ghost\s*of\s*tsushima|doom|skyrim|fallout|starfield|civilization|age\s*of\s*empires|counter[-\s]*strike|valorant)\b/i,
  /\b(jogo\s+ps[45]|jogo\s+xbox|jogo\s+switch|game\s+pc|steam\s+key|dlc|game\s+pass|ps\s*plus)\b/i
];

export function normalizeForSearch(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function extractSearchTokens(term: string): string[] {
  const normalized = normalizeForSearch(term);
  if (!normalized) return [];
  const all = normalized.split(' ').filter(Boolean);
  const filtered = all.filter((tok) => !STOPWORDS.has(tok));
  return filtered.length > 0 ? filtered : all;
}

/**
 * Detecta a categoria do termo pesquisado sem presumir "Jogos" como fallback.
 * Produtos genéricos caem em "Geral" para pesquisar em todo o varejo.
 */
export function detectQueryCategory(term: string): Exclude<ProductCategory, 'Auto'> {
  const normalized = normalizeForSearch(term);
  if (SOFTWARE_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Software';
  if (HARDWARE_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Hardware';
  if (ELECTRONICS_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Eletrônicos';
  if (HOME_APPLIANCE_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Casa e Eletro';
  if (FASHION_SPORT_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Moda e Esporte';
  if (HEALTH_BEAUTY_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Saúde e Beleza';
  if (BOOKS_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Livros';
  if (GAME_PATTERNS.some((re) => re.test(normalized) || re.test(term))) return 'Jogos';
  return 'Geral';
}

function tokenMatchesTitleTokens(searchToken: string, titleTokens: string[]): boolean {
  for (const t of titleTokens) {
    if (t === searchToken) return true;
    if (/^[a-z]{4,}$/.test(searchToken)) {
      if (t === `${searchToken}s` || searchToken === `${t}s`) return true;
    }
  }
  return false;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isCompatibilityOnlyMention(normTitle: string, normTerm: string): boolean {
  if (!normTerm) return false;
  if (/\b(for|para|compativel|compatible)\b/.test(normTerm)) {
    return false;
  }

  const escaped = escapeRegex(normTerm);
  const compatRegex = new RegExp(`\\b(for|para|on|compativel\\s+com|compatible\\s+with)\\s+${escaped}\\b`, 'g');
  if (!compatRegex.test(normTitle)) {
    return false;
  }

  const stripped = normTitle.replace(compatRegex, ' ').replace(/\s+/g, ' ').trim();
  const strippedTokens = stripped.split(' ').filter(Boolean);
  const queryTokens = extractSearchTokens(normTerm);
  return !queryTokens.every((qTok) => tokenMatchesTitleTokens(qTok, strippedTokens));
}

export function matchesSearchTerm(offerTitle: string, searchTerm: string): boolean {
  const queryTokens = extractSearchTokens(searchTerm);
  if (queryTokens.length === 0) return true;

  const normalizedTitle = normalizeForSearch(offerTitle);
  const normalizedTerm = normalizeForSearch(searchTerm);
  if (!normalizedTitle) return false;

  if (isCompatibilityOnlyMention(normalizedTitle, normalizedTerm)) {
    return false;
  }

  const titleTokens = normalizedTitle.split(' ').filter(Boolean);
  for (const qTok of queryTokens) {
    if (!tokenMatchesTitleTokens(qTok, titleTokens)) {
      return false;
    }
  }

  return true;
}

export function scoreOfferRelevance(offerTitle: string, searchTerm: string): number {
  if (!matchesSearchTerm(offerTitle, searchTerm)) return 0;

  const normTitle = normalizeForSearch(offerTitle);
  const normTerm = normalizeForSearch(searchTerm);
  const queryTokens = extractSearchTokens(searchTerm);
  const titleTokens = normTitle.split(' ').filter(Boolean);

  let score = 50;

  if (normTerm && ` ${normTitle} `.includes(` ${normTerm} `)) {
    score += 30;
  }

  if (normTerm && normTitle.startsWith(normTerm)) {
    score += 20;
  }

  if (titleTokens.length > 0) {
    const density = Math.min(1, queryTokens.length / titleTokens.length);
    score += Math.round(density * 15);
  }

  return score;
}
